import dotenv from 'dotenv';
dotenv.config();

function requireEnv(name: string): string {
  const val = process.env[name]?.trim();
  if (!val) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return val;
}

const DEPRECATED_CLOUDFLARE_MODEL_MAP: Record<string, string> = {
  '@cf/meta/llama-3.1-8b-instruct': '@cf/meta/llama-3.1-8b-instruct-fast',
  '@cf/meta/llama-3.1-8b-instruct-fp8': '@cf/meta/llama-3.1-8b-instruct-fast',
  '@cf/meta/llama-3.1-8b-instruct-awq': '@cf/meta/llama-3.1-8b-instruct-fast',
  '@cf/meta/llama-3.2-3b-instruct': '@cf/meta/llama-3.1-8b-instruct-fast',
  '@cf/meta/llama-3.2-1b-instruct': '@cf/meta/llama-3.1-8b-instruct-fast',
};

export const DEFAULT_ACTIVE_CLOUDFLARE_MODEL = '@cf/meta/llama-3.1-8b-instruct-fast';

export const ALLOWED_CLOUDFLARE_MODEL_IDS = new Set<string>([
  '@cf/meta/llama-3.1-8b-instruct-fast',
  '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
  '@cf/meta/llama-4-scout-17b-16e-instruct',
  '@cf/qwen/qwen2.5-coder-32b-instruct',
  '@cf/mistralai/mistral-small-3.1-24b-instruct',
]);

export function normalizeCloudflareModel(rawModel?: string | null): string {
  const cleaned = (rawModel || '').trim();
  if (!cleaned) return DEFAULT_ACTIVE_CLOUDFLARE_MODEL;
  const mapped = DEPRECATED_CLOUDFLARE_MODEL_MAP[cleaned.toLowerCase()] || cleaned;
  return ALLOWED_CLOUDFLARE_MODEL_IDS.has(mapped) ? mapped : DEFAULT_ACTIVE_CLOUDFLARE_MODEL;
}

export function isAllowedCloudflareModel(rawModel?: string | null): boolean {
  const cleaned = (rawModel || '').trim();
  if (!cleaned) return false;
  const mapped = DEPRECATED_CLOUDFLARE_MODEL_MAP[cleaned.toLowerCase()] || cleaned;
  return ALLOWED_CLOUDFLARE_MODEL_IDS.has(mapped);
}

export const config = {
  port: parseInt(process.env.PORT || '5070', 10),
  nodeEnv: process.env.NODE_ENV || 'production',
  timezone: process.env.SIA_TIMEZONE || process.env.TZ || 'Europe/Tirane',
  redisUrl: process.env.REDIS_URL?.trim() || '',
  jwtSharedSecret: requireEnv('JWT_SHARED_SECRET'),
  coreBackendUrl: (process.env.CORE_BACKEND_URL || 'http://192.168.200.13:5000').replace(/\/+$/, ''),
  siaInternalSecret: process.env.SIA_INTERNAL_SECRET?.trim() || '',
  // Ndërlidhje opsionale read-only me CT 106 (Lessons) për pasurim të përgjigjeve teorike
  lessonsServiceUrl: (process.env.LESSONS_SERVICE_URL || 'http://192.168.200.22:5080').replace(/\/+$/, ''),
  lessonsInternalSecret: process.env.LESSONS_INTERNAL_SECRET?.trim() || '',
  cloudflareAccountId: process.env.CLOUDFLARE_ACCOUNT_ID?.trim() || '',
  cloudflareApiToken: process.env.CLOUDFLARE_API_TOKEN?.trim() || '',
  cloudflareDefaultModel: normalizeCloudflareModel(
    process.env.CLOUDFLARE_AI_DEFAULT_MODEL || DEFAULT_ACTIVE_CLOUDFLARE_MODEL
  ),
  defaultDailyLimit: Math.max(1, parseInt(process.env.SIA_DAILY_LIMIT || '10', 10) || 10),
  corsOrigins: (process.env.CORS_ORIGINS || 'http://192.168.200.12:3000,https://ctf.andigjeta.com')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean),
} as const;
