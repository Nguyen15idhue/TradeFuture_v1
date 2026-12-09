import Fastify from 'fastify';
import fastifyCompress from '@fastify/compress';
import fastifyStatic from '@fastify/static';
import { createReadStream, existsSync } from 'node:fs';
import path from 'node:path';
import { assertConfig, config, maskSecret } from './config.js';
import { checkDb, closeDb } from './db.js';
import { runMigrations } from './migrate.js';
import { audit } from './audit.js';
import { logger, maskUrl } from './util/logger.js';

assertConfig();

const app = Fastify({
  logger: { level: config.logLevel },
  trustProxy: true,
  bodyLimit: 1_048_576
});

const requestStarted = new WeakMap<object, number>();

app.addHook('onRequest', async (request) => {
  requestStarted.set(request, Date.now());
});

app.addHook('onResponse', async (request, reply) => {
  const ms = Date.now() - (requestStarted.get(request) ?? Date.now());
  app.log.info(
    {
      reqId: request.id,
      method: request.method,
      url: maskUrl(request.raw.url ?? ''),
      status: reply.statusCode,
      ms
    },
    'request'
  );
});

await app.register(fastifyCompress);

app.addHook('onSend', async (_request, reply) => {
  reply.header('x-content-type-options', 'nosniff');
  reply.header('x-frame-options', 'DENY');
  reply.header('referrer-policy', 'no-referrer');
});

app.addHook('onRequest', async (request, reply) => {
  const url = request.raw.url ?? '';
  if (!config.controlToken) return;
  if (!url.startsWith('/api/') || url.startsWith('/api/health')) return;

  const header = request.headers['x-control-token'];
  const queryToken = (request.query as { token?: string } | undefined)?.token;
  const provided = Array.isArray(header) ? header[0] : header;

  if (provided !== config.controlToken && queryToken !== config.controlToken) {
    return reply.code(401).send({ error: 'unauthorized' });
  }
});

app.get('/api/health', async (_request, reply) => {
  const dbOk = await checkDb();
  if (!dbOk) reply.code(503);
  return {
    ok: dbOk,
    db: dbOk ? 'ok' : 'down',
    env: config.env,
    ts: Date.now()
  };
});

const publicDir = path.resolve(process.cwd(), 'public');
const indexFile = path.join(publicDir, 'index.html');

if (existsSync(indexFile)) {
  await app.register(fastifyStatic, {
    root: publicDir,
    wildcard: false,
    index: ['index.html']
  });

  app.setNotFoundHandler((request, reply) => {
    const url = request.raw.url ?? '';
    if (url.startsWith('/api/')) {
      return reply.code(404).send({ error: 'not_found' });
    }
    return reply.type('text/html').send(createReadStream(indexFile));
  });
} else {
  app.setNotFoundHandler((request, reply) => {
    const url = request.raw.url ?? '';
    if (url.startsWith('/api/')) {
      return reply.code(404).send({ error: 'not_found' });
    }
    return reply.code(503).send({
      error: 'ui_not_built',
      hint: 'Run: npm run build:web'
    });
  });
}

async function main(): Promise<void> {
  await runMigrations();
  await app.listen({ host: config.host, port: config.port });

  logger.info('server_started', {
    host: config.host,
    port: config.port,
    dataEnv: config.dataEnv,
    execEnv: config.execEnv,
    universeMode: config.universeMode,
    binanceKey: maskSecret(config.binance.apiKey)
  });

  await audit('server_start', {
    env: config.env,
    dataEnv: config.dataEnv,
    execEnv: config.execEnv,
    universeMode: config.universeMode
  });

  if (config.isProd && !config.controlToken) {
    app.log.warn('CONTROL_TOKEN is empty; API is unprotected');
  }
}

const shutdown = async (signal: string): Promise<void> => {
  app.log.info({ signal }, 'shutting down');
  await app.close();
  await closeDb();
  process.exit(0);
};

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

main().catch((error: unknown) => {
  app.log.error(error);
  process.exit(1);
});
