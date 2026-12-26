// Read-only inspection of HI tables feeding QC tables (labdb)
import mariadb from 'mariadb';
import fs from 'node:fs';
import { labdbConfig } from './labdb.config.mjs';

const conn = await mariadb.createConnection(labdbConfig());
const out = [];
const ser = (x) => JSON.stringify(x, (_k, v) => typeof v === 'bigint' ? Number(v) : v, 2);
const log = (...a) => { const s = a.map((x) => typeof x === 'string' ? x : ser(x)).join(' '); out.push(s); console.log(s); };
async function q(title, sql, params = []) {
  try { const rows = await conn.query(sql, params); log(`\n### ${title}\n${ser(rows)}`); return rows; }
  catch (e) { log(`\n### ${title}\nERROR ${e.code}: ${e.message}`); return []; }
}
try {
  for (const t of ['labresult', 'lab', 'lab_lis_mapping', 'incoth', 'lbbk']) {
    await q(`${t} columns`, `SELECT COLUMN_NAME, COLUMN_TYPE, COLUMN_KEY FROM information_schema.COLUMNS WHERE TABLE_SCHEMA='labdb' AND TABLE_NAME=? ORDER BY ORDINAL_POSITION`, [t]);
    await q(`${t} count`, `SELECT COUNT(*) AS n FROM \`${t}\``);
    await q(`${t} sample`, `SELECT * FROM \`${t}\` LIMIT 3`);
  }
  await q('labresult latest', `SELECT * FROM labresult ORDER BY 1 DESC LIMIT 10`);
  await q('lab latest', `SELECT * FROM lab ORDER BY 1 DESC LIMIT 5`);
  await q('TRIGGERS in labdb', `SELECT TRIGGER_NAME, EVENT_OBJECT_TABLE, ACTION_TIMING, ACTION_STATEMENT FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA='labdb'`);
  await q('ROUTINES in labdb', `SELECT ROUTINE_NAME, ROUTINE_TYPE FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA='labdb'`);
  await q('EVENTS', `SELECT EVENT_NAME, STATUS, INTERVAL_VALUE, INTERVAL_FIELD FROM information_schema.EVENTS WHERE EVENT_SCHEMA='labdb'`);
  await q('test_db tables', `SELECT TABLE_NAME, TABLE_ROWS FROM information_schema.TABLES WHERE TABLE_SCHEMA='test_db'`);
  await q('Character set of qc tables', `SELECT TABLE_NAME, TABLE_COLLATION FROM information_schema.TABLES WHERE TABLE_SCHEMA='labdb' AND TABLE_NAME LIKE 'qc%'`);
} catch (e) { log('FATAL', e.message); } finally { await conn.end().catch(() => {}); }
fs.writeFileSync('inspect-hi-tables.json', JSON.stringify(out, null, 2), 'utf8');
console.log('\nSaved inspect-hi-tables.json');
