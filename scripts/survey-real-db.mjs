// Read-only survey of the real HI QC database (192.168.60.102)
// Usage: node scripts/survey-real-db.mjs
import mariadb from 'mariadb';
import fs from 'node:fs';
import path from 'node:path';
import { labdbConfig } from './labdb.config.mjs';

const { database: _db, ...cfg } = labdbConfig();

const out = [];
const ser = (x) => JSON.stringify(x, (_k, v) => typeof v === 'bigint' ? Number(v) : v, 2);
const log = (...a) => { const s = a.map((x) => typeof x === 'string' ? x : ser(x)).join(' '); out.push(s); console.log(s); };

function showTable(title, rows) {
  log(`\n--- ${title} (${rows.length} rows) ---`);
  if (!rows.length) { log('(empty)'); return; }
  log(rows);
}

const conn = await mariadb.createConnection({ ...cfg, allowPublicKeyRetrieval: true });

try {
  const ver = await conn.query('SELECT VERSION() AS v, @@character_set_server AS cs, @@collation_server AS col, @@lower_case_table_names AS lctn');
  log('SERVER', ver);

  const dbs = await conn.query('SHOW DATABASES');
  log('\nDATABASES:', dbs.map((d) => Object.values(d)[0]).join(', '));

  const qcTables = await conn.query(
    `SELECT TABLE_SCHEMA, TABLE_NAME, TABLE_TYPE, ENGINE, TABLE_ROWS, TABLE_COLLATION
       FROM information_schema.TABLES
      WHERE TABLE_NAME IN ('devices_master','qc_transmissions','qc_results')
      ORDER BY TABLE_SCHEMA, TABLE_NAME`);
  log('\nMATCHING TABLES:', qcTables);

  for (const t of qcTables) {
    const schema = t.TABLE_SCHEMA; const name = t.TABLE_NAME;
    const cols = await conn.query(
      `SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT, COLUMN_KEY, EXTRA
         FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION`,
      [schema, name]);
    log(`\n===== ${schema}.${name} COLUMNS (${cols.length}) =====`);
    log(cols);
    const idx = await conn.query(`SHOW INDEX FROM \`${schema}\`.\`${name}\``);
    log(`\n${schema}.${name} INDEXES:`);
    log(idx);
    const cnt = await conn.query(`SELECT COUNT(*) AS n FROM \`${schema}\`.\`${name}\``);
    log(`${schema}.${name} COUNT = ${cnt[0].n}`);
    const sample = await conn.query(`SELECT * FROM \`${schema}\`.\`${name}\` ORDER BY 1 DESC LIMIT 5`);
    log(`${schema}.${name} SAMPLE (latest 5):`);
    log(sample);
  }
} catch (e) {
  log('ERROR:', e.code || '', e.message);
} finally {
  await conn.end().catch(() => {});
}

const outPath = path.resolve('survey-real-db.json');
fs.writeFileSync(outPath, JSON.stringify(out, null, 2), 'utf8');
console.log('\nSaved raw survey to', outPath);
