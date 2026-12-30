import Fastify from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import fastifyStatic from '@fastify/static';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { authRoutes } from './routes/auth.routes.js';
import { qcRoutes } from './routes/qc.routes.js';
import { settingsRoutes } from './routes/settings.routes.js';
import { labReceiveRoutes } from './routes/lab-receive.routes.js';
import { verifySession, ensureDefaultAdminUser } from './services/auth.service.js';
import { getHospitalInfo } from './services/hospital.service.js';
import { getConfig } from './config/env.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(__dirname, '..', 'public');

export function buildApp(options = {}) {
  const config = getConfig();
  const app = Fastify({ logger: options.logger ?? true, ...(options.https ? { https: options.https } : {}) });
  // POST ที่ไม่มี body (เช่น /sources/:id/test, /sync) แต่ใส่ Content-Type json มา → ถือว่าเป็น {}
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_request, body, done) => {
    if (body === undefined || String(body).trim() === '') return done(null, {});
    try { done(null, JSON.parse(body)); } catch (error) { error.statusCode = 400; done(error, undefined); }
  });
  // mariadb driver คืน BIGINT เป็น BigInt — แปลงเป็น Number ก่อนส่ง JSON ทุก response
  app.setReplySerializer((payload) => JSON.stringify(payload, (_key, value) => (typeof value === 'bigint' ? Number(value) : value)));
  app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", 'https://unpkg.com'],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://unpkg.com', 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
        imgSrc: ["'self'", 'data:', 'blob:', 'http:', 'https:'],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        frameAncestors: ["'self'"],
        upgradeInsecureRequests: null
      }
    },
    crossOriginOpenerPolicy: false,
    originAgentCluster: false
  });
  app.register(cors, { origin: true });
  app.register(fastifyStatic, { root: publicDir, prefix: '/' });
  app.get('/api/health', async () => ({
    status: 'success',
    data: {
      appName: 'WR Link',
      service: 'wr-link-qc-report',
      mode: 'database',
      dataSource: config.qcDataSource,
      uptime: process.uptime()
    }
  }));

  app.get('/api/app-info', async () => ({
    status: 'success',
    data: await getHospitalInfo()
  }));

  // ตรวจ session สำหรับทุก /api/* ยกเว้น health, app-info และ login (ประกาศก่อน register routes)
  app.addHook('preHandler', async (request, reply) => {
    const url = request.url.split('?')[0];
    if (!url.startsWith('/api/') || url === '/api/health' || url === '/api/app-info' || url === '/api/auth/login') return;
    const user = await verifySession(request.headers.authorization);
    if (!user) return reply.code(401).send({ status: 'error', message: 'กรุณาเข้าสู่ระบบใหม่ (session หมดอายุ)' });
    request.user = user;
  });

  app.register(authRoutes);
  app.register(qcRoutes);
  app.register(settingsRoutes);
  app.register(labReceiveRoutes);

  ensureDefaultAdminUser().catch(() => {});

  app.setErrorHandler((error, request, reply) => {
    request.log.error(error);
    const statusCode = Number(error?.statusCode);
    if (statusCode >= 400 && statusCode < 500) {
      const message = statusCode === 400 && error instanceof SyntaxError
        ? 'รูปแบบข้อมูล JSON ไม่ถูกต้อง'
        : (error.message || 'คำขอไม่ถูกต้อง');
      return reply.code(statusCode).send({ status: 'error', message });
    }
    return reply.code(500).send({ status: 'error', message: 'เกิดข้อผิดพลาดภายในระบบ กรุณาลองใหม่อีกครั้ง' });
  });

  app.setNotFoundHandler((request, reply) => {
    if (request.url.startsWith('/api/')) return reply.code(404).send({ status: 'error', message: 'ไม่พบ API นี้' });
    return reply.sendFile('login.html');
  });
  return app;
}
