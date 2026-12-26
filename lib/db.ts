import mongoose, { type Connection } from 'mongoose';
import { resolveSrv } from 'node:dns/promises';

/**
 * Robust MongoDB connection handler for serverless environments (Vercel).
 *
 * Why this exists:
 * - Serverless functions are frozen/thawed and modules can be re-evaluated
 *   between invocations. Naively calling `mongoose.connect()` on every request
 *   exhausts the connection pool and triggers "too many connections" errors.
 * - The fix is to cache both the connection promise AND the resolved db handle
 *   on the Node `global` object, so a warm function reuses one pool across all
 *   invocations, and concurrent requests share a single in-flight connection.
 *
 * All data lives in the 'zidbdsaas' database, so `dbName` is always applied to
 * override whatever database the connection string's path points at.
 */

export const DB_NAME = 'zidbdsaas';
export const MongoConnectionRole = {
  primary: 'primary',
  secondary: 'secondary',
} as const;
export type MongoConnectionRole = (typeof MongoConnectionRole)[keyof typeof MongoConnectionRole];

/**
 * Read the MongoDB URI from environment variables on every call rather than
 * freezing it at module load. Serverless functions can have module state created
 * before the runtime injects its environment, and a cached empty value would
 * make the app report "Database is not configured" even though MONGODB_URI IS set
 * in Vercel.
 */
