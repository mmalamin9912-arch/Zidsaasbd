/**
 * Vercel Serverless entry point for the Zid-BD merchant dashboard / storefront.
 *
 * WHY THIS FILE LOOKS THE WAY IT DOES
 * ---------------------------------------------------------------------------
 * Vercel only bundles the /api directory into the serverless function. Root
 * files such as the original `server.ts` are NOT present in /var/task at
 * runtime, which is why the previous entry point failed with:
 *
 *     Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/var/task/server.js'
 *     cwd=/var/task files=[.v8-cache, ___vc, api, node_modules, package.json]
 *
 * The Express app therefore lives in `api/server.ts` — a SIBLING of this file,
 * inside the bundled /api directory — and is imported with an explicit `.js`
 * extension (required because package.json declares "type": "module").
 *
 * `./server.js` resolves to the compiled `api/server.js` that Vercel emits from
 * `api/server.ts`; bundlers (vite/esbuild) and `tsx` map it back to the .ts
 * source for local runs. Importing a sibling that Vercel actually ships means
 * no runtime resolution failure is possible.
 * ---------------------------------------------------------------------------
 */

// Vercel serverless duration ceiling (seconds). The AI routes
// (/api/ai/generate-text, /api/zid-ai) chain multiple provider attempts; without
// this export the platform default (10s on Hobby) cut the function off
// mid-request and returned an opaque 504 to the client. The routes themselves
// enforce a tighter 15s provider budget and answer with a smart fallback payload
// long before this ceiling is ever reached.
export const maxDuration = 30;

import app from '../lib/serverApp.js';
import {
  connectToDatabase,
  describeMongoError,
  getActiveMongoCluster,
  isConnectionTopologyAlive,
  DB_NAME,
} from '../lib/db.js';
import mongoose from 'mongoose';

/**
 * Process-level safety nets. On Vercel a stray unhandled rejection can kill the
 * warm function invocation without a useful log; logging it (once) keeps the
 * backend observable and prevents silent failures. Registration is guarded so
 * module re-evaluation across warm invocations does not stack listeners.
 */
declare global {
  // eslint-disable-next-line no-var
  var __zidProcessGuards: boolean | undefined;
}
if (!global.__zidProcessGuards) {
  global.__zidProcessGuards = true;
  process.on('unhandledRejection', (reason: any) => {
    console.error('[api/index] unhandledRejection:', reason?.message || reason);
  });
  process.on('uncaughtException', (err: any) => {
    console.error('[api/index] uncaughtException:', err?.message || err);
  });
}

type ExpressApp = (req: any, res: any) => any;

/**
 * Files a crawler fetches before it crawls anything else. Matched
 * case-insensitively and ignoring the query string, because
 * `/ROBOTS.TXT?x=1` must get the same text/plain answer as `/robots.txt`.
 */
const STATIC_CRAWLER_PATH = /^\/(robots\.txt|sitemap\.xml|google14a1f9eaabc43dba\.html|marketplace\/google14a1f9eaabc43dba\.html)$/i;

function isStaticCrawlerPath(req: any): boolean {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  const raw = String(req.url || req.path || '/');
  const pathname = raw.split('?')[0].split('#')[0];
  return STATIC_CRAWLER_PATH.test(pathname);
}

/**
 * Reuse ONE shared Mongo connection across warm invocations.
 *
 * Delegates to `lib/db.js`'s `connectToDatabase`, which caches the connection
 * promise + resolved handle on the Node `global` object (`__mongooseCache`).
 * Every route module and this entry point now share the SAME pool instead of
 * each opening its own `mongoose.connect()` — the previous duplicate
 * `__vercelMongoCache` here created a second pool per container and exhausted
 * the Atlas M0 connection limit ("too many connections").
 */
/**
 * Routes that are background/analytics reads. They must never make the whole
 * function wait on a MongoDB handshake: a slow/unreachable Atlas node would
 * hold the invocation until Vercel's 30s ceiling (504) and also delay the
 * unrelated config routes that share this warm function. For these paths we
 * skip the eager `ensureMongo()` connect and rely on the route's own bounded,
 * cached, fail-fast logic.
 */
const NON_BLOCKING_MONGO_PATHS = /^\/(api\/)?(admin\/analytics|categories|storefront|taxonomy)(\/|$)/i;

