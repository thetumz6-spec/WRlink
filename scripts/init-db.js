import fs from 'node:fs/promises';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import mariadb from 'mariadb';
import { fileURLToPath } from 'node:url';
import { getConfig } from '../src/config/env.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const config = getConfig();
const sql = await fs.readFile(path.join(__dirname, '..', 'database', 'schema.sql'), 'utf8');
const connection = await mariadb.createConnection({ host: config.db.host, port: config.db.port, user: config.db.user, password: config.db.password, multipleStatements: true });
try {
  await connection.query(sql);
  // seed users ด้วยรหัสผ่านแบบ hash (INSERT IGNORE = ไม่รีเซ็ตรหัสผ่านเดิมเมื่อรันซ้ำ)
  const users = [
    ['admin', 'admin123', 'QC Administrator', 'admin'],
    ['qc', 'qc123', 'QC Manager', 'qc_manager'],
    ['viewer', 'view123', 'Lab Viewer', 'viewer']
  ];
  for (const [username, password, displayName, role] of users) {
    const hash = await bcrypt.hash(password, 10);
    await connection.query(
      `INSERT IGNORE INTO bloodgas_qc.users (username, password_hash, display_name, role) VALUES (?, ?, ?, ?)`,
      [username, hash, displayName, role]
    );
  }
  console.log(`Database initialized: ${config.db.database} (seed users: admin/qc/viewer)`);
} finally {
  await connection.end();
}