export function readMongoUri(role: MongoConnectionRole = 'primary'): string {
  /*
   * STRIP SURROUNDING QUOTES.
   *
   * Render / Vercel / Heroku env editors and many `.env` files store the value
   * as `"mongodb+srv://…"`, and Node passes those quote characters straight
   * through. The driver then received `"mongodb+srv://…"` and answered
   * `bad auth` on EVERY attempt, so the app failed over to MONGODB_URI_2 — a
   * different cluster whose database is empty — and the whole dashboard loaded
   * blank while the data sat on the primary.
   */
  const clean = (value: string | undefined): string =>
    String(value ?? '')
      .trim()
      .replace(/^["'`\\]+|["'`\\]+$/g, '')
      .trim();

  if (role === 'secondary') {
    // Explicit backup/failover URI first, then the legacy MONGODB_URI_2 name.
    // It is ONLY ever used after the primary fails its connection/topology
    // checks (see connectToDatabase).
    return clean(
      process.env.MONGODB_FALLBACK_URI ||
      process.env.MONGODB_URI_2,
    );
  }
  return clean(
    process.env.MONGODB_URI ||
    process.env.MONGODB_URL ||
    process.env.DATABASE_URL,
  );
}

/**
 * The ONE canonical URI bound to the default Mongoose instance.
 *
 * Never call `mongoose.connect()` / `openUri()` with a secondary URI on an
 * active or connecting default Mongoose connection — Mongoose rejects that with
 * `Can't call openUri() on an active connection with different connection strings`.
 */
export function getCanonicalMongoUri(): string {
  return readMongoUri('primary') || readMongoUri('secondary');
}

/**
 * Every configured URI, in the order they should be tried.
 *
 * PRIMARY first (MONGODB_URI, then its legacy aliases), then MONGODB_URI_2.
 * `MONGODB_URI_2` was previously reachable ONLY by explicitly asking for the
 * 'secondary' role, so a deployment where the primary variable was renamed,
 * cleared or pointed at a cluster that no longer existed reported "Database is
 * not configured" while a perfectly good string sat unused in MONGODB_URI_2.
 * Duplicates are removed so an environment that sets URI and URI_2 to the same
 * cluster is tried once, not twice.
 */
export function listMongoUriCandidates(): string[] {
  const candidates = [
    readMongoUri('primary'),
    readMongoUri('secondary'),
  ].filter(Boolean);
  return Array.from(new Set(candidates));
}

/**
 * The role whose URI is actually in effect when no explicit secondary is asked
 * for: 'primary' when MONGODB_URI (or an alias) is set, otherwise 'secondary'
 * so a MONGODB_URI_2-only deployment still resolves a database at all.
 */
export function resolveMongoRole(): MongoConnectionRole {
  return readMongoUri('primary') ? 'primary' : 'secondary';
}

type MongooseCache = {
  conn: typeof mongoose | null;
  promise: Promise<typeof mongoose> | null;
  /** The single canonical URI bound to the default mongoose instance. */
  uri?: string | null;
  /**
   * Master promise that NEVER rejects: resolves true once the shared pool has
   * been awaited ready, false when it could not be opened. `raceReady()` races
   * a query against it so a query can never be issued on a pool that is still
   * connecting / reconnecting (which the driver rejects with
   * "Client must be connected before running operations").
   */
  ready?: Promise<boolean> | null;
  /** Set once the listener that adopts a replaced client has been attached. */
  clientSyncAttached?: boolean;
  /** Set once disconnect/close/error lifecycle listeners are attached. */
  listenersAttached?: boolean;
  /** Short rapid-fail cooldown timestamp after an unreachable/failed connect. */
  failureAt?: number | null;
  failureMessage?: string | null;
  failureCooldownMs?: number | null;
  /** Timestamp of the last verified alive handshake/ping on the cached client. */
  lastVerifiedAt?: number | null;
  /** Which cluster the shared pool is bound to: 'primary' | 'secondary' | null. */
  activeCluster?: MongoConnectionRole | null;
  /** dbName the active cluster was opened with (for the reconnected warning). */
  activeDbName?: string | null;
  /** Set once the single "which cluster is active" warning has been logged. */
  activeClusterWarned?: boolean;
  /** Set once the primary-active info line has been logged (avoids reconnects spamming). */
  primaryActiveLogged?: boolean;
  /**
   * When a connect attempt failed because the cluster was unreachable/timed
   * out (NOT an auth/credential error), a SEPARATE short cooldown is recorded
   * here. Read-only callers (e.g. admin analytics) check this to fail fast
   * instead of retrying a dead cluster, while explicit writes still get their
   * own clean reconnect attempt.
   */
  unreachableAt?: number | null;
};

type SecondaryCache = {
  conn?: Connection | null;
  promise?: Promise<Connection> | null;
  uri?: string | null;
  activeRole?: MongoConnectionRole | null;
  listenersAttached?: boolean;
  failureAt?: number | null;
  failureMessage?: string | null;
};

/**
 * Persist the cache across hot reloads (dev) and warm invocations (serverless).
 * The cache lives on `global` so that across Vercel cold starts that evaluate
 * the module fresh, a previously-warmed invocation's connection is reused.
 */
declare global {
  // eslint-disable-next-line no-var
  var __mongooseCache: MongooseCache | undefined;
  var __mongooseSecondaryCache: SecondaryCache | undefined;
  var __mongoosePrimaryDirectCache: SecondaryCache | undefined;
  var __mongooseLiveClient: any;
  var __mongoosePrimaryLiveClient: any;
  var __mongooseSecondaryLiveClient: any;
  var __mongoFailoverState: MongoFailoverState | undefined;
}

/**
 * How long the pool stays pinned to the backup cluster before the primary URI
 * is tried again. Until then the backup is used directly (no repeated timeout
 * on the dead primary for every request) — but ALWAYS on the same one cluster.
 */
const MONGO_SECONDARY_PIN_MS = 5 * 60 * 1000;

type MongoFailoverState = {
  /** Epoch ms until which the shared pool stays deliberately pinned to the backup. */
  pinnedUntil?: number | null;
};

const cached: MongooseCache =
  global.__mongooseCache ?? (global.__mongooseCache = {
    conn: null,
    promise: null,
    ready: null,
  });
if (!cached.ready) cached.ready = null;

const secondaryCached: SecondaryCache =
  global.__mongooseSecondaryCache ?? (global.__mongooseSecondaryCache = {
    conn: null,
    promise: null,
  });

const primaryDirectCached: SecondaryCache =
  global.__mongoosePrimaryDirectCache ?? (global.__mongoosePrimaryDirectCache = {
    conn: null,
    promise: null,
  });

/**
 * The URI for a role.
 *
 * With no argument this answers "the URI the app will actually use": the
 * primary when set, otherwise MONGODB_URI_2. That matters because ~10 modules
 * (auth, admin merchants/requests, analytics, orders, platform config, …) gate
 * their entire Mongo path on `if (!getMongoUri())`. While this only read the
 * primary variables, a MONGODB_URI_2-only deployment made every one of them
 * skip the database and answer from an empty mirror.
 *
 * An EXPLICIT role still returns exactly that role's URI (possibly ''), so
 * "is the secondary configured?" keeps its precise meaning.
 */
export function getMongoUri(role?: MongoConnectionRole): string {
  if (role) return readMongoUri(role);
  const configured = resolveMongoRole();
  return readMongoUri(configured);
}

export const MONGODB_URI = getMongoUri('primary');
export const MONGODB_URI_2 = getMongoUri('secondary');

export function isMongoConfigured(role?: MongoConnectionRole): boolean {
  // No role → "is A database reachable?" which MONGODB_URI_2 alone satisfies.
  // With a role → "is that specific URI set?" (unchanged behaviour).
  if (!role) return listMongoUriCandidates().length > 0;
  return Boolean(readMongoUri(role));
}

/*
 * ── SRV LOOKUP RESILIENCE ────────────────────────────────────────────────────
 *
 * A `mongodb+srv://` URI needs an SRV DNS query (`_mongodb._tcp.<cluster>`).
 * Node resolves it through the HOST's resolver, and on many Windows / ISP /
 * corporate DNS setups that query is REFUSED (`querySrv ECONNREFUSED`) even
 * though the cluster itself is perfectly reachable through a public resolver
 * (8.8.8.8 / 1.1.1.1).
 *
 * When that happened, EVERY Mongo write failed quietly in `writeStoreConfig`
 * (`console.warn` only) — so a merchant saved their delivery zones, the toast
 * said "saved", and a reload showed defaults again. The values were never in
 * any database at all.
 *
 * Recovery: if the host resolver fails for a `+srv` URI, look the SRV records up
 * via a public DNS-over-HTTPS resolver (Cloudflare, then Google), rewrite the
 * URI as a plain `mongodb://host1,host2,.../?ssl=true` seed list and use THAT.
 * Ordinary DNS environments are untouched — the original URI is returned as-is.
 */
const DNS_OVER_HTTPS = [
  // Google's JSON API first: it always answers `application/json`. Cloudflare's
  // `/dns-query` speaks wireformat unless the request is exactly right, which
  // makes it an unreliable first choice from a plain fetch.
  'https://dns.google/resolve',
  'https://cloudflare-dns.com/dns-query',
];

const resolvedUriCache = new Map<string, string>();
/**
 * In-flight URI-resolution promises, keyed by the raw URI.
 *
 * Two concurrent `connectToDatabase()` callers each ran the SRV lookup before
 * either filled `resolvedUriCache`. The DoH/nslookup answer is not order-stable,
 * so each got a DIFFERENT seed ordering — a different connection string — and
 * the second `mongoose.connect()` died with `Can't call openUri() on an active
 * connection with different connection strings`, forcing a reset/reconnect loop.
 * Sharing the in-flight promise guarantees every concurrent caller receives the
 * IDENTICAL resolved URI.
 */
const resolvedUriInFlight = new Map<string, Promise<string>>();

function srvHostOf(uri: string): string {
  const match = /^mongodb\+srv:\/\/[^@]*@([^/?]+)/i.exec(uri);
  return match ? match[1] : '';
}

async function lookupSrvViaHttps(host: string): Promise<string[]> {
  for (const endpoint of DNS_OVER_HTTPS) {
    try {
      const res = await fetch(`${endpoint}?name=${encodeURIComponent(`_mongodb._tcp.${host}`)}&type=SRV`, {
        headers: { accept: 'application/dns-json' },
        // 3.5s: a 2s cap was too tight on slow/high-latency links and made the
        // DoH fallback time out on every cold start, leaving the driver with an
        // unresolvable `+srv` URI (querySrv ECONNREFUSED → 503).
        signal: AbortSignal.timeout ? AbortSignal.timeout(3500) : undefined,
      });
      if (!res.ok) continue;
      const data: any = await res.json();
      // Atlas answers with SHARD targets (`ac-xxxx-shard-00-00.<zone>.mongodb.net`)
      // which do NOT contain the cluster label from the URI. Comparing the PARENT
      // domain is the only correct suffix test; `includes(host)` matched nothing
      // and produced an empty seed list → a URI with no host → `bad auth`.
      const srvDomain = host.split('.').slice(1).join('.').toLowerCase();
      const hosts = (Array.isArray(data?.Answer) ? data.Answer : [])
        // SRV = type 33. Some resolvers omit `type`; accept any answer that
        // carries a target inside the cluster's parent domain.
        .filter((a: any) => (!a.type || a.type === 33) && typeof a.data === 'string')
        .map((a: any) => {
          const [priority, weight, port, target] = String(a.data).trim().split(/\s+/);
          /*
           * STRIP THE TRAILING DOT — an SRV target is a fully-qualified name
           * (`ac-xxxx-shard-00-00.zone.mongodb.net.`). Joining the port to a name
           * that still ends in `.` yields `….mongodb.net.27017`, an invalid host
           * the driver answers with `bad auth`.
           */
          return { host: String(target || '').replace(/\.+$/, ''), port: port || '27017', priority: Number(priority) || 0 };
        })
        .filter((h: any) => {
          const target = String(h.host).toLowerCase();
          if (!target) return false;
          return srvDomain ? target.endsWith(srvDomain) : target.includes(host.toLowerCase());
        })
        .sort((a: any, b: any) => a.priority - b.priority);
      if (hosts.length) return hosts.map((h: any) => `${h.host}:${h.port}`);
    } catch {
      /* try the next resolver */
    }
  }

  // Last resort: the OS resolver via `nslookup`, which does NOT go through
  // Node's (refused) c-ares SRV path. This is what makes the fallback work on a
  // Windows/ISP network where Node cannot look the records up at all.
  return lookupSrvViaNslookup(host);
}

/** Parse `nslookup -type=SRV` output into `host:port` seeds. Never throws. */
async function lookupSrvViaNslookup(host: string): Promise<string[]> {
  // Serverless Linux runtimes (Vercel) should not spawn nslookup during cold start.
  if (process.env.VERCEL === '1' || process.env.VERCEL_ENV) return [];
  try {
    const { spawnSync } = await import('node:child_process');
    // `spawnSync` (unlike `execFile`) captures the child's whole stdout on
    // Windows; `execFile` truncated it to the first stderr warning.
    const result = spawnSync(
      process.platform === 'win32' ? 'nslookup.exe' : 'nslookup',
      ['-type=SRV', `_mongodb._tcp.${host}`],
      // 5s: `nslookup` regularly needs 2–4s on Windows the first time (cache
      // warm-up). The old 2s cap aborted it with ETIMEDOUT → empty seeds →
      // the `+srv` URI was passed to the driver → querySrv ECONNREFUSED → 503.
      { timeout: 5000, windowsHide: true, encoding: 'utf8' },
    );
    const output = String(result.stdout || '');
    if (!output) return [];
    const seeds: string[] = [];
    const nameRe = /svr hostname\s*=\s*([^\s,]+)/gi;
    let match: RegExpExecArray | null;
    while ((match = nameRe.exec(output)) !== null) {
      const clean = match[1].replace(/\.$/, '');
      // The port for this record sits in the text just before its hostname.
      const before = output.slice(Math.max(0, match.index - 220), match.index);
      // A NON-global regex here: a global one would carry `lastIndex` from this
      // inner scan into the outer loop and skip every second record.
      const portMatch = /port\s*=\s*(\d+)/i.exec(before);
      const port = portMatch ? portMatch[1] : '27017';
      // Keep every SRV target that looks like a hostname. Atlas returns its
      // SHARD hosts (`ac-xxxx-shard-00-00.<zone>.mongodb.net`) — not the
      // cluster label from the URI — so the check is deliberately generic:
      // a dotted host is a host, a cluster label is not.
      if (clean && /[a-z0-9-]+\.[a-z0-9.-]+$/i.test(clean)) seeds.push(`${clean}:${port}`);
    }
    return seeds;
  } catch {
    return [];
  }
}

/**
 * The URI to hand to the driver, with `mongodb+srv` expanded when the host
 * resolver refuses the SRV query. Never throws; an unusable URI is returned
 * unchanged so the driver reports its own (clear) error.
 */
async function resolveMongoUriForDriver(uri: string): Promise<string> {
  if (!/^mongodb\+srv:\/\//i.test(uri)) return uri;
  const cached = resolvedUriCache.get(uri);
  if (cached) return cached;
  const pending = resolvedUriInFlight.get(uri);
  if (pending) return pending;
  const resolution = resolveMongoUriForDriverUncached(uri)
    .then((resolved) => {
      resolvedUriCache.set(uri, resolved);
      return resolved;
    })
    .finally(() => {
      resolvedUriInFlight.delete(uri);
    });
  resolvedUriInFlight.set(uri, resolution);
  return resolution;
}

async function resolveMongoUriForDriverUncached(uri: string): Promise<string> {
  const host = srvHostOf(uri);
  if (!host) return uri;

  try {
    const records = await Promise.race([
      resolveSrv(`_mongodb._tcp.${host}`),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('SRV timeout')), 2000)),
    ]);
    if (records?.length) {
      // The host resolver works — keep the original (supported) URI.
      return uri;
    }
  } catch {
    /* fall through to DoH */
  }

  const seeds = await lookupSrvViaHttps(host);
  // An empty list must never be used to rewrite the URI: `replace('@…','@')`
  // yields `mongodb://user:pass@/db` (NO HOST), which the driver reports as
  // `bad auth`. Keep the original `+srv` URI instead and let the driver try.
  //
  // SORT the seeds so the resolved URI is byte-identical regardless of the
  // order the DNS resolver happened to return them in (stability for the
  // openUri() connection-string comparison above).
  const usableSeeds = seeds
    .filter((s) => /:\d+$/.test(String(s)))
    .slice()
    .sort();
  if (!usableSeeds.length) {
    return uri;
  }

  // mongodb+srv://user:pass@cluster/db?opts  →  mongodb://user:pass@h1:27017,h2:27017/db?opts&ssl=true
  //
  // PRESERVE THE `+srv` AUTH-SOURCE SEMANTICS.
  //
  // A `mongodb+srv://` URI authenticates against `admin` by default, even when
  // the path names a database (`/zidbdsaas`). Expanding it to a plain
  // `mongodb://` seed list changes the driver's default: with a database in the
  // path and no explicit `authSource`, the driver authenticates against
  // `/zidbdsaas` — where the Atlas user does not exist — and Atlas answers
  // `bad auth`. That is why locally (where the SRV rewrite is needed on
  // Windows) every connection failed while Vercel (which resolves SRV itself)
  // was fine. Only add `authSource=admin` when the URI did not already specify
  // one, so an explicit `authSource=…` from the caller is left untouched.
  const replaced = uri.replace(/^mongodb\+srv:\/\//i, 'mongodb://').replace(`@${host}`, `@${usableSeeds.join(',')}`);
  const withTls = /[?&](ssl|tls)=/i.test(replaced)
    ? replaced
    : `${replaced}${replaced.includes('?') ? '&' : '?'}ssl=true`;
  const hasAuthSource = /[?&]authSource=/i.test(withTls);
  const withAuthSource = hasAuthSource
    ? withTls
    : `${withTls}${withTls.includes('?') ? '&' : '?'}authSource=admin`;
  console.log(`[MongoDB] SRV lookup for ${host} refused by the host resolver; using DNS-over-HTTPS seed list (${seeds.length} hosts)${hasAuthSource ? '' : ' with authSource=admin'} .`);
  return withAuthSource;
}

export const mongooseConnectionPromise: Promise<typeof mongoose> | null = null;

/**
 * Configure mongoose connection options for optimal pooling on MongoDB Atlas.
 *
 * Rationale:
 * - maxPoolSize: 10 connections per M0 cluster is generous enough for typical
 *   traffic while preventing runaway connection counts. Adjust upward only if
 *   you hit legitimate concurrency bottlenecks and have scaled beyond M0.
 * - minPoolSize: 2 keeps 2 connections warm in the pool without excessive
 *   resource usage. This prevents "cold connection" latency on every request.
 * - connectTimeoutMS: 5s to fail fast if the cluster is unreachable.
 * - socketTimeoutMS: 45s per socket; aligns with typical query durations.
 * - maxIdleTimeMS: 30min to automatically close idle connections and keep
 *   the pool lean. This is critical for serverless where connections may sit
 *   idle between invocations.
 * - bufferCommands: false disables mongoose's command buffering so writes fail
 *   fast instead of being silently queued during connection transitions.
 * - serverSelectionTimeoutMS: 5s to wait for a server to become available.
 *
 * NOTE: The MongoDB Node.js driver (v6+) removed the legacy uppercase
 * connectionTimeoutMS / socketTimeoutMS / maxIdleTimeMS options from the
 * top-level connect() config. Those keys are no longer honored and cause the
 * driver to throw "Unknown options: connectiontimeoutms, ..." which surfaces as
 * HTTP 500 in serverless routes. Only the camelCase driver options below are
 * standard and supported by Mongoose 9 / MongoDB driver 6.
 */
/*
 * BOUNDED CONNECT TIMEOUTS.
 *
 * Unbounded driver defaults (30s server selection / 30s connect) let a single
 * unreachable Atlas node hold a Vercel function open past its 30s ceiling —
 * the client saw a 504 for a request that was only ever going to time out.
 * Everything here is capped in the 5–8s range so a dead cluster fails fast
 * and deterministically.
 */
export const MONGO_SERVER_SELECTION_TIMEOUT_MS = 5000;
export const MONGO_CONNECT_TIMEOUT_MS = 5000;
/** Per-attempt server-selection ceiling: allow a cold Atlas handshake to finish. */
export const MONGO_SERVER_SELECTION_SERVERLESS_TIMEOUT_MS = 6000;
export const MONGO_SERVER_SELECTION_LOCAL_TIMEOUT_MS = 8000;
export const MONGO_SOCKET_TIMEOUT_MS = 15000;
export const MONGO_WAIT_QUEUE_TIMEOUT_MS = 5000;
/**
 * Keep idle pooled sockets around longer than a typical pause between dashboard
 * interactions.
 *
 * `maxIdleTimeMS` was 10 s: any request arriving more than 10 s after the last
 * one found the pool already reaped and paid a FULL TLS + auth handshake
 * (~5–9 s on a high-latency link) for a single query — which is what pushed
 * `/api/stores/update` near/past the 30 s ceiling (504). 60 s keeps the warm
 * pool alive while still letting serverless idle out between invocations.
 */
export const MONGO_MAX_IDLE_TIME_MS = 60 * 1000;
/**
 * Hard ceiling for one connection handshake.
 *
 * 6.5s was too tight whenever a cold start also needs the SRV→DoH/nslookup
 * seed lookup (~2–4s on Windows) AND the Atlas TLS + auth handshake (~4–5s):
 * the deadline fired before `mongoose.connect()` could finish, `connectToDatabase`
 * threw `… timed out after 6500ms`, and `POST /api/stores/update` answered 503
 * even though the cluster was reachable (GET routes relied on a different
 * ready-flag and answered 200).
 *
 * Serverless keeps a bounded ceiling (still well under the 30s function limit);
 * a non-serverless dev/Node host may take longer on a cold DNS lookup, so it
 * gets a larger window.
 */
const MONGO_CONNECT_DEADLINE_SERVERLESS_MS = 12000;
const MONGO_CONNECT_DEADLINE_LOCAL_MS = 20000;
export const MONGO_CONNECT_DEADLINE_MS = (process.env.VERCEL || process.env.VERCEL_ENV)
  ? MONGO_CONNECT_DEADLINE_SERVERLESS_MS
  : MONGO_CONNECT_DEADLINE_LOCAL_MS;
const MONGO_TRANSIENT_COOLDOWN_MS = 5 * 1000;
const MONGO_AUTH_COOLDOWN_MS = 60 * 1000;
const MONGO_IDLE_PING_THRESHOLD_MS = 30 * 1000;

export function getConnectionOpts(dbName: string) {
  const isServerless = Boolean(process.env.VERCEL || process.env.VERCEL_ENV);
  return {
    dbName,
    bufferCommands: false,
    // Keep serverless pool lean so concurrent lambdas do not exhaust Atlas M0
    // connection limits or retain dead sockets across freeze/thaw cycles.
    maxPoolSize: isServerless ? 5 : 10,
    minPoolSize: 0,
    maxIdleTimeMS: MONGO_MAX_IDLE_TIME_MS,
    connectTimeoutMS: MONGO_CONNECT_TIMEOUT_MS,
    // Bounded socket timeout: a stalled socket must never hold a serverless
    // request open until Vercel's 30s function ceiling kills it.
    socketTimeoutMS: MONGO_SOCKET_TIMEOUT_MS,
    serverSelectionTimeoutMS: isServerless
      ? MONGO_SERVER_SELECTION_SERVERLESS_TIMEOUT_MS
      : MONGO_SERVER_SELECTION_LOCAL_TIMEOUT_MS,
    heartbeatFrequencyMS: 10000,
    waitQueueTimeoutMS: MONGO_WAIT_QUEUE_TIMEOUT_MS,
    retryWrites: true,
    retryReads: true,
  };
}

/** True when an error indicates the MongoDB topology/pool is closed, dead, or conflicted. */
export function isMongoTopologyClosedError(err: unknown): boolean {
  const name = String((err as any)?.name || '');
  const msg = String((err as any)?.message || err || '');
  return (
    name === 'MongoTopologyClosedError' ||
    name === 'MongoNotConnectedError' ||
    name === 'MongoNetworkTimeoutError' ||
    /topology is (closed|not alive)|topology closed|client must be connected|connection.*closed|pool.*destroyed|pool cleared|openUri\(\)|different connection strings|server selection timed out|ECONNRESET|ETIMEDOUT/i.test(msg)
  );
}

/** True when a Mongoose connection is connected AND its underlying driver topology is alive. */
export function isConnectionTopologyAlive(conn: any): boolean {
  if (!conn) return false;
  if (Number(conn.readyState ?? 0) !== 1) return false;
  try {
    const client = typeof conn.getClient === 'function' ? conn.getClient() : conn.client;
    if (!client) return false;
    // In MongoDB driver v7, client.close() clears `client.topology = undefined`.
    const topo = client.topology;
    if (!topo) return false;
    if (typeof topo.isDestroyed === 'function' && topo.isDestroyed()) return false;
    const state = topo.s?.state;
    if (state !== undefined && state !== 'connected') return false;
    if (typeof topo.isConnected === 'function' && !topo.isConnected()) return false;
    return true;
  } catch {
    return false;
  }
}

/** Lightweight ping to catch silently dropped sockets after serverless freeze/thaw. */
async function pingConnectionAlive(conn: any, timeoutMs: number = 1500): Promise<boolean> {
  if (!isConnectionTopologyAlive(conn)) return false;
  try {
    const client = typeof conn.getClient === 'function' ? conn.getClient() : conn.client;
    const adminDb = client?.db?.('admin') ?? conn.db?.admin?.();
    if (!adminDb || typeof adminDb.command !== 'function') return false;
    await raceWithDeadline(adminDb.command({ ping: 1 }), timeoutMs, 'MongoDB ping timeout');
    return isConnectionTopologyAlive(conn);
  } catch {
    return false;
  }
}

/** True when the shared default Mongoose connection is live and ready for queries. */
export function isMongoReady(): boolean {
  return isConnectionTopologyAlive(mongoose.connection) && Boolean(mongoose.connection.db);
}

/** Reset the cached connection promise/handle if a query hit a closed/dead topology error. */
export function resetConnectionOnError(err: unknown): boolean {
  if (!isMongoTopologyClosedError(err)) return false;
  resetConnection();
  return true;
}

function clearTenantDbCache(): void {
  try {
    const cache: Map<string, Promise<any[]>> | undefined = (global as any).__tenantDbCache;
    cache?.clear?.();
  } catch { /* ignore */ }
}

function raceWithDeadline<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), Math.max(100, ms));
    if (timer && typeof (timer as any).unref === 'function') (timer as any).unref();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

