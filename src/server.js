import { buildApp } from './app.js';
import { getConfig } from './config/env.js';
import { closePools } from './db/pool.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const config = getConfig();
const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const protocol = config.httpsEnabled ? 'https' : 'http';
const httpsOptions = config.httpsEnabled ? {
  key: fs.readFileSync(path.resolve(rootDir, config.httpsKey)),
  cert: fs.readFileSync(path.resolve(rootDir, config.httpsCert))
} : null;
const app = buildApp(httpsOptions ? { https: httpsOptions } : {});

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  app.log.info(`Received ${signal}, shutting down gracefully...`);
  try {
    await app.close();
    await closePools();
  } finally {
    process.exit(0);
  }
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

try {
  await app.listen({ host: config.host, port: config.port });
  app.log.info(`WR Link running at ${protocol}://${config.host}:${config.port}`);
} catch (error) {
  app.log.error(error);
  await closePools();
  process.exit(1);
}
