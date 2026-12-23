import { config } from '../config';

export interface LessonContextExcerpt {
  id: string;
  title: string;
  category: string;
  challengeSlug: string | null;
  excerpt: string;
}

// Klient i thjeshtë read-only drejt CT 106 (Lessons).
// Nëse LESSONS_INTERNAL_SECRET mungon ose CT 106 nuk përgjigjet, kthen [] pa bllokuar Sia AI.
export async function fetchRelevantLessonsForSia(params: {
  query: string;
  challengeSlug?: string | null;
  category?: string | null;
  level?: string | null;
  team?: string | null;
  isAdmin?: boolean;
  isTester?: boolean;
}): Promise<LessonContextExcerpt[]> {
  if (!config.lessonsServiceUrl || !config.lessonsInternalSecret) {
    return [];
  }

  const qs = new URLSearchParams();
  if (params.query) qs.set('query', params.query.slice(0, 300));
  if (params.challengeSlug) qs.set('challengeSlug', params.challengeSlug);
  if (params.category) qs.set('category', params.category);
  if (params.level) qs.set('level', params.level);
  if (params.team) qs.set('team', params.team);
  if (params.isAdmin) qs.set('isAdmin', 'true');
  if (params.isTester) qs.set('isTester', 'true');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2000);
  try {
    const res = await fetch(`${config.lessonsServiceUrl}/api/internal/lessons/context?${qs.toString()}`, {
      method: 'GET',
      headers: {
        'X-Internal-Secret': config.lessonsInternalSecret,
      },
      signal: controller.signal,
    });
    if (!res.ok) return [];
    const data = (await res.json().catch(() => null)) as { lessons?: LessonContextExcerpt[] } | null;
    return Array.isArray(data?.lessons) ? data.lessons.slice(0, 3) : [];
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}
