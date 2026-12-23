import dns from 'node:dns';
import express from 'express';
import cors from 'cors';
import { config } from './config';
import siaRoutes from './routes/sia.routes';
import internalRoutes from './routes/internal.routes';
import { prisma } from './lib/prisma';
import { disconnectRedis, getRedisClient } from './lib/redis';
import { ensureSiaConfig, isCloudflareConfigured } from './services/cloudflare-ai.service';

// Prefer IPv4 DNS results so Cloudflare / internal container HTTP stays fast
dns.setDefaultResultOrder('ipv4first');

const app = express();
app.set('trust proxy', 1);

app.use(
  cors({
    origin: config.corsOrigins,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Internal-Secret'],
  })
);

// Up to 16mb JSON so base64 PDF/text uploads up to 8MB work smoothly
app.use(express.json({ limit: '16mb' }));
app.use(express.urlencoded({ extended: true }));

app.get('/health', (_req, res) => {
  res.status(200).json({
    status: 'ok',
    service: 'ctf-sia-service',
    cloudflareConfigured: isCloudflareConfigured(),
    timezone: config.timezone,
    timestamp: new Date().toISOString(),
  });
});

app.use(
  '/api/sia',
  (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    next();
  },
  siaRoutes
);
app.use('/api/internal/sia', internalRoutes);

app.use((_req, res) => {
  res.status(404).json({ error: 'Not found' });
});

app.use(
  (
    err: any,
    _req: express.Request,
    res: express.Response,
    _next: express.NextFunction
  ) => {
    console.error('[SiaService] Unhandled error:', err);
    const rawStatus = Number(err?.status ?? err?.statusCode);
    const status = Number.isInteger(rawStatus) && rawStatus >= 400 && rawStatus < 600 ? rawStatus : 500;
    res.status(status).json({
      error: err instanceof Error ? err.message : 'Internal server error',
    });
  }
);

async function start(): Promise<void> {
  getRedisClient();
  await ensureSiaConfig().catch((err) => {
    console.warn('[SiaService] Initial SiaConfig seed warning:', err?.message || err);
  });

  const server = app.listen(config.port, () => {
    console.log(
      `[SiaService] Running on port ${config.port} | Cloudflare AI configured=${isCloudflareConfigured()} | CoreBackend=${config.coreBackendUrl}`
    );
  });

  const shutdown = async (signal: string) => {
    console.log(`[SiaService] Received ${signal}. Shutting down...`);
    server.close(async () => {
      await disconnectRedis().catch(() => null);
      await prisma.$disconnect().catch(() => null);
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

start().catch((err) => {
  console.error('[SiaService] Fatal startup error:', err);
  process.exit(1);
});