export type MongoFailure = {
  /** Machine-readable reason the DB is unusable. */
  code: 'not_configured' | 'auth_failed' | 'dns_failed' | 'timeout' | 'connection_failed';
  /** Operator-facing sentence safe to return in an API payload. */
  message: string;
  /** Raw driver message, for logs only (never contains credentials). */
  detail?: string;
};

/**
 * Translate a mongoose/driver connection error into an actionable, non-leaky
 * description. Callers use this to report DB trouble in a JSON envelope instead
 * of throwing an opaque 500 at the dashboard.
 */
export function describeMongoError(err: unknown): MongoFailure {
  const raw = (err as any)?.message || String(err || '');
  const detail = raw && !/MONGODB_URI is not set/.test(raw) ? raw : undefined;

  if (!isMongoConfigured()) {
    return {
      code: 'not_configured',
      message: 'Database is not configured: neither MONGODB_URI nor MONGODB_URI_2 is set on the server. Add one in Vercel > Settings > Environment Variables.',
    };
  }
  if (/authentication failed|bad auth|unauthorized|invalid credentials/i.test(raw)) {
    return { code: 'auth_failed', message: 'Database connection rejected: MONGODB_URI credentials are invalid or lack access to the cluster.', detail };
  }
  if (/ENOTFOUND|querySrv|getaddrinfo|DNS/i.test(raw)) {
    return { code: 'dns_failed', message: 'Database host could not be resolved: the cluster hostname in MONGODB_URI is wrong or unreachable.', detail };
  }
  if (/timed out|timeout|server selection/i.test(raw)) {
    return { code: 'timeout', message: 'Database connection timed out: the cluster did not respond — check the Atlas IP allow-list (allow 0.0.0.0/0 for Vercel).', detail };
  }
  return { code: 'connection_failed', message: 'Database unavailable: could not establish a MongoDB connection.', detail };
}

