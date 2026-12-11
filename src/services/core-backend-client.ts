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

export const coreBackendClient = {
  async getUsersSnapshot(timeoutMs = 4000): Promise<CoreUserSnapshot[]> {
    if (!config.siaInternalSecret) return [];
    const res = await fetchCoreInternal<{ users: CoreUserSnapshot[] }>(
      '/api/internal/sia/users',
      {},
      timeoutMs
    );
    return Array.isArray(res.users) ? res.users : [];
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
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetch(`${config.coreBackendUrl}/api/system/status`, {
          method: 'GET',
          signal: controller.signal,
        });
        if (!res.ok) {
          return { maintenanceEnabled: false, maintenanceMessage: null };
        }
        const data = (await res.json().catch(() => null)) as {
          maintenanceEnabled?: boolean;
          maintenanceMessage?: string | null;
        } | null;
        return {
          maintenanceEnabled: Boolean(data?.maintenanceEnabled),
          maintenanceMessage: data?.maintenanceMessage ?? null,
        };
      } finally {
        clearTimeout(timer);
      }
    } catch {
      return { maintenanceEnabled: false, maintenanceMessage: null };
    }
  },
};
