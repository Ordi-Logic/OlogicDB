import { existsSync } from 'node:fs';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyError } from 'fastify';
import { ZodError } from 'zod';
import { closeMongoClients } from '@ologicdb/drivers';
import type { AppContext } from './context';
import { HttpError } from './errors';
import { licenseRoutes } from './routes/license';
import { aiSettingsRoutes } from './routes/ai';
import { authRoutes } from './routes/auth';
import { authSettingsRoutes } from './routes/authSettings';
import { connectionRoutes } from './routes/connections';
import { setupRoutes } from './routes/setup';
import { userRoutes } from './routes/users';
import { DuplicateError } from './store';

export async function buildApp(ctx: AppContext, options: { logger?: boolean | { level: string } } = {}) {
  const app = Fastify({ logger: options.logger ?? false, trustProxy: ctx.env.trustProxy, bodyLimit: 1024 * 1024 });
  await app.register(cookie);
  await app.register(rateLimit, { global: false });

  app.addHook('onRequest', async (req, reply) => {
    reply.headers({
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'same-origin',
      'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'",
    });
    if (req.url.startsWith('/api/')) {
      reply.header('cache-control', 'no-store');
      // Anti-CSRF : un autre site ne peut pas ajouter cet en-tête sans accord CORS, que nous ne donnons pas.
      if (!['GET', 'HEAD'].includes(req.method) && req.headers['x-ologicdb'] !== '1') throw new HttpError(403, 'csrf');
    }
  });

  app.setErrorHandler((err: FastifyError, req, reply) => {
    if (err instanceof HttpError) return reply.code(err.status).send({ error: err.code, detail: err.detail });
    if (err instanceof ZodError) {
      return reply.code(400).send({ error: 'invalid_input', detail: err.issues.map((i) => i.path.join('.')).join(', ') });
    }
    if (err instanceof DuplicateError) return reply.code(409).send({ error: 'username_taken' });
    if (err.statusCode === 429) return reply.code(429).send({ error: 'too_many_requests' });
    if (err.statusCode && err.statusCode < 500) return reply.code(err.statusCode).send({ error: 'invalid_input' });
    req.log.error(err);
    return reply.code(500).send({ error: 'internal' });
  });

  setupRoutes(app, ctx);
  authRoutes(app, ctx);
  authSettingsRoutes(app, ctx);
  aiSettingsRoutes(app, ctx);
  userRoutes(app, ctx);
  licenseRoutes(app, ctx);
  connectionRoutes(app, ctx);

  const hasWeb = existsSync(ctx.env.webDir);
  if (hasWeb) await app.register(fastifyStatic, { root: ctx.env.webDir });
  app.setNotFoundHandler((req, reply) =>
    hasWeb && req.method === 'GET' && !req.url.startsWith('/api/')
      ? reply.sendFile('index.html')
      : reply.code(404).send({ error: 'not_found' }),
  );

  app.addHook('onClose', async () => {
    await closeMongoClients();
    await ctx.store?.close();
  });
  return app;
}
