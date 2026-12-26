import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, '..', '..', '.env') });

function positiveInt(value, fallback) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

export function getConfig() {
  return {
    nodeEnv: process.env.NODE_ENV || 'development',
    host: process.env.HOST || '127.0.0.1',
    port: positiveInt(process.env.PORT, 3003),
    httpsEnabled: process.env.HTTPS_ENABLED === 'true',
    httpsKey: process.env.HTTPS_KEY || 'certs/server.key',
    httpsCert: process.env.HTTPS_CERT || 'certs/server.crt',
    sessionTtlHours: positiveInt(process.env.SESSION_TTL_HOURS, 12),
    qcDataSource: process.env.QC_DATA_SOURCE || 'local',
    labdb: {
      host: process.env.LABDB_HOST || '192.168.60.102',
      port: positiveInt(process.env.LABDB_PORT, 3306),
      database: process.env.LABDB_NAME || 'labdb',
      user: process.env.LABDB_USER || '',
      password: process.env.LABDB_PASSWORD || ''
    },
    db: {
      host: process.env.DB_HOST || '127.0.0.1',
      port: positiveInt(process.env.DB_PORT, 3306),
      database: process.env.DB_NAME || 'bloodgas_qc',
      user: process.env.DB_USER || 'root',
      password: process.env.DB_PASSWORD || ''
    },
    hiDb: {
      host: process.env.HI_DB_HOST || process.env.DB_HOST || '127.0.0.1',
      port: positiveInt(process.env.HI_DB_PORT || process.env.DB_PORT, 3306),
      database: process.env.HI_DB_NAME || 'hi',
      table: process.env.HI_SETUP_TABLE || 'setup',
      nameColumn: process.env.HI_SETUP_NAME_COL || '',
      user: process.env.HI_DB_USER || process.env.DB_USER || 'root',
      password: process.env.HI_DB_PASSWORD || process.env.DB_PASSWORD || ''
    }
  };
}
