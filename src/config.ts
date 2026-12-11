import dotenv from 'dotenv';
dotenv.config();

function requireEnv(name: string): string {
  const val = process.env[name]?.trim();
  if (!val) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return val;
}

export const config = {
  port: parseInt(process.env.PORT || '5070', 10),
  nodeEnv: process.env.NODE_ENV || 'production',
  timezone: process.env.SIA_TIMEZONE || process.env.TZ || 'Europe/Tirane',
  jwtSharedSecret: requireEnv('JWT_SHARED_SECRET'),
  coreBackendUrl: (process.env.CORE_BACKEND_URL || 'http://192.168.200.13:5000').replace(/\/+$/, ''),
  siaInternalSecret: process.env.SIA_INTERNAL_SECRET?.trim() || '',
  cloudflareAccountId: process.env.CLOUDFLARE_ACCOUNT_ID?.trim() || '',
  cloudflareApiToken: process.env.CLOUDFLARE_API_TOKEN?.trim() || '',
  cloudflareDefaultModel:
    process.env.CLOUDFLARE_AI_DEFAULT_MODEL?.trim() || '@cf/meta/llama-3.1-8b-instruct',
  defaultDailyLimit: Math.max(1, parseInt(process.env.SIA_DAILY_LIMIT || '10', 10) || 10),
  corsOrigins: (process.env.CORS_ORIGINS || 'http://192.168.200.12:3000,https://ctf.andigjeta.com')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean),
} as const;
