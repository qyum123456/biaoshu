import type { FastifyInstance, FastifyPluginOptions, FastifyRequest, FastifyReply } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import {
  signInitialPasswordChangeToken,
  signToken,
  TokenPurposeError,
  verifyInitialPasswordChangeToken,
} from '../auth/middleware';
import type { JwtPayload } from '../auth/middleware';
import { validateInitialPassword } from '../auth/initialPassword';
import { parseModules } from '../auth/permissions';

// 公开路由（无需登录）：POST /api/login（账号登录）、POST /api/register（自助注册，待审批）。
const PHONE_RE = /^1[3-9]\d{9}$/;
// 账号可以是手机号，也可以是自定义账号；只有长得像手机号时才回填 phone 列。
const looksLikePhone = (value: string) => PHONE_RE.test(value);

interface AuthUserSource {
  id: number;
  username: string;
  displayName: string | null;
  role: string;
  status: string;
  phone: string | null;
  department: string | null;
  modules: string;
}

function toAuthUser(user: AuthUserSource) {
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    role: user.role,
    status: user.status,
    phone: user.phone,
    department: user.department,
    modules: parseModules(user.modules),
  };
}

export async function authRoutes(app: FastifyInstance, _opts: FastifyPluginOptions): Promise<void> {
  const prisma = (app as unknown as { prisma: PrismaClient }).prisma;

  // POST /login { username(账号), password } → { token, user }。
  // username 列为注册时填写的账号（可能是手机号，也可能是自定义账号）；seed 的 admin 同理。
  app.post('/login', async (req: FastifyRequest, reply: FastifyReply) => {
    const { username, password } = ((req.body ?? {}) as { username?: string; password?: string });
    if (!username || !password) {
      return reply.code(400).send({ error: '账号和密码必填' });
    }
    const user = await prisma.user.findUnique({ where: { username } });
    if (!user) {
      return reply.code(401).send({ error: '账号或密码错误' });
    }
    const ok = await bcrypt.compare(password, user.password);
    if (!ok) {
      return reply.code(401).send({ error: '账号或密码错误' });
    }
    // status 门禁：pending→审批中，disabled→已停用。非 active 一律拦截在前端登录之外。
    if (user.status === 'pending') {
      return reply.code(403).send({ error: '账号待管理员审批' });
    }
    if (user.status === 'disabled') {
      return reply.code(403).send({ error: '账号已停用，请联系管理员' });
    }
    if (user.mustChangePassword) {
      if (user.role !== 'admin') {
        return reply.code(403).send({ error: '账号状态异常，请联系管理员' });
      }
      return {
        password_change_required: true,
        password_change_token: signInitialPasswordChangeToken({
          id: user.id,
          username: user.username,
          role: user.role,
        }),
        expires_in: 600,
      };
    }
    const token = signToken({ id: user.id, username: user.username, role: user.role });
    return {
      token,
      user: toAuthUser(user),
    };
  });

  app.post('/change-initial-password', async (req: FastifyRequest, reply: FastifyReply) => {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ') || !header.slice(7)) {
      return reply.code(401).send({ error: '改密凭证无效或已过期，请重新登录' });
    }

    let payload: JwtPayload;
    try {
      payload = verifyInitialPasswordChangeToken(header.slice(7));
    } catch (error) {
      if (error instanceof TokenPurposeError && error.code === 'access-token-not-allowed') {
        return reply.code(403).send({ error: '该凭证不能用于初始密码修改' });
      }
      return reply.code(401).send({ error: '改密凭证无效或已过期，请重新登录' });
    }

    const user = await prisma.user.findUnique({ where: { id: payload.id } });
    if (!user || user.status !== 'active') {
      return reply.code(401).send({ error: '账号不可用或已停用' });
    }
    if (user.role !== 'admin') {
      return reply.code(403).send({ error: '只有管理员可修改初始密码' });
    }
    if (!user.mustChangePassword) {
      return reply.code(409).send({ error: '初始密码已经修改，请使用新密码登录' });
    }

    const { newPassword, confirmPassword } = ((req.body ?? {}) as {
      newPassword?: unknown;
      confirmPassword?: unknown;
    });
    if (typeof newPassword !== 'string' || typeof confirmPassword !== 'string') {
      return reply.code(400).send({ error: '新密码和确认密码必填' });
    }
    if (newPassword !== confirmPassword) {
      return reply.code(400).send({ error: '两次输入的密码不一致' });
    }
    const [passwordError] = validateInitialPassword(newPassword);
    if (passwordError) {
      return reply.code(400).send({ error: passwordError });
    }
    if (await bcrypt.compare(newPassword, user.password)) {
      return reply.code(400).send({ error: '新密码不能与当前密码相同' });
    }

    const hashed = await bcrypt.hash(newPassword, 10);
    const updated = await prisma.user.updateMany({
      where: { id: user.id, mustChangePassword: true },
      data: { password: hashed, mustChangePassword: false },
    });
    if (updated.count === 0) {
      return reply.code(409).send({ error: '初始密码已经修改，请使用新密码登录' });
    }

    const changedUser = await prisma.user.findUnique({ where: { id: user.id } });
    if (!changedUser || changedUser.status !== 'active') {
      return reply.code(401).send({ error: '账号不可用或已停用' });
    }
    if (changedUser.role !== 'admin') {
      return reply.code(403).send({ error: '只有管理员可修改初始密码' });
    }
    return {
      token: signToken({ id: changedUser.id, username: changedUser.username, role: changedUser.role }),
      user: toAuthUser(changedUser),
    };
  });

  // POST /register { username, password, displayName, department } → 建 status=pending / role=user 账号。
  // 兼容旧字段 phone：两者取其一即可。账号不限制格式（手机号或自定义），只校验唯一性。
  app.post('/register', async (req: FastifyRequest, reply: FastifyReply) => {
    const { username, phone, password, displayName, department } = ((req.body ?? {}) as {
      username?: string;
      phone?: string;
      password?: string;
      displayName?: string;
      department?: string;
    });
    const account = (username ?? phone ?? '').trim();
    if (!account) {
      return reply.code(400).send({ error: '请输入账号' });
    }
    if (!displayName || !displayName.trim()) {
      return reply.code(400).send({ error: '请输入姓名' });
    }
    if (!password) {
      return reply.code(400).send({ error: '请输入密码' });
    }
    const exists = await prisma.user.findUnique({ where: { username: account } });
    if (exists) {
      return reply.code(409).send({ error: '该账号已被注册，请换一个' });
    }
    const hashed = await bcrypt.hash(password, 10);
    await prisma.user.create({
      data: {
        username: account,
        phone: looksLikePhone(account) ? account : null,
        password: hashed,
        displayName: displayName.trim(),
        department: department?.trim() || null,
        role: 'user',
        status: 'pending',
      },
    });
    return { success: true, message: '注册成功，请等待管理员审批后登录' };
  });
}

// 受保护路由（需登录）：GET /api/me → 返回当前用户最新信息（权限即时生效的拉取端点）。
// 挂在 protectedApp 块（verifyToken 已注入 req.user），不进公开 authRoutes。
// 返回形状与 /login 的 user 完全一致；status 非 active → 401（前端据此 logout）。
export async function meRoutes(app: FastifyInstance, _opts: FastifyPluginOptions): Promise<void> {
  const prisma = (app as unknown as { prisma: PrismaClient }).prisma;

  app.get('/me', async (req: FastifyRequest, reply: FastifyReply) => {
    const payload = (req as FastifyRequest & { user: JwtPayload }).user;
    const user = await prisma.user.findUnique({ where: { id: payload.id } });
    if (!user || user.status === 'disabled') {
      return reply.code(401).send({ error: '账号不可用或已停用' });
    }
    return {
      user: toAuthUser(user),
    };
  });
}
