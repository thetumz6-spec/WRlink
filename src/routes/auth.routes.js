import { verifyLogin, createSession, destroySession } from '../services/auth.service.js';

export async function authRoutes(fastify) {
  fastify.post('/api/auth/login', async (request, reply) => {
    const { username, password } = request.body || {};
    if (typeof username !== 'string' || !username.trim() || typeof password !== 'string' || !password) {
      return reply.code(400).send({ status: 'error', message: 'กรุณาระบุชื่อผู้ใช้และรหัสผ่าน' });
    }
    const user = await verifyLogin(username, password);
    if (!user) return reply.code(401).send({ status: 'error', message: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' });
    const session = await createSession(user.id);
    return { status: 'success', data: { token: session.token, user: { name: user.display_name, username: user.username, role: user.role } } };
  });

  fastify.post('/api/auth/logout', async (request) => {
    const header = request.headers.authorization || '';
    const match = typeof header === 'string' ? header.match(/^Bearer\s+(.+)$/i) : null;
    if (match?.[1]) await destroySession(match[1].trim());
    return { status: 'success' };
  });

  fastify.get('/api/auth/me', async (request) => ({ status: 'success', data: request.user }));
}
