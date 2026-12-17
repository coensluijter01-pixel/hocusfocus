// Lokale testserver: statische bestanden + nagebootste Supabase RPC tegen lokale Postgres.
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto';
import pg from 'pg';
// Linux (pg-up.sh): socket in /tmp. Elders (pg-up.mjs): PGHOST=localhost PGPASSWORD=postgres.
const pool = new pg.Pool({ host: process.env.PGHOST || '/tmp', port: 5544, user: 'postgres', password: process.env.PGPASSWORD, database: 'postgres' });
const root = path.resolve(process.argv[2]);
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.png': 'image/png', '.xml': 'application/xml' };
// _headers van Netlify nadoen, zodat de beveiligingsregels ook lokaal getest worden
const rules = [];
if (fs.existsSync(path.join(root, '_headers'))) {
  let cur = null;
  for (const line of fs.readFileSync(path.join(root, '_headers'), 'utf8').split('\n')) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (!/^\s/.test(line)) { cur = { path: line.trim(), headers: [] }; rules.push(cur); }
    else { const i = line.indexOf(':'); cur.headers.push([line.slice(0, i).trim(), line.slice(i + 1).trim()]); }
  }
}
function headersFor(p) {
  const out = {};
  for (const r of rules) {
    const match = r.path.endsWith('/*') ? p.startsWith(r.path.slice(0, -1)) : p === r.path;
    if (match) for (const [k, v] of r.headers) out[k] = v;
  }
  if (out['Content-Security-Policy']) out['Content-Security-Policy'] = out['Content-Security-Policy'].replace("https://ecgbocptsqldbskpsqrw.supabase.co", "http://localhost:8787");
  return out;
}
// Nagebootste Supabase Auth: inloggen "met Microsoft of Google" zonder echte aanbieder.
// authorize stuurt meteen terug met een code; token controleert de PKCE-code en geeft een
// toegangstoken "test.<uuid>". Elke aanbieder is één vaste testdocent.
const codes = new Map();                    // code -> { challenge, provider }
const users = { azure: '00000000-0000-4000-8000-00000000a2a2', google: '00000000-0000-4000-8000-00000000c0c0' };
const b64url = b => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
async function authUser(provider) {
  const id = users[provider];
  const email = `docent-${provider}@school.test`;
  await pool.query('insert into auth.users(id, email) values ($1, $2) on conflict (id) do nothing', [id, email]);
  return { id, email, user_metadata: { full_name: provider === 'azure' ? 'Test Microsoft' : 'Test Google' } };
}
const tokenFor = async (provider) => ({ access_token: `test.${users[provider]}`, refresh_token: `r.${provider}.${Date.now()}`,
  expires_in: 3600, token_type: 'bearer', user: await authUser(provider) });

async function auth(req, res, url) {
  const send = (st, body) => { res.writeHead(st, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  const route = url.pathname.slice('/auth/v1/'.length);
  if (route === 'settings') return send(200, { external: { azure: true, google: true, email: false } });
  if (route === 'authorize') {
    const code = crypto.randomUUID();
    codes.set(code, { challenge: url.searchParams.get('code_challenge'), provider: url.searchParams.get('provider') });
    const back = new URL(url.searchParams.get('redirect_to'));
    back.searchParams.set('code', code);
    res.writeHead(302, { location: back.toString() }); return res.end();
  }
  let body = ''; for await (const c of req) body += c;
  const b = JSON.parse(body || '{}');
  if (route === 'token' && url.searchParams.get('grant_type') === 'pkce') {
    const c = codes.get(b.auth_code); codes.delete(b.auth_code);
    const ok = c && b64url(crypto.createHash('sha256').update(b.code_verifier || '').digest()) === c.challenge;
    return ok ? send(200, await tokenFor(c.provider)) : send(400, { error_description: 'ongeldige code' });
  }
  if (route === 'token' && url.searchParams.get('grant_type') === 'refresh_token') {
    const provider = String(b.refresh_token || '').split('.')[1];
    return users[provider] ? send(200, await tokenFor(provider)) : send(400, { error_description: 'ongeldig' });
  }
  if (route === 'logout') { res.writeHead(204); return res.end(); }
  send(404, { message: 'onbekend' });
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname.startsWith('/auth/v1/')) return auth(req, res, url);
  if (url.pathname === '/config.js') {
    res.writeHead(200, { 'content-type': 'text/javascript' });
    return res.end(`export const SUPABASE_URL='http://${req.headers.host}'; export const SUPABASE_KEY='local';`);
  }
  const m = url.pathname.match(/^\/rest\/v1\/rpc\/(kf_\w+)$/);
  if (m) {
    let body = ''; for await (const c of req) body += c;
    const args = JSON.parse(body || '{}'); const keys = Object.keys(args);
    const sql = `select public.${m[1]}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) as r`;
    const client = await pool.connect();
    try {
      await client.query('begin');
      await client.query("select set_config('request.headers', $1, true)", [JSON.stringify({ 'x-real-ip': 'test-' + Math.random().toString(36).slice(2), ...req.headers })]);
      // ingelogde docent: net als Supabase de gebruiker in request.jwt.claims en rol authenticated
      const bearer = /^Bearer test\.([0-9a-f-]{36})$/.exec(req.headers.authorization || '');
      if (bearer) {
        await client.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: bearer[1], role: 'authenticated' })]);
        await client.query('set local role authenticated');
      } else await client.query('set local role anon');
      const r = await client.query(sql, keys.map(k => k === 'p_hosts' ? args[k] : (typeof args[k] === 'object' && args[k] !== null ? JSON.stringify(args[k]) : args[k])));
      await client.query('commit');
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(r.rows[0].r));
    } catch (e) {
      await client.query('rollback').catch(() => {});
      const st = e.code === '42501' ? 403 : e.code === 'P0002' ? 404 : /^PT\d{3}$/.test(e.code || '') ? Number(e.code.slice(2)) : 400;
      res.writeHead(st, { 'content-type': 'application/json' }); res.end(JSON.stringify({ code: e.code, message: e.message }));
    } finally { client.release(); }
    return;
  }
  let p = path.join(root, url.pathname === '/' ? 'index.html' : url.pathname);
  if (!p.startsWith(root) || !fs.existsSync(p)) { res.writeHead(404); return res.end('nf'); }
  res.writeHead(200, { 'content-type': types[path.extname(p)] || 'application/octet-stream', ...headersFor(url.pathname) }); fs.createReadStream(p).pipe(res);
}).listen(8787, () => console.log('ok 8787'));
