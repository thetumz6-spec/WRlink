// Provision a least-privilege account for the app's reporting views.
// Uses current LABDB credentials only for provisioning; grants SELECT on qc_report_ro.*.
import mariadb from 'mariadb';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { labdbConfig } from './labdb.config.mjs';

dotenv.config({ path: path.resolve('.env'), override: true });
const username = 'qc_reader';
const currentPassword = process.env.LABDB_PASSWORD;
const existingReaderPassword = process.env.LABDB_APP_PASSWORD || (process.env.LABDB_USER === username ? currentPassword : '');
const password = existingReaderPassword || crypto.randomBytes(24).toString('base64url');
const conn = await mariadb.createConnection(labdbConfig());
try {
  await conn.query(`CREATE USER IF NOT EXISTS ?@'%' IDENTIFIED BY ?`, [username, password]);
  await conn.query(`ALTER USER ?@'%' IDENTIFIED BY ?`, [username, password]);
  await conn.query(`GRANT SELECT ON qc_report_ro.* TO ?@'%'`, [username]);
  await conn.query('FLUSH PRIVILEGES');
  const envPath = path.resolve('.env');
  let text = fs.readFileSync(envPath, 'utf8');
  text = text.replace(/^LABDB_USER=.*$/m, `LABDB_USER=${username}`);
  text = text.replace(/^LABDB_PASSWORD=.*$/m, `LABDB_PASSWORD=${password}`);
  if (!/^LABDB_APP_PASSWORD=/m.test(text)) text += `\nLABDB_APP_PASSWORD=${password}\n`;
  else text = text.replace(/^LABDB_APP_PASSWORD=.*$/m, `LABDB_APP_PASSWORD=${password}`);
  fs.writeFileSync(envPath, text, 'utf8');
  const check = await conn.query(`SHOW GRANTS FOR ?@'%'`, [username]);
  console.log(JSON.stringify({ user: `${username}@%`, grants: check.map((x) => Object.values(x)[0]) }, null, 2));
} finally {
  await conn.end();
}
