// Load local env BEFORE any other import runs, so that MONGODB_URI and friends
// are populated for server-side code in local dev. Explicitly includes
// `.env.local`, which bare `dotenv/config` does NOT read (it only loads `.env`).
import dotenv from 'dotenv';
dotenv.config({ path: ['.env.local', '.env'], quiet: true });
import express from 'express';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import app from './lib/serverApp.js';

const PORT = Number(process.env.PORT) || 3000;

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      // This server is started through tsx rather than `vite`; explicitly load
      // the project config so the React and Tailwind plugins are always active.
      configFile: path.resolve(process.cwd(), 'vite.config.ts'),
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(
      // NOTE: `express.static` is registered BELOW the explicit `/robots.txt`
      // route in lib/serverApp.ts. Express routes every request through the
      // stack in order, the route answers 200 and does not call next(), so a
      // file on disk can never pre-empt it. This hook only normalises the cache
      // header if a copy is ever served straight from `dist/`.
      express.static(distPath, {
        setHeaders: (res, filePath) => {
          if (path.basename(filePath).toLowerCase() === 'robots.txt') {
            res.setHeader('Cache-Control', 'public, max-age=3600');
          }
        },
      })
    );
    // Unmatched paths fall through to the SPA, but crawler files are explicit:
    // an unmatched `/robots.txt` must never become index.html (Google reads
    // HTML there as "blocked by robots.txt"). The route above always matches.
    app.get('*', (req, res) => {
      if (/^\/robots\.txt$/i.test(req.path)) {
        // Served by the same Express app, so the sitemap lives on this request's
        // own host - never a hardcoded deployment domain.
        const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').trim();
        const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https').trim();
        const sitemapUrl = host ? `${proto}://${host}/sitemap.xml` : '/sitemap.xml';
        res.status(200).type('text/plain').send(
          `User-agent: *\nAllow: /\nSitemap: ${sitemapUrl}\n`
        );
        return;
      }
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

// Only bind a port for local dev / traditional Node hosting. On Vercel
// (serverless) the app is imported by api/index.ts and must NOT call
// app.listen(), otherwise the function hangs and every /api/* route 500s.
if (!process.env.VERCEL) {
  startServer();
}

export default app;
