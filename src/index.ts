import dns from 'node:dns';
import express from 'express';
import cors from 'cors';
import { config } from './config';
import siaRoutes from './routes/sia.routes';
import internalRoutes from './routes/internal.routes';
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
    err: unknown,
    _req: express.Request,
    res: express.Response,
    _next: express.NextFunction
  ) => {
    console.error('[SiaService] Unhandled error:', err);
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Internal server error',
    });
  }
);

async function start(): Promise<void> {
  await ensureSiaConfig().catch((err) => {
    console.warn('[SiaService] Initial SiaConfig seed warning:', err?.message || err);
  });

  app.listen(config.port, () => {
    console.log(
      `[SiaService] Running on port ${config.port} | Cloudflare AI configured=${isCloudflareConfigured()} | CoreBackend=${config.coreBackendUrl}`
    );
  });
}

start().catch((err) => {
  console.error('[SiaService] Fatal startup error:', err);
  process.exit(1);
});
