import mariadb from 'mariadb';
import { labdbConfig } from './labdb.config.mjs';
const conn = await mariadb.createConnection(labdbConfig());
const ser = (x) => JSON.stringify(x, (_k, v) => typeof v === 'bigint' ? Number(v) : v, 2);
for (const id of [1, 2, 7, 14]) {
  const t = await conn.query('SELECT * FROM qc_transmissions WHERE qc_trans_id=?', [id]);
  const r = await conn.query('SELECT qc_detail_id, test_name, measurement_type, result_text, result_value, unit, ref_range_text, status, comments FROM qc_results WHERE qc_trans_id=? ORDER BY qc_detail_id', [id]);
  console.log(`\n=== TRANS ${id} ===\n${ser(t)}\n${ser(r)}`);
}
// distinct test -> unit / group / ref pattern
const agg = await conn.query(`SELECT test_name, parameter_group, measurement_type, unit, COUNT(*) n, MIN(result_value) mn, MAX(result_value) mx, GROUP_CONCAT(DISTINCT ref_range_text ORDER BY ref_range_text SEPARATOR ' | ') refs FROM qc_results GROUP BY test_name, parameter_group, measurement_type, unit ORDER BY parameter_group, test_name`);
console.log('\n=== TEST PROFILE ===\n' + ser(agg));
await conn.end();
