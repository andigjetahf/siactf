import { randomUUID } from 'node:crypto';
import Redis from 'ioredis';
import { config } from '../config';

const KEY_PREFIX = 'sia:';
const QUOTA_TTL_SECONDS = 26 * 60 * 60;
const RELEASE_LOCK_LUA = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
end
return 0
`;

export interface DistributedLockHandle {
  acquired: boolean;
  mode: 'redis' | 'memory';
  release: () => Promise<void>;
}

const localLocks = new Map<string, { token: string; expiresAt: number }>();
let redisClient: Redis | null = null;
let lastErrorLogAt = 0;

function logRedisErrorThrottled(err: unknown): void {
  const now = Date.now();
  if (now - lastErrorLogAt < 30_000) return;
  lastErrorLogAt = now;
  const msg = err instanceof Error ? err.message : String(err);
  console.warn(`[Redis:sia] Unavailable (${msg}) — falling back to in-memory lock & DB quota.`);
}

setInterval(() => {
  const now = Date.now();
  for (const [k, v] of localLocks.entries()) {
    if (v.expiresAt <= now) localLocks.delete(k);
  }
}, 60_000).unref();

export function getRedisClient(): Redis | null {
  if (!config.redisUrl || config.nodeEnv === 'test') {
    return null;
  }
  if (!redisClient) {
    redisClient = new Redis(config.redisUrl, {
      connectTimeout: 2500,
      commandTimeout: 1500,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      enableReadyCheck: true,
      retryStrategy: (times: number) => Math.min(times * 500, 10_000),
    });
    redisClient.on('ready', () => {
      console.log('[Redis:sia] Connected to CT 130 Redis Broker.');
    });
    redisClient.on('error', logRedisErrorThrottled);
  }
  return redisClient;
}

function getReadyRedis(): Redis | null {
  const client = getRedisClient();
  return client && client.status === 'ready' ? client : null;
}

function acquireMemoryLock(fullKey: string, token: string, ttlMs: number): DistributedLockHandle {
  const now = Date.now();
  const existing = localLocks.get(fullKey);
  if (existing && existing.expiresAt > now) {
    return {
      acquired: false,
      mode: 'memory',
      release: async () => {},
    };
  }
  localLocks.set(fullKey, { token, expiresAt: now + ttlMs });
  return {
    acquired: true,
    mode: 'memory',
    release: async () => {
      const cur = localLocks.get(fullKey);
      if (cur && cur.token === token) {
        localLocks.delete(fullKey);
      }
    },
  };
}

export async function acquireDistributedLock(
  lockName: string,
  ttlMs: number
): Promise<DistributedLockHandle> {
  const fullKey = `${KEY_PREFIX}lock:${lockName}`;
  const token = randomUUID();
  const safeTtl = Math.max(500, Math.floor(ttlMs));
  const redis = getReadyRedis();

  if (redis) {
    try {
      const res = await redis.set(fullKey, token, 'PX', safeTtl, 'NX');
      if (res !== 'OK') {
        return {
          acquired: false,
          mode: 'redis',
          release: async () => {},
        };
      }
      return {
        acquired: true,
        mode: 'redis',
        release: async () => {
          const cur = getReadyRedis();
          if (cur) {
            await cur.eval(RELEASE_LOCK_LUA, 1, fullKey, token).catch(() => null);
          }
          const mem = localLocks.get(fullKey);
          if (mem && mem.token === token) localLocks.delete(fullKey);
        },
      };
    } catch (err) {
      logRedisErrorThrottled(err);
    }
  }

  return acquireMemoryLock(fullKey, token, safeTtl);
}

export async function getCachedDailyQuota(dateStr: string, userId: string): Promise<number | null> {
  const redis = getReadyRedis();
  if (!redis) return null;
  try {
    const raw = await redis.get(`${KEY_PREFIX}quota:${dateStr}:${userId}`);
    if (raw === null) return null;
    const parsed = Number(raw);
    return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
  } catch (err) {
    logRedisErrorThrottled(err);
    return null;
  }
}

export async function setCachedDailyQuota(
  dateStr: string,
  userId: string,
  count: number
): Promise<void> {
  const redis = getReadyRedis();
  if (!redis) return;
  try {
    const safeCount = Math.max(0, Math.floor(count));
    await redis.set(`${KEY_PREFIX}quota:${dateStr}:${userId}`, String(safeCount), 'EX', QUOTA_TTL_SECONDS);
  } catch (err) {
    logRedisErrorThrottled(err);
  }
}

export async function invalidateCachedDailyQuota(dateStr: string, userId?: string): Promise<void> {
  const redis = getReadyRedis();
  if (!redis) return;
  try {
    if (userId) {
      await redis.del(`${KEY_PREFIX}quota:${dateStr}:${userId}`);
      return;
    }
    let cursor = '0';
    do {
      const [nextCursor, keys] = await redis.scan(
        cursor,
        'MATCH',
        `${KEY_PREFIX}quota:*`,
        'COUNT',
        200
      );
      cursor = nextCursor;
      if (keys.length > 0) {
        await redis.del(...keys);
      }
    } while (cursor !== '0');
  } catch (err) {
    logRedisErrorThrottled(err);
  }
}

export async function disconnectRedis(): Promise<void> {
  if (!redisClient) return;
  const client = redisClient;
  redisClient = null;
  try {
    await client.quit();
  } catch {
    client.disconnect();
  }
}
