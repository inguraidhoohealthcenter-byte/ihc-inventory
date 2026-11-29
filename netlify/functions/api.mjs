// Netlify adapter for the Inguraidhoo Health Center inventory API.
// All the logic lives in server/app.mjs (shared with Cloudflare Pages).
import { getDatabase } from '@netlify/database';
import { handle } from '../../server/app.mjs';

export const config = { path: '/api/*' };

// IHC_DB_URL (optional) points the app at an external Postgres database,
// e.g. Supabase. Without it, the built-in Netlify Database is used.
// Remote connections always use SSL encryption (Supabase-style "require").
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

let _db;
function pool() {
  if (!_db) {
    const cs = process.env.IHC_DB_URL;
    _db = getDatabase(cs ? { connectionString: withSsl(cs) } : undefined);
  }
  return _db.pool;
}

export default (req) => handle(req, pool());
