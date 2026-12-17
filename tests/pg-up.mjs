// Lokale Postgres voor de tests, op elk besturingssysteem (ook Windows), zonder installatie.
// Gebruik: node pg-up.mjs [--fresh]   (blijft draaien; stoppen met Ctrl+C)
// Daarna in een tweede venster: PGHOST=localhost PGPASSWORD=postgres node server.mjs ../site
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = path.join(os.tmpdir(), 'hocusfocus-pg');
if (process.argv.includes('--fresh')) fs.rmSync(dir, { recursive: true, force: true });
const fresh = !fs.existsSync(path.join(dir, 'PG_VERSION'));

const db = new EmbeddedPostgres({ databaseDir: dir, user: 'postgres', password: 'postgres', port: 5544, persistent: true, onLog: () => {},
  initdbFlags: ['--encoding=UTF8', '--locale=C', '--lc-ctype=C'] });   // net als Supabase: UTF-8
if (fresh) await db.initialise();
await db.start();

if (fresh) {
  const c = new pg.Client({ host: 'localhost', port: 5544, user: 'postgres', password: 'postgres', database: 'postgres' });
  await c.connect();
  // wat Supabase zelf al heeft: rollen, schema extensions en een minimaal auth-schema
  await c.query(`
    create schema extensions;
    create role anon nologin; create role authenticated nologin;
    grant usage on schema public to anon, authenticated;
    create schema auth;
    create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
                             nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'), '')::uuid $$;
    grant usage on schema auth to anon, authenticated;
    grant execute on function auth.uid() to anon, authenticated;`);
  for (const f of fs.readdirSync(path.join(here, '../supabase/migrations')).sort()) {
    await c.query(fs.readFileSync(path.join(here, '../supabase/migrations', f), 'utf8'));
    // tweede keer: elke migratie na de eerste moet veilig opnieuw kunnen draaien
    if (!f.includes('00001_')) await c.query(fs.readFileSync(path.join(here, '../supabase/migrations', f), 'utf8'));
    console.log('migratie', f);
  }
  await c.end();
}
console.log('ok postgres 5544');
const stop = async () => { await db.stop(); process.exit(0); };
process.on('SIGINT', stop); process.on('SIGTERM', stop);
setInterval(() => {}, 1 << 30);
