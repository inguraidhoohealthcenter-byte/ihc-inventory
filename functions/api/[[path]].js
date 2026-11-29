// Cloudflare Pages Functions adapter for the Inguraidhoo Health Center
// inventory API. Handles every /api/* request. All the logic lives in
// server/app.mjs (shared with the Netlify version).
//
// Database connection, in order of preference:
//   1. A Hyperdrive binding named HYPERDRIVE (recommended; set in the
//      Cloudflare dashboard, pointing at the Supabase database), or
//   2. a secret environment variable IHC_DB_URL (Postgres connection string).
import pg from 'pg';
import { handle } from '../../server/app.mjs';

function withSsl(cs) {
  try {
    const u = new URL(cs);
    const local = ['localhost', '127.0.0.1', '::1'].includes(u.hostname);
    if (!local && !u.searchParams.has('sslmode')) {
      u.searchParams.set('sslmode', 'require');
      u.searchParams.set('uselibpqcompat', 'true');
    }
    return u.toString();
  } catch {
    return cs;
  }
}

export async function onRequest({ request, env, waitUntil }) {
  const cs = env.HYPERDRIVE?.connectionString || (env.IHC_DB_URL && withSsl(env.IHC_DB_URL));
  if (!cs) {
    return new Response(JSON.stringify({ error: 'The database is not connected yet (missing HYPERDRIVE binding or IHC_DB_URL).' }), {
      status: 500,
      headers: { 'content-type': 'application/json' },
    });
  }
  // Workers cannot share connections between requests, so each request
  // opens one client (Hyperdrive keeps the real connections warm).
  const client = new pg.Client({ connectionString: cs });
  let connecting = null;
  const ready = () => (connecting ??= client.connect());
  const pool = {
    query: async (text, params) => { await ready(); return client.query(text, params); },
    connect: async () => { await ready(); return { query: (text, params) => client.query(text, params), release() {} }; },
  };
  try {
    return await handle(request, pool);
  } finally {
    if (connecting) waitUntil(client.end().catch(() => {}));
  }
}
