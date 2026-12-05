import { createServerApp, ensureServerInitialized } from './_server/app.mjs';

let cachedApp = null;

async function getServerlessApp() {
  await ensureServerInitialized();
  if (!cachedApp) {
    cachedApp = createServerApp();
  }
  return cachedApp;
}

export default async function handler(req, res) {
  try {
    // @vercel/node may pre-parse req.body and drain the stream before Express runs;
    // mark _body = true so express.json()/urlencoded() don't hang waiting on an ended stream.
    if (req && req.body !== undefined && req.readableEnded) {
      req._body = true;
    }
    const app = await getServerlessApp();
    return app(req, res);
  } catch (err) {
    console.error('[Serverless] Request initialization failure:', err?.message || err);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
    }
    res.end(
      JSON.stringify({
        error: 'Service temporarily unavailable. Please try again shortly.',
        code: 'SERVER_INIT_ERROR',
      })
    );
  }
}
