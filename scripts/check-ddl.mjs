import mariadb from 'mariadb';
import { labdbConfig } from './labdb.config.mjs';
const conn = await mariadb.createConnection(labdbConfig());
for (const t of ['devices_master', 'qc_transmissions', 'qc_results']) {
  const rows = await conn.query(`SHOW CREATE TABLE \`${t}\``);
  console.log(`\n===== ${t} =====\n${rows[0]['Create Table']}`);
}
const fks = await conn.query(`SELECT TABLE_NAME, CONSTRAINT_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA='labdb' AND REFERENCED_TABLE_NAME IS NOT NULL`);
console.log('\nFKs:', JSON.stringify(fks));
const users = await conn.query(`SELECT User, Host FROM mysql.user WHERE User NOT LIKE 'mysql.%'`);
console.log('\nUSERS:', JSON.stringify(users));
await conn.end();
