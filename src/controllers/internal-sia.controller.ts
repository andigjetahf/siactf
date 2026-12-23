import { Request, Response } from 'express';
import { Prisma, SiaKnowledgeSource, SiaMessageRole } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { getLocalDayBounds } from '../lib/timezone';
import { invalidateCachedDailyQuota } from '../lib/redis';

function asDate(val: unknown, fallback = new Date()): Date {
  if (val instanceof Date) return val;
  if (typeof val === 'string' || typeof val === 'number') {
    const d = new Date(val);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return fallback;
}

function asNullableDate(val: unknown): Date | null {
  if (val === null || val === undefined || val === '') return null;
  if (val instanceof Date) return Number.isNaN(val.getTime()) ? null : val;
  if (typeof val === 'string' || typeof val === 'number') {
    const d = new Date(val);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

export const exportSiaBackup = async (_req: Request, res: Response): Promise<void> => {
  try {
    const [configs, knowledge, conversations, messages] = await Promise.all([
      prisma.siaConfig.findMany(),
      prisma.siaKnowledge.findMany({ orderBy: { createdAt: 'asc' } }),
      prisma.siaConversation.findMany({ orderBy: { createdAt: 'asc' } }),
      prisma.siaMessage.findMany({ orderBy: { createdAt: 'asc' } }),
    ]);

    res.status(200).json({
      success: true,
      sia: {
        configs,
        knowledge,
        conversations,
        messages,
      },
    });
  } catch (err: any) {
    console.error('[SiaInternalController] exportSiaBackup error:', err);
    res.status(500).json({ error: 'Failed to export Sia backup' });
  }
};

export const restoreSiaBackup = async (req: Request, res: Response): Promise<void> => {
  try {
    const { mode: rawMode, sia } = (req.body || {}) as {
      mode?: string;
      sia?: {
        configs?: any[];
        knowledge?: any[];
        conversations?: any[];
        messages?: any[];
      };
    };

    if (!sia || typeof sia !== 'object') {
      res.status(400).json({ error: 'Missing sia backup payload' });
      return;
    }

    const mode = rawMode === 'replace_all' ? 'replace_all' : 'merge';

    await prisma.$transaction(
      async (tx) => {
        if (mode === 'replace_all') {
          await tx.siaMessage.deleteMany({});
          await tx.siaConversation.deleteMany({});
          await tx.siaKnowledge.deleteMany({});
          await tx.siaConfig.deleteMany({});
        }

        for (const cfg of sia.configs || []) {
          await tx.siaConfig.upsert({
            where: { id: String(cfg.id || 'default') },
            create: {
              id: String(cfg.id || 'default'),
              botName: String(cfg.botName || 'Sia AI'),
              isEnabled: cfg.isEnabled !== false,
              roleTitle: String(cfg.roleTitle || 'Asistente Edukative e CyberRange Academy'),
              behaviorPrompt: String(cfg.behaviorPrompt || ''),
              rulesPrompt: String(cfg.rulesPrompt || ''),
              cloudflareModel: String(cfg.cloudflareModel || '@cf/meta/llama-3.1-8b-instruct-fast'),
              temperature: Number(cfg.temperature ?? 0.35),
              maxTokens: Number(cfg.maxTokens ?? 700),
              dailyLimitPerUser: Number(cfg.dailyLimitPerUser ?? 10),
              includePlatformContext: cfg.includePlatformContext !== false,
              updatedBy: cfg.updatedBy ?? null,
            },
            update: {
              botName: String(cfg.botName || 'Sia AI'),
              isEnabled: cfg.isEnabled !== false,
              roleTitle: String(cfg.roleTitle || 'Asistente Edukative e CyberRange Academy'),
              behaviorPrompt: String(cfg.behaviorPrompt || ''),
              rulesPrompt: String(cfg.rulesPrompt || ''),
              cloudflareModel: String(cfg.cloudflareModel || '@cf/meta/llama-3.1-8b-instruct-fast'),
              temperature: Number(cfg.temperature ?? 0.35),
              maxTokens: Number(cfg.maxTokens ?? 700),
              dailyLimitPerUser: Number(cfg.dailyLimitPerUser ?? 10),
              includePlatformContext: cfg.includePlatformContext !== false,
              updatedBy: cfg.updatedBy ?? null,
            },
          });
        }

        for (const k of sia.knowledge || []) {
          const sourceType =
            k.sourceType === 'FILE' ? SiaKnowledgeSource.FILE : SiaKnowledgeSource.TEXT;
          await tx.siaKnowledge.upsert({
            where: { id: String(k.id) },
            create: {
              id: String(k.id),
              title: String(k.title || 'Njohuri'),
              category: String(k.category || 'GENERAL'),
              challengeSlug: k.challengeSlug ?? null,
              sourceType,
              sourceFileName: k.sourceFileName ?? null,
              content: String(k.content || ''),
              isEnabled: k.isEnabled !== false,
              priority: Number(k.priority) || 1,
              createdBy: k.createdBy ?? null,
              createdAt: asDate(k.createdAt),
            },
            update: {
              title: String(k.title || 'Njohuri'),
              category: String(k.category || 'GENERAL'),
              challengeSlug: k.challengeSlug ?? null,
              sourceType,
              sourceFileName: k.sourceFileName ?? null,
              content: String(k.content || ''),
              isEnabled: k.isEnabled !== false,
              priority: Number(k.priority) || 1,
            },
          });
        }

        const validConvIds = new Set<string>();
        if (mode === 'merge') {
          const existing = await tx.siaConversation.findMany({ select: { id: true } });
          existing.forEach((c) => validConvIds.add(c.id));
        }

        for (const c of sia.conversations || []) {
          const id = String(c.id);
          await tx.siaConversation.upsert({
            where: { id },
            create: {
              id,
              userId: String(c.userId),
              username: String(c.username || 'user'),
              displayName: String(c.displayName || c.username || 'User'),
              title: String(c.title || 'Bisedë me Sia'),
              challengeSlug: c.challengeSlug ?? null,
              challengeName: c.challengeName ?? null,
              deletedAt: asNullableDate(c.deletedAt),
              createdAt: asDate(c.createdAt),
            },
            update: {
              title: String(c.title || 'Bisedë me Sia'),
              challengeSlug: c.challengeSlug ?? null,
              challengeName: c.challengeName ?? null,
              deletedAt: asNullableDate(c.deletedAt),
            },
          });
          validConvIds.add(id);
        }

        for (const m of sia.messages || []) {
          const conversationId = String(m.conversationId);
          if (!validConvIds.has(conversationId)) continue;
          const role =
            m.role === 'ASSISTANT' ? SiaMessageRole.ASSISTANT : SiaMessageRole.USER;
          await tx.siaMessage.upsert({
            where: { id: String(m.id) },
            create: {
              id: String(m.id),
              conversationId,
              userId: String(m.userId),
              role,
              content: String(m.content || ''),
              modelUsed: m.modelUsed ?? null,
              knowledgeUsed: (m.knowledgeUsed ?? Prisma.JsonNull) as Prisma.InputJsonValue,
              isAdminTest: Boolean(m.isAdminTest),
              createdAt: asDate(m.createdAt),
            },
            update: {
              content: String(m.content || ''),
            },
          });
        }
      },
      { timeout: 30_000 }
    );

    await invalidateCachedDailyQuota(getLocalDayBounds().dateStr);

    res.status(200).json({
      success: true,
      counts: {
        configs: sia.configs?.length ?? 0,
        knowledge: sia.knowledge?.length ?? 0,
        conversations: sia.conversations?.length ?? 0,
        messages: sia.messages?.length ?? 0,
      },
    });
  } catch (err: any) {
    console.error('[SiaInternalController] restoreSiaBackup error:', err);
    res.status(500).json({ error: 'Failed to restore Sia backup' });
  }
};

export const syncChallengeUpdated = async (req: Request, res: Response): Promise<void> => {
  const oldSlug = String(req.body?.oldSlug || '').trim().toLowerCase();
  const newSlug = String(req.body?.newSlug || '').trim().toLowerCase();
  const newName = String(req.body?.newName || '').trim();

  if (!oldSlug || !newSlug) {
    res.status(400).json({ error: 'oldSlug and newSlug are required' });
    return;
  }

  try {
    const { knowledgeUpdated, conversationsUpdated } = await prisma.$transaction(async (tx) => {
      let kbCount = 0;
      if (oldSlug !== newSlug) {
        const kbRes = await tx.siaKnowledge.updateMany({
          where: { challengeSlug: oldSlug },
          data: { challengeSlug: newSlug },
        });
        kbCount = kbRes.count;
      }

      const convRes = await tx.siaConversation.updateMany({
        where: { challengeSlug: oldSlug },
        data: {
          challengeSlug: newSlug,
          ...(newName ? { challengeName: newName } : {}),
        },
      });

      return {
        knowledgeUpdated: kbCount,
        conversationsUpdated: convRes.count,
      };
    });

    res.status(200).json({
      success: true,
      knowledgeUpdated,
      conversationsUpdated,
    });
  } catch (err: any) {
    console.error('[SiaInternalController] syncChallengeUpdated error:', err);
    res.status(500).json({ error: 'Failed to sync challenge update' });
  }
};

export const syncChallengeDeleted = async (req: Request, res: Response): Promise<void> => {
  const rawSlugs = Array.isArray(req.body?.slugs) ? req.body.slugs : [];
  const singleSlug = String(req.body?.slug || '').trim().toLowerCase();
  const slugs = Array.from(
    new Set(
      [...rawSlugs, ...(singleSlug ? [singleSlug] : [])]
        .map((s) => String(s || '').trim().toLowerCase())
        .filter(Boolean)
    )
  );

  if (slugs.length === 0) {
    res.status(400).json({ error: 'slug or slugs is required' });
    return;
  }

  try {
    const [kbResult, convResult] = await prisma.$transaction([
      prisma.siaKnowledge.updateMany({
        where: { challengeSlug: { in: slugs } },
        data: { isEnabled: false, challengeSlug: null },
      }),
      prisma.siaConversation.updateMany({
        where: { challengeSlug: { in: slugs } },
        data: { challengeSlug: null },
      }),
    ]);

    res.status(200).json({
      success: true,
      slugsProcessed: slugs.length,
      knowledgeDisabled: kbResult.count,
      conversationsUpdated: convResult.count,
    });
  } catch (err: any) {
    console.error('[SiaInternalController] syncChallengeDeleted error:', err);
    res.status(500).json({ error: 'Failed to sync challenge deletion' });
  }
};

export const syncUserDeleted = async (req: Request, res: Response): Promise<void> => {
  const userId = String(req.body?.userId || '').trim();
  if (!userId) {
    res.status(400).json({ error: 'userId is required' });
    return;
  }

  try {
    const result = await prisma.siaConversation.deleteMany({
      where: { userId },
    });

    await invalidateCachedDailyQuota(getLocalDayBounds().dateStr, userId);

    res.status(200).json({
      success: true,
      conversationsDeleted: result.count,
    });
  } catch (err: any) {
    console.error('[SiaInternalController] syncUserDeleted error:', err);
    res.status(500).json({ error: 'Failed to sync user deletion' });
  }
};
