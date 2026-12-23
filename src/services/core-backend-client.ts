import { config } from '../config';

export interface CoreUserSnapshot {
  id: string;
  username: string;
  email: string;
  displayName: string;
  role: 'ADMIN' | 'USER';
  level: string;
  team?: 'RED' | 'PURPLE' | 'BLUE' | null;
  isTester?: boolean;
}

export interface SanitizedChallengeInfo {
  slug: string;
  name: string;
  category: string;
  difficulty: string;
  points: number;
  description: string;
  connectionType: string;
  verificationType: string;
  links?: Array<{ label: string; url: string }>;
  manualInstructions?: string | null;
  isSolved: boolean;
}

export interface SanitizedActiveInstanceInfo {
  status: string;
  challengeSlug: string;
  challengeName: string;
  category: string;
  difficulty: string;
  description: string;
  connectionType: string;
  verificationType: string;
  links?: Array<{ label: string; url: string }>;
  manualInstructions?: string | null;
}

export interface StudentPlatformContext {
  user: {
    id: string;
    username: string;
    displayName: string;
    level: string;
    team: 'RED' | 'PURPLE' | 'BLUE' | null;
  };
  activeInstance: SanitizedActiveInstanceInfo | null;
  accessibleChallenges: SanitizedChallengeInfo[];
}

async function fetchCoreInternal<T>(
  path: string,
  init: RequestInit = {},
  timeoutMs = 8000
): Promise<T> {
  const headers = new Headers(init.headers || {});
  if (config.siaInternalSecret) {
    headers.set('x-internal-secret', config.siaInternalSecret);
  }
  if (!headers.has('Content-Type') && init.body) {
    headers.set('Content-Type', 'application/json');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${config.coreBackendUrl}${path}`, {
      ...init,
      headers,
      signal: controller.signal,
    });
    const text = await res.text().catch(() => '');
    let parsed: any = {};
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = { error: text.slice(0, 200) };
      }
    }
    if (!res.ok) {
      throw new Error(parsed?.error || `Core-Backend HTTP ${res.status}`);
    }
    return parsed as T;
  } finally {
    clearTimeout(timer);
  }
}

const USERS_CACHE_TTL_MS = 10_000;
const STATUS_CACHE_TTL_MS = 3_000;
let cachedUsersSnapshot: { data: CoreUserSnapshot[]; expiresAt: number } | null = null;
let inFlightUsersSnapshot: Promise<CoreUserSnapshot[]> | null = null;
let cachedSystemStatus: {
  data: { maintenanceEnabled: boolean; maintenanceMessage: string | null };
  expiresAt: number;
} | null = null;
let lastKnownSystemStatus: {
  maintenanceEnabled: boolean;
  maintenanceMessage: string | null;
} | null = null;

export const coreBackendClient = {
  async getUsersSnapshot(timeoutMs = 4000, forceFresh = false): Promise<CoreUserSnapshot[]> {
    if (!config.siaInternalSecret) {
      throw new Error('SIA_INTERNAL_SECRET is not configured');
    }
    const now = Date.now();
    if (!forceFresh && cachedUsersSnapshot && now < cachedUsersSnapshot.expiresAt) {
      return cachedUsersSnapshot.data;
    }
    if (!forceFresh && inFlightUsersSnapshot) {
      return inFlightUsersSnapshot;
    }
    const req = fetchCoreInternal<{ users: CoreUserSnapshot[] }>(
      '/api/internal/sia/users',
      {},
      timeoutMs
    ).then((res) => {
      const list = Array.isArray(res.users) ? res.users : [];
      cachedUsersSnapshot = { data: list, expiresAt: Date.now() + USERS_CACHE_TTL_MS };
      return list;
    });
    if (!forceFresh) {
      inFlightUsersSnapshot = req.finally(() => {
        inFlightUsersSnapshot = null;
      });
      return inFlightUsersSnapshot;
    }
    return req;
  },

  async getStudentContext(userId: string, timeoutMs = 4500): Promise<StudentPlatformContext | null> {
    if (!config.siaInternalSecret) return null;
    try {
      return await fetchCoreInternal<StudentPlatformContext>(
        `/api/internal/sia/context/${encodeURIComponent(userId)}`,
        {},
        timeoutMs
      );
    } catch {
      return null;
    }
  },

  async getPublicChallengesCatalog(timeoutMs = 4000): Promise<SanitizedChallengeInfo[]> {
    if (!config.siaInternalSecret) return [];
    try {
      const res = await fetchCoreInternal<{ challenges: SanitizedChallengeInfo[] }>(
        '/api/internal/sia/challenges',
        {},
        timeoutMs
      );
      return Array.isArray(res.challenges) ? res.challenges : [];
    } catch {
      return [];
    }
  },

  async getSystemStatus(timeoutMs = 1500): Promise<{
    maintenanceEnabled: boolean;
    maintenanceMessage: string | null;
  }> {
    const now = Date.now();
    if (cachedSystemStatus && now < cachedSystemStatus.expiresAt) {
      return cachedSystemStatus.data;
    }

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetch(`${config.coreBackendUrl}/api/system/status`, {
          method: 'GET',
          signal: controller.signal,
        });
        if (!res.ok) {
          return lastKnownSystemStatus ?? {
            maintenanceEnabled: true,
            maintenanceMessage: 'Platforma po verifikon gjendjen e mirëmbajtjes. Provoni përsëri pas pak.',
          };
        }
        const data = (await res.json().catch(() => null)) as {
          maintenanceEnabled?: boolean;
          maintenanceMessage?: string | null;
        } | null;
        const result = {
          maintenanceEnabled: Boolean(data?.maintenanceEnabled),
          maintenanceMessage: data?.maintenanceMessage ?? null,
        };
        cachedSystemStatus = { data: result, expiresAt: Date.now() + STATUS_CACHE_TTL_MS };
        lastKnownSystemStatus = result;
        return result;
      } finally {
        clearTimeout(timer);
      }
    } catch {
      return lastKnownSystemStatus ?? {
        maintenanceEnabled: true,
        maintenanceMessage: 'Platforma po verifikon gjendjen e mirëmbajtjes. Provoni përsëri pas pak.',
      };
    }
  },
};
