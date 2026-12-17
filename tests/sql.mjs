// Eén SQL-opdracht op de testdatabase, uitvoer zoals `psql -tA` (kolommen met |, rijen per regel).
// Voor tests op systemen zonder psql. Gebruik: node sql.mjs "select 1"
import pg from 'pg';
const c = new pg.Client({ host: process.env.PGHOST || '/tmp', port: 5544, user: 'postgres', password: process.env.PGPASSWORD, database: 'postgres' });
await c.connect();
const r = await c.query({ text: process.argv[2], rowMode: 'array' });
for (const row of (Array.isArray(r) ? r.at(-1) : r).rows || []) console.log(row.map(v => v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v)).join('|'));
await c.end();