/** True when an error is a MongoDB network/server-selection timeout (not auth). */
export function isMongoTimeoutError(err: unknown): boolean {
  const name = String((err as any)?.name || '');
  const msg = String((err as any)?.message || err || '');
  return (
    name === 'MongoNetworkTimeoutError' ||
    name === 'MongoServerSelectionError' ||
    name === 'MongoExecutionTimeoutError' ||
    /timed out|timeout|server selection|not responding|ECONNRESET|ETIMEDOUT|ENOTFOUND|querySrv/i.test(msg)
  );
}

/** Credentials stripped, so a failure log can never leak the URI. */
function redactUri(uri: string): string {
  return uri.replace(/\/\/[^@/]*@/, '//***:***@');
}

/**
 * Establish (or reuse) a single shared mongoose connection.
 *
 * SAFE URI FAILOVER:
 *   1. The PRIMARY URI (MONGODB_URI / MONGODB_URL / DATABASE_URL) is always
 *      tried first, including one clean retry after closing a stale handle.
 *   2. The BACKUP URI (MONGODB_FALLBACK_URI, or the legacy MONGODB_URI_2) is
 *      tried ONLY when the primary fails its connection/topology checks after
 *      that retry — or when no primary URI is configured at all.
 *   3. The pool is then PINNED to whichever cluster succeeded (backup pin
 *      expires after MONGO_SECONDARY_PIN_MS, after which the primary is probed
 *      again). One clear warning names the active cluster. Writes are never
 *      split across both clusters: every caller shares this single pool.
 *
 * Throws a descriptive Error only when EVERY candidate has failed, so callers
 * can surface real details instead of an opaque 500.
 */
export async function connectToDatabase(dbName: string = DB_NAME): Promise<typeof mongoose> {
  const canonicalUri = getCanonicalMongoUri();
  if (!canonicalUri) {
    throw new Error(
      '[MongoDB] Neither MONGODB_URI nor MONGODB_FALLBACK_URI (MONGODB_URI_2) is set. Add one in your environment variables.'
    );
  }

  attachClientSync();
  setupConnectionListeners(mongoose);

  const resetStaleDefault = async (reason: string) => {
    console.warn(`[MongoDB] ${reason}; closing and resetting cached connection.`);
    cached.conn = null;
    cached.promise = null;
    cached.uri = null;
    cached.lastVerifiedAt = null;
    markReady(false);
    (global as any).__mongooseLiveClient = null;
    clearTenantDbCache();
    await mongoose.disconnect().catch(() => undefined);
  };

  // Fast path: verify topology liveness before reusing any cached connection.
  // If idle past MONGO_IDLE_PING_THRESHOLD_MS (common after Vercel freeze/thaw),
  // confirm with a short ping so silently dropped sockets trigger a clean reconnect.
  if (isConnectionTopologyAlive(mongoose.connection)) {
    const idleLong = !cached.lastVerifiedAt || (Date.now() - cached.lastVerifiedAt > MONGO_IDLE_PING_THRESHOLD_MS);
    if (!idleLong || (await pingConnectionAlive(mongoose.connection, 1500))) {
      cached.conn = mongoose;
      if (!cached.uri) cached.uri = canonicalUri;
      if (!cached.activeCluster) {
        cached.activeCluster = (cached.uri || canonicalUri) === readMongoUri('primary') ? 'primary' : 'secondary';
      }
      cached.lastVerifiedAt = Date.now();
      cached.failureAt = null;
      cached.failureMessage = null;
      cached.unreachableAt = null;
      markReady(true);
      return cached.conn;
    }
    await resetStaleDefault('Cached connection failed idle ping');
  } else {
    const currentState = Number(mongoose.connection.readyState ?? 0);
    if (currentState !== 0 && currentState !== 2) {
      await resetStaleDefault(`Stale/closed topology detected (readyState=${currentState})`);
    }
  }

  // Short rapid-fail cooldown so an unreachable cluster fails in <1ms instead of
  // stacking multiple timeouts inside one request or burst.
  if (cached.failureAt) {
    // Auth failures keep their long cooldown; transient network failures now
    // use a short cooldown so a write arriving moments after a failed read
    // still gets a clean reconnect attempt instead of being refused.
    const cooldown = cached.failureCooldownMs ?? MONGO_TRANSIENT_COOLDOWN_MS;
    const elapsed = Date.now() - cached.failureAt;
    if (elapsed < cooldown) {
      throw new Error(
        `[MongoDB] Unavailable (last failure ${Math.round(elapsed / 1000)}s ago): ${cached.failureMessage || 'connection failed'}`
      );
    }
    cached.failureAt = null;
    cached.failureMessage = null;
    cached.failureCooldownMs = null;
  }

  // Reuse the single in-flight connection promise across concurrent callers.
  // NEVER call mongoose.connect() again on top of readyState === 2 (prevents openUri() conflicts).
  if (cached.promise) {
    try {
      cached.conn = await raceWithDeadline(
        cached.promise,
        MONGO_CONNECT_DEADLINE_MS,
        `[MongoDB] Connection timed out after ${MONGO_CONNECT_DEADLINE_MS}ms`,
      );
      if (isConnectionTopologyAlive(mongoose.connection)) {
        return cached.conn;
      }
      await resetStaleDefault('In-flight connection resolved with closed topology');
      // Fall through to reconnect ONCE cleanly.
    } catch (err: any) {
      const message = String(err?.message || err);
      await resetStaleDefault(`In-flight connection failed (${message})`);
      if (!isMongoTopologyClosedError(err)) {
        throw new Error(`[MongoDB] Unable to establish connection: ${message}`);
      }
      // On stale/closed topology, fall through to reconnect ONCE cleanly.
    }
  }

  if (Number(mongoose.connection.readyState ?? 0) === 2) {
    try {
      await raceWithDeadline(
        mongoose.connection.asPromise(),
        MONGO_CONNECT_DEADLINE_MS,
        `[MongoDB] Connection handshake timed out after ${MONGO_CONNECT_DEADLINE_MS}ms`,
      );
      if (isConnectionTopologyAlive(mongoose.connection)) {
        cached.conn = mongoose;
        cached.uri = canonicalUri;
        cached.lastVerifiedAt = Date.now();
        markReady(true);
        return cached.conn;
      }
      await resetStaleDefault('Connection handshake completed with closed topology');
    } catch (err: any) {
      await resetStaleDefault(`Connection handshake failed (${err?.message || err})`);
    }
  }

  // Open the SINGLE canonical URI on the default mongoose connection, with ONE
  // clean reset-and-reconnect attempt if the topology drops/closes mid-handshake.
  const opts = getConnectionOpts(dbName);
  const primaryUri = readMongoUri('primary');
  const fallbackUri = readMongoUri('secondary');
  const pinnedToFallback = isPinnedToFallback();
  // SAFE FAILOVER ORDER: the primary URI is ALWAYS tried first and is retried
  // once on a transient/topology failure. The backup URI (MONGODB_FALLBACK_URI /
  // MONGODB_URI_2) is attempted ONLY after the primary has failed those retries,
  // or when no primary URI is configured at all.
  const targets: { label: MongoConnectionRole; uri: string }[] = [];
  if (primaryUri && !pinnedToFallback) targets.push({ label: 'primary', uri: primaryUri });
  if (fallbackUri && fallbackUri !== primaryUri) targets.push({ label: 'secondary', uri: fallbackUri });

  const openOnce = async (uri: string, label: MongoConnectionRole): Promise<typeof mongoose> => {
    const resolvedUri = await resolveMongoUriForDriver(uri);
    console.log(`[MongoDB] Opening canonical connection pool via ${label} URI (dbName=${dbName}, host=${redactUri(resolvedUri)})`);
    const connection = await raceWithDeadline(
      mongoose.connect(resolvedUri, opts),
      MONGO_CONNECT_DEADLINE_MS,
      `[MongoDB] Canonical ${label} connection timed out after ${MONGO_CONNECT_DEADLINE_MS}ms`,
    );
    // Verify the connection AND its driver topology before accepting it.
    if (!isConnectionTopologyAlive(connection.connection) || !(await pingConnectionAlive(connection.connection, 2000))) {
      throw new Error(`[MongoDB] Connected via ${label} but topology check (ping) failed.`);
    }
    return connection;
  };

  const promise = (async () => {
    let lastErr: any;
    let lastLabel: MongoConnectionRole = primaryUri ? 'primary' : 'secondary';
    for (const target of targets) {
      lastLabel = target.label;
      // The primary gets one clean retry on a topology/transient failure; the
      // backup gets a single attempt so a fully dead environment fails fast.
      const maxAttempts = target.label === 'primary' ? 2 : 1;
      for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        try {
          const connection = await openOnce(target.uri, target.label);
          cached.conn = connection;
          cached.uri = target.uri;
          cached.activeCluster = target.label;
          cached.activeDbName = dbName;
          if (target.label === 'secondary' && primaryUri) {
            const state = mongoFailoverState();
            state.pinnedUntil = Date.now() + MONGO_SECONDARY_PIN_MS;
          }
          cached.lastVerifiedAt = Date.now();
          cached.failureAt = null;
          cached.failureMessage = null;
          cached.failureCooldownMs = null;
          cached.unreachableAt = null;
          markReady(true);
          logActiveCluster(target.label, dbName, primaryUri ? lastErr : undefined);
          return connection;
        } catch (err: any) {
          lastErr = err;
          const msg = String(err?.message || err);
          // Cleanly close & reset before a retry or before moving to the next URI.
          await mongoose.disconnect().catch(() => undefined);
          (global as any).__mongooseLiveClient = null;
          clearTenantDbCache();
          if (attempt + 1 < maxAttempts) {
            console.warn(`[MongoDB] ${target.label} connection attempt ${attempt + 1} failed (${safeDbError(msg)}) — closing stale handle and retrying once.`);
            continue;
          }
          if (target.label === 'primary' && fallbackUri && fallbackUri !== primaryUri) {
            console.warn(`[MongoDB] Primary connection failed after retry (${safeDbError(msg)}); checking backup URI.`);
          }
          break;
        }
      }
    }
    if (!lastErr && pinnedToFallback) lastErr = new Error('[MongoDB] Fallback URI unavailable while pinned to backup cluster.');
    (lastErr as any).__mongoLabel = lastLabel;
    throw lastErr || new Error('[MongoDB] Connection failed.');
  })().catch(async (err: any) => {
    const label: MongoConnectionRole = err?.__mongoLabel || (primaryUri ? 'primary' : 'secondary');
    const message = String(err?.message || err);
    const isAuth = /bad auth|authentication failed|auth failed|invalid credentials/i.test(message);
    cached.promise = null;
    cached.conn = null;
    cached.uri = null;
    cached.activeCluster = null;
    cached.lastVerifiedAt = null;
    const isAuthFailure = /bad auth|authentication failed|auth failed|invalid credentials/i.test(message);
    const isTimeout = isMongoTimeoutError(err) || /timed out|timeout|server selection/i.test(message);
    /*
     * ISOLATE READ TIMEOUTS FROM OTHER ROUTES.
     *
     * A transient timeout here (server selection / connect deadline) used to
     * write a global `failureAt` that made EVERY subsequent route on this warm
     * instance fail fast for 5s — so a timed-out analytics read could make a
     * /api/store/shipping-config read or write answer unavailable even though
     * the cluster had recovered. A timeout now records ONLY the read-only
     * `unreachableAt` mark (read callers fail fast; writes still get a clean
     * reconnect). Only genuine auth failures keep the long global cooldown.
     */
    cached.unreachableAt = isAuthFailure ? null : Date.now();
    cached.failureAt = (isAuthFailure || !isTimeout) ? Date.now() : null;
    cached.failureMessage = (isAuthFailure || !isTimeout) ? message : null;
    if (isAuth) cached.failureMessage = `Authentication failed for the ${label} URI. Check the username and password.`;
    // Auth failures keep their long cooldown; transient/topology failures only
    // get a short one so later writes are not poisoned by an earlier timeout.
    cached.failureCooldownMs = isAuth ? MONGO_AUTH_COOLDOWN_MS : MONGO_TRANSIENT_COOLDOWN_MS;
    /*
     * ISOLATE PER-REQUEST FAILURES FROM THE SHARED READY FLAG.
     *
     * A transient timeout only means "the cluster is unreachable right now".
     * Flipping the shared master `ready` promise false for that would make
     * every concurrent/next route treat a meanwhile-recovered pool as dead.
     * Only a genuine auth rejection (a persistent misconfiguration) flips it.
     */
    if (isAuth) markReady(false);
    (global as any).__mongooseLiveClient = null;
    clearTenantDbCache();
    // Cleanly tear down a half-open / conflicted default connection so the next
    // attempt starts from readyState=0 instead of hitting openUri() again.
    if (Number(mongoose.connection.readyState ?? 0) !== 1 || !isConnectionTopologyAlive(mongoose.connection)) {
      await mongoose.disconnect().catch(() => undefined);
    }
    console.error('[MongoDB] Connection failed:', message);
    throw new Error(isAuth ? cached.failureMessage! : message);
  });

  cached.promise = promise;
  promise.catch(() => undefined);

  try {
    cached.conn = await promise;
    return cached.conn;
  } catch (err: any) {
    throw new Error(`[MongoDB] Unable to establish connection: ${err?.message || err}`);
  }
}