function isNonBlockingMongoPath(req: any): boolean {
  const raw = String(req.url || req.path || '/');
  const pathname = raw.split('?')[0].split('#')[0];
  return NON_BLOCKING_MONGO_PATHS.test(pathname);
}

async function ensureMongo(): Promise<{ ok: boolean; error?: string; code?: string; skipped?: boolean }> {
  // Fast path: a live cached pool needs no handshake at all.
  if (isConnectionTopologyAlive(mongoose.connection) && mongoose.connection.db) {
    return { ok: true };
  }
  try {
    await connectToDatabase(DB_NAME);
    return { ok: true };
  } catch (err: any) {
    const failure = describeMongoError(err);
    return { ok: false, error: failure.message, code: failure.code };
  }
}

export default async function handler(req: any, res: any) {
  // Let the Express app own CORS too, but answer a bare preflight even if the
  // app failed to load so the browser always gets a usable CORS response.
  //
  // Crawler-facing files (robots.txt, sitemap.xml, Google verification) skip
  // CORS headers entirely — they should be pure text/plain responses so no
  // crawler parser can mis-read them as HTML or a redirect.
  const CRAWLER_PATH_REGEX = /^\/(robots\.txt|sitemap\.xml|google14a1f9eaabc43dba\.html|marketplace\/google14a1f9eaabc43dba\.html)$/i;
  const isCrawlerFile = CRAWLER_PATH_REGEX.test(String(req.url || req.path || '/').split('?')[0].split('#')[0]);

  if (!isCrawlerFile) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version, Authorization'
    );
  }

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  const expressApp: ExpressApp = app;

  /*
   * Crawler-facing files NEVER wait for the database.
   *
   * This handler used to await `ensureMongo()` before touching Express at all,
   * so a slow/degraded Atlas cluster delayed EVERY response in the function —
   * including /robots.txt (measured ~2s locally with a failing primary, and
   * Atlas cold starts can take far longer). Google treats a robots.txt that
   * times out as unavailable, which surfaces in Search Console as
   * "blocked by robots.txt" / "couldn't fetch". They are static text, so hand
   * them straight to the Express app and skip the connection entirely.
   */
  if (isStaticCrawlerPath(req)) {
    res.setHeader('x-mongodb-status', 'skipped');
    try {
      return await expressApp(req, res);
    } catch (err: any) {
      console.error('[api/index] Crawler file error:', err?.message || err);
      if (!res.headersSent) {
        res.status(500).type('text/plain').send('Internal Server Error');
      }
      return;
    }
  }

  if (isNonBlockingMongoPath(req)) {
    // These routes own their own bounded connect/handle resolution; do not block
    // the whole function on an eager handshake here.
    res.setHeader('x-mongodb-status', 'deferred');
    try {
      return await expressApp(req, res);
    } catch (err: any) {
      console.error('[api/index] Non-blocking Mongo route error:', err?.message || err);
      if (!res.headersSent) {
        res.setHeader('Retry-After', '5');
        return res.status(503).json({
          ok: false,
          code: 'ANALYTICS_UNAVAILABLE',
          error: 'Analytics temporarily unavailable — please retry shortly.',
          retryAfterMs: 5000,
          activeCluster: getActiveMongoCluster(),
        });
      }
      return;
    }
  }

  const mongo = await ensureMongo();
  if (!mongo.ok) {
    // Surface the reason on the response headers so the runtime log and the
    // client can both see it. Routes that need Mongo add `ok:false` themselves.
    console.error('[api/index] MongoDB unavailable:', mongo.error);
    res.setHeader('x-mongodb-status', 'error');
    res.setHeader('x-mongodb-error', encodeURIComponent(String(mongo.error || '')).slice(0, 300));
  } else {
    res.setHeader('x-mongodb-status', 'connected');
  }

  try {
    return await expressApp(req, res);
  } catch (err: any) {
    console.error('[api/index] Unhandled error from Express app:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: err?.message || 'Internal Server Error',
        // Structured DB diagnosis so a Mongo failure is never an opaque 500.
        database: mongo.ok
          ? { connected: true }
          : { connected: false, code: mongo.code, message: mongo.error },
        mongodb: mongo.ok ? 'connected' : mongo.error,
      });
    }
  }
}
