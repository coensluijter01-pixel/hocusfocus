// Lokale testserver: statische bestanden + nagebootste Supabase RPC tegen lokale Postgres.
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
import pg from 'pg';
const pool = new pg.Pool({ host: '/tmp', port: 5544, user: 'postgres', database: 'postgres' });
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
http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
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
      await client.query('set local role anon');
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