/** Failover pin state (global so it survives serverless module re-evaluation). */
function mongoFailoverState(): MongoFailoverState {
  return global.__mongoFailoverState ?? (global.__mongoFailoverState = { pinnedUntil: null });
}

function isPinnedToFallback(): boolean {
  const until = mongoFailoverState().pinnedUntil;
  if (!until) return false;
  if (Date.now() < until) return true;
  mongoFailoverState().pinnedUntil = null;
  return false;
}

/**
 * Log ONE clear warning stating which cluster the shared pool is bound to.
 * Writes never fan out across both clusters: the whole app uses the single
 * active cluster until the process restarts or the pin expires and the
 * primary passes its connection/topology checks again.
 */
function logActiveCluster(label: MongoConnectionRole, dbName: string, primaryError?: unknown): void {
  if (label === 'primary') {
    cached.activeClusterWarned = false;
    if (!cached.primaryActiveLogged) {
      cached.primaryActiveLogged = true;
      console.log(`[MongoDB] Active cluster: PRIMARY (MONGODB_URI), db=${dbName}. Writes go to the primary cluster only.`);
    }
    return;
  }
  if (cached.activeClusterWarned) return;
  cached.activeClusterWarned = true;
  const reason = primaryError ? ` Primary failed: ${safeDbError(primaryError)}.` : ' No primary MONGODB_URI is configured.';
  console.warn(
    `[MongoDB] WARNING: Active cluster is the BACKUP/FAILOVER URI (MONGODB_FALLBACK_URI/MONGODB_URI_2), db=${dbName}.${reason} ` +
    'All reads and writes (shippingConfig, orders, etc.) are pinned to this single backup cluster — nothing is split across clusters.',
  );
}

/**
 * Register that the cluster was proven unreachable by a failed read probe,
 * without tearing down any other caller's state. Read-only callers use this
 * after they have already decided their own request is done, so subsequent
 * read probes fail fast instead of timing out again.
 */
export function markMongoUnreachable(): void {
  cached.unreachableAt = Date.now();
}

/**
 * Which cluster the shared pool is currently bound to, or null when not
 * connected. Callers that must refuse to write during a failover (e.g. orders)
 * can check this: `'secondary'` means the primary was unreachable.
 */
export function getActiveMongoCluster(): MongoConnectionRole | null {
  if (!isConnectionTopologyAlive(mongoose.connection)) return null;
  return cached.activeCluster ?? null;
}

/** True when the shared pool is deliberately pinned to the backup cluster. */
export function isMongoPinnedToFallback(): boolean {
  return isPinnedToFallback() && cached.activeCluster !== 'primary';
}

/**
 * True when the shared cluster was recently proven unreachable (a timeout /
 * topology error, NOT a credential rejection) and the failure is still fresh.
 *
 * READ-ONLY callers use this to answer with a graceful retryable payload
 * immediately rather than stacking another full multi-second connect timeout.
 *
 * It deliberately does NOT clear the cached connection or fail future writes:
 * an explicit write path can still reset and try its own clean reconnect, so
 * a transient timeout seen by one route never poisons the pool for others.
 */
export function isMongoRecentlyUnreachable(withinMs: number = MONGO_TRANSIENT_COOLDOWN_MS): boolean {
  const at = cached.unreachableAt;
  if (!at) return false;
  if (Date.now() - at > withinMs) {
    cached.unreachableAt = null;
    return false;
  }
  return true;
}

/** Clear a recorded unreachable mark (e.g. after a successful probe). */
export function clearMongoUnreachableMark(): void {
  cached.unreachableAt = null;
}

/** Settle the master readiness promise (true = pool open, false = failed). */
function markReady(ok: boolean): void {
  cached.ready = Promise.resolve(ok);
}

/**
 * Run `fn` only once the shared pool has been awaited ready.
 *
 * This is what guarantees a native `Db` query is never issued on a pool that
 * is still connecting or reconnecting in a just-thawed serverless container —
 * the driver would reject that with "Client must be connected before running
 * operations". The readiness promise never rejects; on failure the wrapped
 * query still runs (letting the driver report its own real error) rather than
 * leaking a connection error.
 */
export async function awaitMongoReady<T>(fn: () => Promise<T> | T): Promise<T> {
  try {
    const pending = cached.ready ?? (cached.promise ? cached.promise.then(() => true, () => false) : null);
    if (pending) await pending;
  } catch { /* readiness is best-effort here */ }
  return fn();
}

/**
 * Keep every cached native `Db` handle aligned with the CURRENT live client.
 *
 * On a serverless container the official driver pattern is to record the
 * `MongoClient` that actually opened (`connected`) and build handles from it.
 * A `Db` captured earlier belongs to a PREVIOUS client, so once the pool is
 * replaced (reconnect after a freeze) it throws "Client must be connected".
 * Listening for `connected` here lets `getLiveClient()` always return the
 * client that is connected NOW.
 */
function attachClientSync(): void {
  if (cached.clientSyncAttached) return;
  cached.clientSyncAttached = true;
  try {
    const conn: any = mongoose.connection;
    const sync = () => {
      try {
        const client = typeof conn.getClient === 'function' ? conn.getClient() : null;
        if (client) (global as any).__mongooseLiveClient = client;
      } catch { /* ignore */ }
    };
    sync();
    conn?.on?.('connected', sync);
    // Later imports of this module see the same attached flag via `cached`.
    cached.clientSyncAttached = true;
  } catch { /* ignore */ }
}

/** The MongoClient currently backing the shared pool, or null. */
export function getLiveMongoClient(): any {
  try {
    const conn: any = mongoose.connection;
    const client = typeof conn.getClient === 'function' ? conn.getClient() : null;
    if (client) {
      (global as any).__mongooseLiveClient = client;
      return client;
    }
  } catch { /* ignore */ }
  // Fall back to the client recorded when the pool connected: on a freshly
  // evaluated module the `connected` listener may not have fired yet.
  return (global as any).__mongooseLiveClient || null;
}

/**
 * A native `Db` handle for `dbName` built from the CURRENT live client, so it
 * can never be a stale view left behind by a replaced pool.
 */
export function getLiveMongoDb(dbName: string = DB_NAME): any {
  try {
    const client = getLiveMongoClient();
    if (client && typeof client.db === 'function') return client.db(dbName);
  } catch { /* ignore */ }
  return null;
}

// Note: Default mongoose connection intentionally uses a SINGLE canonical URI
// (see `getCanonicalMongoUri()` and `connectToDatabase()`). Multi-URI failover
// on the default connection caused Mongoose `openUri()` conflicts.

/**
 * Open the secondary Atlas pool independently from Mongoose's primary pool.
 * This is intentionally a separate `Connection`: switching URI 2 must never
 * replace the models and transactions used by core order/auth routes.
 */
/**
 * The database named in a connection URI, or '' when it names none.
 *
 * `mongodb+srv://…/?opts` (no path) and `mongodb://…/` both name no database;
 * a reader must then fall back to the explicit `dbName` it was asked for
 * instead of the driver's default.
 */
export function uriDatabaseName(uri: string): string {
  try {
    const withoutScheme = String(uri || '').replace(/^mongodb(\+srv)?:\/\//i, '');
    const afterHosts = withoutScheme.slice(withoutScheme.indexOf('/') + 1);
    if (withoutScheme.indexOf('/') === -1) return '';
    const name = afterHosts.split('?')[0];
    return decodeURIComponent(name || '').trim();
  } catch {
    return '';
  }
}

/**
 * NO SILENT FAILOVER TO THE OTHER CLUSTER BEFORE THE WRITE IS AUTHORITATIVE.
 *
 * The primary URI handshake can fail transiently (Atlas blip, IP allow-list
 * propagation) while the mongoose connection is still in a non-zero state, and
 * `connectWithFailover` legitimately answers "reuse the shared connection". On
 * this deployment that shared connection is the SECONDARY cluster — the empty
 * one — so a caller that trusted the returned handle wrote its data (and read
 * nothing back) on the WRONG cluster and reported "saved" with ৳0 everywhere.
 *
 * `connectWithFailover` returns the `mongoose` MODULE (not a connection) for
 * that reuse case. A caller that needs to be certain of the cluster can detect
 * it: `conn === mongoose` means "the primary URI did NOT authenticate here",
 * and the shared connection may belong to any cluster.
 */
function connectionIsFailoverReuse(connection: any): boolean {
  return connection === mongoose;
}

export async function connectToSecondaryDatabase(dbName: string = DB_NAME): Promise<mongoose.Connection> {
  /* SECONDARY is a preference, not a requirement. A deployment with only
   * MONGODB_URI set used to throw here and every catalogue read silently
   * dropped to the file mirror; the primary is a perfectly good catalog
   * source, so it is the fallback rather than an error. */
  return connectNamedPool('secondary', readMongoUri('secondary') || readMongoUri('primary'), secondaryCached, dbName);
}

/**
 * Await a named pool's readiness (connecting → connected) before querying.
 * A connection still in `connecting` state is awaited instead of being queried
 * immediately (which throws "Client must be connected before running operations").
 */
export async function awaitConnectionReady(connection: mongoose.Connection | null): Promise<boolean> {
  if (!connection) return false;
  try {
    const state = (): number => Number((connection as any).readyState);
    if (state() === 1) return isConnectionTopologyAlive(connection);
    if (state() === 2) {
      await Promise.race([
        connection.asPromise ? connection.asPromise() : new Promise(() => undefined),
        new Promise((resolve) => setTimeout(resolve, MONGO_CONNECT_DEADLINE_MS)),
      ]);
    }
    return state() === 1 && isConnectionTopologyAlive(connection);
  } catch {
    return false;
  }
}

/**
 * A DEDICATED pool for the PRIMARY URI, independent of the shared connection.
 *
 * The shared `mongoose.connect()` pool is chosen by failover: when the primary
 * briefly fails to authenticate, the app settles on MONGODB_URI_2 — a DIFFERENT
 * cluster whose `zidbdsaas` database has no stores / products / orders. From
then on every tenant read is answered by the empty cluster and the dashboard
 * renders "No products found" indefinitely, even after the primary recovers.
 *
 * This pool is opened directly against MONGODB_URI, so the data-bearing cluster
 * is always among the candidates a route reads (see `getAllTenantDbs`).
 */
export async function connectToPrimaryDatabase(dbName: string = DB_NAME): Promise<mongoose.Connection> {
  const uri = readMongoUri('primary');
  if (!uri) throw new Error('[MongoDB] MONGODB_URI is not set for the primary database.');
  return connectNamedPool('primary-direct', uri, primaryDirectCached, dbName);
}

/**
 * The SAME database `getMongoDb()` uses, but it tells the caller when that
 * handle is only a failover reuse (see `connectionIsFailoverReuse`).
 *
 * Used by the wallet: writing a credit into the wrong cluster is worse than
 * failing, because the money then "disappears" while every screen says Paid.
 */
export async function getPrimaryTrustedDb(dbName: string = DB_NAME): Promise<any | null> {
  if (listMongoUriCandidates().length === 0) return null;
  try {
    const connection: any = await connectToDatabase(dbName);
    if (connectionIsFailoverReuse(connection)) {
      // The primary did not authenticate on this attempt: the shared pool may be
      // the empty secondary, so do NOT hand it out as "primary".
      const state = (mongoose.connection.readyState as number);
      if (state !== 1) return null;
    }
    const client = typeof mongoose.connection.getClient === 'function' ? mongoose.connection.getClient() : null;
    const db = client ? client.db(dbName) : mongoose.connection.db;
    return db || null;
  } catch {
    return null;
  }
}

/** Shared implementation for the named, non-default connection pools. */
async function connectNamedPool(
  label: string,
  rawUri: string,
  cache: SecondaryCache,
  dbName: string,
): Promise<mongoose.Connection> {
  const cleanRaw = String(rawUri || '').trim();
  if (!cleanRaw) {
    throw new Error(`[MongoDB] No URI configured for the ${label} database.`);
  }

  // Reuse the single canonical default connection when it already targets this URI
  // and (for primary-direct) is actually bound to the primary cluster.
  if (
    getCanonicalMongoUri() === cleanRaw &&
    isConnectionTopologyAlive(mongoose.connection) &&
    (label !== 'primary-direct' || cached.activeCluster === 'primary')
  ) {
    return mongoose.connection;
  }

  // Short cooldown on recently failed named pool.
  if (cache.failureAt && Date.now() - cache.failureAt < MONGO_TRANSIENT_COOLDOWN_MS) {
    throw new Error(`[MongoDB] ${label} unavailable: ${cache.failureMessage || 'connection failed'}`);
  }

  if (cache.conn && isConnectionTopologyAlive(cache.conn)) {
    return cache.conn;
  }

  // Adopt an in-flight connection instead of opening a second pool.
  if (cache.promise) {
    try {
      const conn = await raceWithDeadline(
        cache.promise,
        MONGO_CONNECT_DEADLINE_MS,
        `[MongoDB] ${label} connection timed out after ${MONGO_CONNECT_DEADLINE_MS}ms`,
      );
      if (isConnectionTopologyAlive(conn)) return conn;
      cache.promise = null;
      cache.conn = null;
      throw new Error(`[MongoDB] ${label} topology closed.`);
    } catch (err: any) {
      cache.promise = null;
      cache.conn = null;
      throw err;
    }
  }

  if (cache.conn && !isConnectionTopologyAlive(cache.conn)) {
    await cache.conn.close().catch(() => undefined);
    cache.conn = null;
    cache.promise = null;
  }

  /*
   * Same safe failover rule as the shared pool: for the backup-preferring
   * 'secondary' pool, try the PRIMARY URI first (with one retry) and only use
   * the backup URI once the primary has failed its connection/topology checks.
   * 'primary-direct' only ever opens the primary URI.
   */
  const primaryUri = readMongoUri('primary');
  const backupUri = readMongoUri('secondary');
  const namedTargets: { uri: string; role: MongoConnectionRole }[] =
    label === 'secondary'
      ? (primaryUri
          ? [
              { uri: primaryUri, role: 'primary' as MongoConnectionRole },
              ...(backupUri && backupUri !== primaryUri ? [{ uri: backupUri, role: 'secondary' as MongoConnectionRole }] : []),
            ]
          : [{ uri: cleanRaw, role: 'secondary' as MongoConnectionRole }])
      : label === 'primary-direct'
        ? [{ uri: cleanRaw, role: 'primary' as MongoConnectionRole }]
        : [
            { uri: cleanRaw, role: 'primary' as MongoConnectionRole },
            ...(backupUri && backupUri !== cleanRaw ? [{ uri: backupUri, role: 'secondary' as MongoConnectionRole }] : []),
          ];

  const openNamed = async (raw: string, role: MongoConnectionRole): Promise<mongoose.Connection> => {
    const uri = await resolveMongoUriForDriver(raw);
    if (!uri || /^\s*$/.test(uri)) {
      throw new Error(`[MongoDB] No URI configured for the ${label} database.`);
    }
    const roleDb = uriDatabaseName(uri) || dbName;
    console.log(`[MongoDB] Opening ${label} connection pool via ${role} URI (dbName=${roleDb})`);
    return raceWithDeadline(
      mongoose.createConnection(uri, getConnectionOpts(roleDb)).asPromise(),
      MONGO_CONNECT_DEADLINE_MS,
      `[MongoDB] ${label} connection timed out after ${MONGO_CONNECT_DEADLINE_MS}ms`,
    ).then(async (connection) => {
      if (!isConnectionTopologyAlive(connection)) {
        throw new Error(`[MongoDB] ${label} connected with closed topology.`);
      }
      if (!(await pingConnectionAlive(connection, 2000))) {
        await connection.close().catch(() => undefined);
        throw new Error(`[MongoDB] ${label} topology check (ping) failed on ${role} URI.`);
      }
      return connection;
    });
  };

  const promise = (async () => {
    let lastErr: any;
    for (const target of namedTargets) {
      const maxAttempts = target.role === 'primary' ? 2 : 1;
      for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        try {
          const connection = await openNamed(target.uri, target.role);
          cache.activeRole = target.role;
          if (target.role === 'secondary' && primaryUri) {
            console.warn(`[MongoDB] WARNING: ${label} pool active on BACKUP cluster (MONGODB_FALLBACK_URI/MONGODB_URI_2) after primary failed.`);
          }
          return connection;
        } catch (err: any) {
          lastErr = err;
          if (attempt + 1 < maxAttempts) {
            console.warn(`[MongoDB] ${label} ${target.role} attempt ${attempt + 1} failed (${safeDbError(err)}); retrying once.`);
            continue;
          }
          if (target.role === 'primary' && namedTargets.length > 1) {
            console.warn(`[MongoDB] ${label} primary failed after retry (${safeDbError(err)}); checking backup URI.`);
          }
        }
      }
    }
    throw lastErr || new Error(`[MongoDB] ${label} connection failed.`);
  })()
    .then((connection: any) => {
        if (!isConnectionTopologyAlive(connection)) {
          throw new Error(`[MongoDB] ${label} connected with closed topology.`);
        }
        cache.conn = connection;
        cache.uri = cache.activeRole === 'secondary' ? backupUri : (cache.activeRole === 'primary' && label === 'secondary' ? primaryUri : cleanRaw);
        cache.failureAt = null;
        cache.failureMessage = null;
        if (!cache.listenersAttached) {
          cache.listenersAttached = true;
          const onDrop = () => {
            cache.conn = null;
            cache.promise = null;
            if (label === 'primary-direct') (global as any).__mongoosePrimaryLiveClient = null;
            else if (label === 'secondary') (global as any).__mongooseSecondaryLiveClient = null;
            clearTenantDbCache();
          };
          connection.on('disconnected', onDrop);
          connection.on('close', onDrop);
          connection.on('error', (err) => {
            if (isMongoTopologyClosedError(err)) onDrop();
          });
        }
        try {
          const client = typeof (connection as any).getClient === 'function' ? (connection as any).getClient() : null;
          if (client) {
            if (label === 'primary-direct') (global as any).__mongoosePrimaryLiveClient = client;
            else if (label === 'secondary') (global as any).__mongooseSecondaryLiveClient = client;
          }
        } catch { /* ignore */ }
        console.log(`[MongoDB] ${label} connection established`);
        return connection;
    })
    .catch((err) => {
    cache.promise = null;
    cache.conn = null;
    cache.failureAt = Date.now();
    cache.failureMessage = String(err?.message || err);
    console.error(`[MongoDB] ${label} connection failed:`, err?.message || err);
    throw new Error(`[MongoDB] ${label} connection failed: ${err?.message || err}`);
  });

  cache.promise = promise;
  promise.catch(() => undefined);
  return promise;
}

async function connectToSecondaryDatabaseLegacy(dbName: string = DB_NAME): Promise<mongoose.Connection> {
  return connectToSecondaryDatabase(dbName);
}

/**
 * Set up connection event listeners for error handling and pool management.
 */
function setupConnectionListeners(mongooseInstance: typeof mongoose): void {
  if (cached.listenersAttached) return;
  cached.listenersAttached = true;
  const conn = mongooseInstance.connection;

  /*
   * ONLY RESET ON A GENUINELY FATAL TOPOLOGY / AUTH ERROR.
   *
   * The driver emits `disconnected` / `close` for TRANSIENT events too (a
   * single idle socket reaped by maxIdleTimeMS, a brief Atlas blip, a
   * serverless freeze/thaw half-close). Previously every one of those wiped
   * `cached.promise` / `cached.conn` and logged
   *   "[MongoDB] Connection disconnected; resetting cached connection promise."
   * even though the pool was healthy — the next request then had to pay a full
   * cold reconnect (SRV lookup + TLS + auth) while concurrent requests raced a
   * nulled cache, which is what made writes intermittently stall to the 30 s
   * ceiling (504).
   *
   * Now a drop event only resets when the topology is ACTUALLY dead (checked
   * via `isConnectionTopologyAlive`), and a transient drop flips `ready` false
   * only until the pool reports alive again (the driver auto-reconnects and
   * emits `reconnected`, which restores `ready`). A healthy pooled client is
   * never torn down.
   */
  const isFatalTopologyError = (err: unknown): boolean => {
    const name = String((err as any)?.name || '');
    const msg = String((err as any)?.message || err || '');
    return (
      name === 'MongoTopologyClosedError' ||
      name === 'MongoServerClosedError' ||
      /topology is (closed|not alive)|topology closed|pool (was )?destroyed|MongoServerSelectionError.*bad auth|authentication failed|bad auth/i.test(msg)
    );
  };

  const forceReset = (reason: string) => {
    // Never thrash while a fresh connect attempt is in flight.
    if (cached.promise && !cached.conn) return;
    console.warn(`[MongoDB] ${reason}; resetting cached connection promise.`);
    cached.conn = null;
    cached.promise = null;
    cached.uri = null;
    cached.lastVerifiedAt = null;
    markReady(false);
    (global as any).__mongooseLiveClient = null;
    clearTenantDbCache();
  };

  /** React to a drop event without tearing down a healthy pool. */
  const onDropEvent = (reason: string) => {
    if (cached.promise && !cached.conn) return; // mid-handshake noise
    // If the driver topology is still alive, this was transient: keep the
    // pool (and its promise) so the next query reuses it. Only flip `ready`
    // false so callers re-verify rather than assuming the old flag.
    if (isConnectionTopologyAlive(mongooseInstance.connection)) {
      cached.ready = Promise.resolve(false);
      return;
    }
    // Topology genuinely closed: clear the cache so the next call reconnects.
    // (The driver may still auto-reconnect and emit `reconnected`.)
    if (cached.conn) {
      console.warn(`[MongoDB] ${reason}; cached topology is closed — it will reconnect on next use.`);
    }
    cached.conn = null;
    cached.promise = null;
    cached.lastVerifiedAt = null;
    cached.activeCluster = null;
    markReady(false);
    (global as any).__mongooseLiveClient = null;
    clearTenantDbCache();
  };

  conn.on('error', (err) => {
    console.error('[MongoDB] Connection error:', err?.message || err);
    if (isFatalTopologyError(err)) {
      forceReset('Fatal topology/auth error');
    }
  });

  conn.on('disconnected', () => onDropEvent('Connection disconnected'));
  conn.on('close', () => onDropEvent('Connection closed'));
  conn.on('closed', () => onDropEvent('Connection closed'));

  conn.on('connected', () => {
    // Re-adopt the live pool after an automatic driver reconnect.
    cached.conn = mongooseInstance;
    cached.lastVerifiedAt = Date.now();
    cached.unreachableAt = null;
    markReady(true);
    if (cached.activeCluster) logActiveCluster(cached.activeCluster, cached.activeDbName || DB_NAME);
  });

  conn.on('reconnected', () => {
    cached.conn = mongooseInstance;
    cached.lastVerifiedAt = Date.now();
    cached.failureAt = null;
    cached.failureMessage = null;
    cached.unreachableAt = null;
    markReady(true);
    console.log('[MongoDB] Connection reconnected');
  });
}

/**
 * Resolve the native MongoDB `Db` handle for a specific database. Reuses the
 * shared (global-cached) mongoose connection pool and fails fast instead of
 * hanging on secondary URI retries.
 */
export async function getMongoDb(
  dbName: string = DB_NAME,
  role: MongoConnectionRole = 'primary',
) {
  if (!getCanonicalMongoUri()) return null;

  if (role === 'secondary') {
    const secondaryUri = readMongoUri('secondary');
    if (!secondaryUri || secondaryUri === getCanonicalMongoUri()) {
      return getMongoDb(dbName, 'primary');
    }
    try {
      const connection = await connectToSecondaryDatabase(dbName);
      if (!isConnectionTopologyAlive(connection)) return null;
      return connection.db ?? (connection.getClient ? connection.getClient().db(dbName) : null);
    } catch {
      return null;
    }
  }

  try {
    await connectToDatabase(dbName);
    if (isConnectionTopologyAlive(mongoose.connection)) {
      const live = getLiveMongoDb(dbName);
      if (live) return live;
      const db = mongoose.connection.db || (mongoose.connection as any).getClient?.()?.db?.(dbName);
      if (db) return db;
    }
  } catch (err: any) {
    if (isMongoTopologyClosedError(err)) resetConnection();
    console.warn('[MongoDB] getMongoDb connection attempt warning:', err?.message || err);
  }
  return null;
}

export async function getSecondaryMongoDb(dbName: string = DB_NAME) {
  return getMongoDb(dbName, 'secondary');
}

export default connectToDatabase;

/**
 * Gracefully close the mongoose connection. Useful for shutdown hooks or
 * forcing a reconnection on the next request.
 */
export async function closeConnection(): Promise<void> {
  if (cached.conn) {
    console.log('[MongoDB] Closing connection pool');
    cached.promise = null;
    cached.conn = null;
    if (secondaryCached.conn) {
      await secondaryCached.conn.close().catch(() => undefined);
    }
    secondaryCached.promise = null;
    secondaryCached.conn = null;
    return Promise.resolve();
  }
  // Nothing open
  cached.promise = null;
  cached.conn = null;
  return Promise.resolve();
}

/**
 * Force reset the cached connection state. Useful after a catastrophic failure
 * or when you need to guarantee a fresh connection on the next request.
 */
export function resetConnection(): void {
  cached.activeCluster = null;
  cached.activeClusterWarned = false;
  global.__mongoFailoverState = { pinnedUntil: null };
  cached.promise = null;
  cached.conn = null;
  cached.uri = null;
  cached.lastVerifiedAt = null;
  cached.ready = Promise.resolve(false);
  cached.failureAt = null;
  cached.failureMessage = null;
  cached.failureCooldownMs = null;
  cached.unreachableAt = null;
  secondaryCached.promise = null;
  secondaryCached.conn = null;
  secondaryCached.uri = null;
  secondaryCached.failureAt = null;
  secondaryCached.failureMessage = null;
  primaryDirectCached.promise = null;
  primaryDirectCached.conn = null;
  primaryDirectCached.uri = null;
  primaryDirectCached.failureAt = null;
  primaryDirectCached.failureMessage = null;
  (global as any).__mongooseLiveClient = null;
  (global as any).__mongoosePrimaryLiveClient = null;
  (global as any).__mongooseSecondaryLiveClient = null;
  clearTenantDbCache();
  console.log('[MongoDB] Connection state reset forced');
}

/**
 * EVERY database that may hold merchant data, best candidate first.
 *
 * WHY THIS EXISTS
 * ---------------
 * The deployment configures TWO different Atlas clusters:
 *
 *   • MONGODB_URI   → `cluster0…` : the live merchant data (stores, orders,
 *                    products, wallets).
 *   • MONGODB_URI_2 → `zidsaasbd…` : a separate cluster that answers fine but
 *                    holds almost nothing (measured: 1 store, 0 orders).
 *
 * `getMongoDb()` returns the SHARED pool only. The shared pool is opened by
 * `connectToDatabase()`, which fails over MONGODB_URI → MONGODB_URI_2. When the
 * primary is momentarily rejected (a fresh Atlas user/password, a transient auth
 * blip), the shared pool settles on the EMPTY cluster — and every reader that
 * trusted `getMongoDb()`, the vendor wallet among them, found zero rows while
 * `/api/orders` (which reads the tenant handles below) happily listed the same
 * merchant's orders.
 *
 * This helper is the one place that answers "which databases can I read?":
 *   primary (direct)  →  shared pool  →  secondary.
 * Callers iterate it and use the first handle that actually ANSWERS, so an empty
 * cluster can never mask the data — and a single-cluster deployment behaves
 * exactly as before (one handle, no extra cost).
 *
 * A cluster whose credentials were RECENTLY REJECTED is skipped for a few
 * minutes (see `clusterRejectedUntil`): retrying a wrong password cannot
 * succeed, and doing it on every dashboard read made the page wait on a
 * 5-second server-selection timeout each time.
 */
const clusterRejectedUntil = new Map<string, number>();
/*
 * A REJECTED CREDENTIAL IS RETRIED SOON, NOT SAT ON.
 *
 * This used to be five minutes. That sounds harmless until the credential was
 * corrected: the wallet kept reporting `bad auth` (and ৳0) for minutes after the
 * fix, which looks exactly like the fix not working. The primary cluster holds
 * every `Paid` order, so it gets a short, single retry window — long enough to
 * stop a wrong password from costing a 5s handshake on every poll, short enough
 * that a corrected `MONGODB_URI` takes effect on the next reload.
 */
const CLUSTER_REJECT_RETRY_MS = 45 * 1000;
/** When `true`, a rejection is not remembered and EVERY read tries again. */
const ALWAYS_RETRY_REJECTED =
  /^(1|true|yes)$/i.test(String(process.env.MONGODB_RETRY_REJECTED ?? '').trim());

function isClusterRejected(key: string): boolean {
  if (ALWAYS_RETRY_REJECTED) return false;
  const until = clusterRejectedUntil.get(key);
  if (!until) return false;
  if (Date.now() < until) return true;
  clusterRejectedUntil.delete(key);
  return false;
}

/**
 * Remember WHY a cluster was rejected, not just that it was.
 *
 * The wallet diagnostic used to report `skipped: credentials were rejected
 * recently`, which hides the only actionable fact — the real driver error
 * (`bad auth`, `IP not whitelisted`, `server selection timed out`). The reason
 * is kept (redacted) and reported alongside the rejection.
 */
const clusterRejectionReason = new Map<string, string>();

function markClusterRejected(key: string, message: string): void {
  if (/bad auth|authentication failed|invalid credentials|not whitelisted|timed out|ECONNREFUSED/i.test(message)) {
    clusterRejectedUntil.set(key, Date.now() + CLUSTER_REJECT_RETRY_MS);
    clusterRejectionReason.set(key, safeDbError(message));
  }
  // Any other failure is transient — never remembered here.
}

/**
 * Non-secret reasons a candidate database could not be opened.
 *
 * `getTenantDbs()` must never throw (a missing cluster is not fatal), but a
 * SILENT skip is how "the primary connection is failing" stayed invisible while
 * every screen showed ৳0. Each failure is recorded here (message only — never a
 * URI or password) so the route can report `dbErrors` to the operator and the
 * logs.
 */
const tenantDbErrors = new Map<string, string>();

/** Redact anything that looks like credentials or a host list from an error. */
function safeDbError(err: unknown): string {
  return String((err as any)?.message || err || '')
    .replace(/mongodb(\+srv)?:\/\/[^\s]*/gi, '<uri>')
    .replace(/\/\/[^@\s]+@/g, '//<credentials>@')
    .slice(0, 300);
}

/** The open-failure reasons from the most recent `getTenantDbs()` call. */
export function getTenantDbErrors(): { db: string; error: string }[] {
  return Array.from(tenantDbErrors.entries()).map(([db, error]) => ({ db, error }));
}

/**
 * A breakdown of which configured clusters can be opened right now.
 *
 * `getMongoUri()` tells you a URI EXISTS; it does not tell you the cluster
 * accepts it. This performs the handshake and reports the outcome, so "primary
 * configured but rejected" is a visible fact instead of a silent fallback.
 */
export async function probeMongoClusters(dbName: string = DB_NAME): Promise<{
  dbNamesChecked: string[];
  dbErrors: { db: string; error: string }[];
}> {
  tenantDbErrors.clear();
  const dbs = await getTenantDbs(dbName).catch(() => [] as any[]);
  return {
    dbNamesChecked: dbs.map((db) => describeDbHandle(db)),
    dbErrors: getTenantDbErrors(),
  };
}

function describeDbHandle(db: any): string {
  try {
    const hosts = (db?.client?.options?.hosts || db?.client?.s?.options?.hosts || []) as unknown[];
    const host = hosts.length ? String(hosts[0]).replace(/\.mongodb\.net.*$/i, '') : 'unknown';
    return `${db?.databaseName || '?'}@${host}`;
  } catch {
    return String(db?.databaseName || 'unknown');
  }
}

export async function getTenantDbs(dbName: string = DB_NAME): Promise<any[]> {
  const handles: any[] = [];
  const push = (db: any) => {
    if (db && typeof db.collection === 'function' && !handles.includes(db)) handles.push(db);
  };
  tenantDbErrors.clear();

  // 1. Canonical shared pool first (single URI, cached globally).
  try {
    const shared = await getMongoDb(dbName);
    if (shared && typeof shared.collection === 'function') {
      push(shared);
    }
  } catch (err: any) {
    tenantDbErrors.set('shared(canonical)', safeDbError(err));
    console.warn('[MongoDB] getTenantDbs shared warning:', safeDbError(err));
  }

  // 2. Dedicated primary handle only if it differs from the canonical URI and isn't already pushed.
  const primaryUri = readMongoUri('primary');
  if (primaryUri && primaryUri !== getCanonicalMongoUri() && !isClusterRejected('primary')) {
    try {
      const primary = await connectToPrimaryDatabase(dbName);
      const client = typeof (primary as any).getClient === 'function' ? (primary as any).getClient() : null;
      push(client ? client.db((primary as any).name || dbName) : (primary as any).db);
    } catch (err: any) {
      markClusterRejected('primary', String(err?.message || err));
      tenantDbErrors.set('primary(MONGODB_URI)', safeDbError(err));
      console.warn('[MongoDB] getTenantDbs primary warning:', safeDbError(err));
    }
  }

  // 3. Secondary cluster ONLY when nothing live is available yet and it differs from the canonical URI.
  const secondaryUri = readMongoUri('secondary');
  if (handles.length === 0 && secondaryUri && secondaryUri !== getCanonicalMongoUri() && !isClusterRejected('secondary')) {
    try {
      const secondary = await connectToSecondaryDatabase(dbName);
      const client = typeof (secondary as any).getClient === 'function' ? (secondary as any).getClient() : null;
      push(client ? client.db((secondary as any).name || dbName) : (secondary as any).db);
    } catch (err: any) {
      markClusterRejected('secondary', String(err?.message || err));
      tenantDbErrors.set('secondary(MONGODB_URI_2)', safeDbError(err));
      console.warn('[MongoDB] getTenantDbs secondary warning:', safeDbError(err));
    }
  }

  const live: any[] = [];
  const seenClusters = new Set<string>();
  for (const db of handles) {
    const label = describeDbHandle(db);
    try {
      await raceWithDeadline(db.command({ ping: 1 }), 1500, 'ping timeout');
      if (seenClusters.has(label)) continue;
      seenClusters.add(label);
      live.push(db);
    } catch (err: any) {
      const summary = safeDbError(err) || 'client is not connected';
      if (isMongoTopologyClosedError(err)) {
        resetConnection();
      }
      tenantDbErrors.set(`unusable:${label}`, summary);
      console.warn('[MongoDB] getTenantDbs dropping unusable handle:', label, summary);
    }
  }
  /*
   * DEAD HANDLES ARE NEVER HANDED BACK.
   *
   * This used to `return live.length ? live : handles`, so when NO cluster could
   * be opened the caller received the disconnected handles and queried them
   * anyway. Each query then threw `Client must be connected before running
   * operations`, which the wallet reported as "the wallet could not be read" —
   * hiding the real cause (the primary URI is rejected, and the only other
   * cluster holds no merchant data). An empty list is the honest answer: "no
   * database answered", with the reason in `tenantDbErrors`.
   */
  return live;
}
