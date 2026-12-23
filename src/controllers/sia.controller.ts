import { Request, Response } from 'express';
import { Prisma, SiaMessageRole } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { getLocalDayBounds } from '../lib/timezone';
import { normalizeChallengeSlug } from '../lib/knowledge';
import { resolveVerifiedRole } from '../middleware/auth';
import { coreBackendClient } from '../services/core-backend-client';
import { fetchRelevantLessonsForSia } from '../services/lessons-client';
import {
  buildSiaSystemPrompt,
  callCloudflareChatCompletion,
  ensureSiaConfig,
  isCloudflareConfigured,
} from '../services/cloudflare-ai.service';

import {
  acquireDistributedLock,
  getCachedDailyQuota,
  setCachedDailyQuota,
} from '../lib/redis';

const IN_FLIGHT_CHAT_TTL_MS = 65_000;

async function countUserMessagesToday(userId: string): Promise<{ dateStr: string; count: number }> {
  const { dateStr, startUtc, endUtc } = getLocalDayBounds();
  const cached = await getCachedDailyQuota(dateStr, userId);
  if (cached !== null) {
    return { dateStr, count: cached };
  }
  const dbCount = await prisma.siaMessage.count({
    where: {
      userId,
      role: SiaMessageRole.USER,
      isAdminTest: false,
      createdAt: {
        gte: startUtc,
        lt: endUtc,
      },
    },
  });
  await setCachedDailyQuota(dateStr, userId, dbCount);
  return { dateStr, count: dbCount };
}

export const getMySiaStatus = async (req: Request, res: Response): Promise<void> => {
  if (!req.user) {
    res.status(401).json({ error: 'Not authenticated' });
    return;
  }

  try {
    const [siaCfg, quotaToday, platformContext, knowledgeCount, verifiedRole] = await Promise.all([
      ensureSiaConfig(),
      countUserMessagesToday(req.user.id),
      coreBackendClient.getStudentContext(req.user.id),
      prisma.siaKnowledge.count({ where: { isEnabled: true } }),
      resolveVerifiedRole(req.user),
    ]);

    const isAdmin = verifiedRole === 'ADMIN';
    const usedToday = quotaToday.count;
    const { dateStr } = getLocalDayBounds();
    const remainingToday = isAdmin
      ? siaCfg.dailyLimitPerUser
      : Math.max(0, siaCfg.dailyLimitPerUser - usedToday);

    res.status(200).json({
      botName: siaCfg.botName,
      roleTitle: siaCfg.roleTitle,
      isEnabled: siaCfg.isEnabled,
      cloudflareConfigured: isCloudflareConfigured(),
      model: siaCfg.cloudflareModel,
      dailyLimit: siaCfg.dailyLimitPerUser,
      usedToday,
      remainingToday,
      isUnlimitedRole: isAdmin,
      dateStr,
      activeKnowledgeCount: knowledgeCount,
      includePlatformContext: siaCfg.includePlatformContext,
      activeChallenge: platformContext?.activeInstance
        ? {
            slug: platformContext.activeInstance.challengeSlug,
            name: platformContext.activeInstance.challengeName,
            category: platformContext.activeInstance.category,
            difficulty: platformContext.activeInstance.difficulty,
          }
        : null,
      accessibleChallenges: (platformContext?.accessibleChallenges || []).map((c) => ({
        slug: c.slug,
        name: c.name,
        category: c.category,
        difficulty: c.difficulty,
        isSolved: c.isSolved,
      })),
    });
  } catch (err: any) {
    console.error('[SiaController] getMySiaStatus error:', err);
    res.status(500).json({ error: 'Dështoi ngarkimi i gjendjes së Sia AI.' });
  }
};

export const listMyConversations = async (req: Request, res: Response): Promise<void> => {
  if (!req.user) {
    res.status(401).json({ error: 'Not authenticated' });
    return;
  }

  try {
    const conversations = await prisma.siaConversation.findMany({
      where: { userId: req.user.id, deletedAt: null },
      orderBy: { updatedAt: 'desc' },
      take: 30,
      include: {
        _count: { select: { messages: true } },
        messages: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: { content: true, role: true, createdAt: true },
        },
      },
    });

    res.status(200).json(
      conversations.map((c) => ({
        id: c.id,
        title: c.title,
        challengeSlug: c.challengeSlug,
        challengeName: c.challengeName,
        messagesCount: c._count.messages,
        lastMessagePreview: c.messages[0]?.content.slice(0, 120) || '',
        createdAt: c.createdAt,
        updatedAt: c.updatedAt,
      }))
    );
  } catch (err: any) {
    console.error('[SiaController] listMyConversations error:', err);
    res.status(500).json({ error: 'Failed to load conversations' });
  }
};

export const getMyConversationMessages = async (req: Request, res: Response): Promise<void> => {
  if (!req.user) {
    res.status(401).json({ error: 'Not authenticated' });
    return;
  }

  const { id } = req.params;
  try {
    const conv = await prisma.siaConversation.findUnique({
      where: { id },
      include: {
        messages: {
          orderBy: { createdAt: 'asc' },
          take: 100,
        },
      },
    });

    const isAdminViewer =
      conv && !conv.deletedAt && conv.userId !== req.user.id && req.user.role === 'ADMIN'
        ? (await resolveVerifiedRole(req.user)) === 'ADMIN'
        : false;
    if (!conv || conv.deletedAt || (conv.userId !== req.user.id && !isAdminViewer)) {
      res.status(404).json({ error: 'Biseda nuk u gjet.' });
      return;
    }

    res.status(200).json({
      conversation: {
        id: conv.id,
        title: conv.title,
        challengeSlug: conv.challengeSlug,
        challengeName: conv.challengeName,
        createdAt: conv.createdAt,
        updatedAt: conv.updatedAt,
      },
      messages: conv.messages,
    });
  } catch (err: any) {
    console.error('[SiaController] getMyConversationMessages error:', err);
    res.status(500).json({ error: 'Failed to load conversation messages' });
  }
};

export const deleteMyConversation = async (req: Request, res: Response): Promise<void> => {
  if (!req.user) {
    res.status(401).json({ error: 'Not authenticated' });
    return;
  }

  const { id } = req.params;
  try {
    const conv = await prisma.siaConversation.findUnique({ where: { id } });
    const isAdminActor =
      conv && !conv.deletedAt && conv.userId !== req.user.id && req.user.role === 'ADMIN'
        ? (await resolveVerifiedRole(req.user)) === 'ADMIN'
        : false;
    if (!conv || conv.deletedAt || (conv.userId !== req.user.id && !isAdminActor)) {
      res.status(404).json({ error: 'Biseda nuk u gjet.' });
      return;
    }

    // Soft-delete preserves SiaMessage rows so daily quota cannot be reset by deleting conversations
    await prisma.siaConversation.update({
      where: { id },
      data: { deletedAt: new Date() },
    });
    res.status(200).json({ success: true });
  } catch (err: any) {
    console.error('[SiaController] deleteMyConversation error:', err);
    res.status(500).json({ error: 'Failed to delete conversation' });
  }
};

export const sendChatMessage = async (req: Request, res: Response): Promise<void> => {
  if (!req.user) {
    res.status(401).json({ error: 'Not authenticated' });
    return;
  }

  const rawMessage = String(req.body?.message || '').trim();
  const conversationId = req.body?.conversationId ? String(req.body.conversationId).trim() : null;
  const hasExplicitChallengeSlug = Object.prototype.hasOwnProperty.call(
    req.body || {},
    'challengeSlug'
  );
  const focusChallengeSlug = normalizeChallengeSlug(req.body?.challengeSlug);

  if (!rawMessage || rawMessage.length < 2) {
    res.status(400).json({ error: 'Ju lutem shkruani një pyetje (minimumi 2 karaktere).' });
    return;
  }
  if (rawMessage.length > 2000) {
    res.status(400).json({ error: 'Mesazhi është shumë i gjatë (maksimumi 2000 karaktere).' });
    return;
  }

  const isAdmin = (await resolveVerifiedRole(req.user)) === 'ADMIN';
  const chatLock =
    !isAdmin
      ? await acquireDistributedLock(`chat:${req.user.id}`, IN_FLIGHT_CHAT_TTL_MS)
      : { acquired: true, mode: 'memory' as const, release: async () => {} };

  if (!chatLock.acquired) {
    res.status(429).json({
      error: 'Ju lutem prisni derisa Sia të përfundojë përgjigjen për pyetjen tuaj aktuale.',
    });
    return;
  }

  try {
    const siaCfg = await ensureSiaConfig();
    if (!siaCfg.isEnabled && !isAdmin) {
      res.status(503).json({ error: 'Asistentja Sia AI është e çaktivizuar përkohësisht nga Administratori.' });
      return;
    }

    if (!isCloudflareConfigured()) {
      res.status(503).json({
        error: 'Sia AI nuk është aktivizuar ende nga administratori.',
      });
      return;
    }

    const quotaToday = await countUserMessagesToday(req.user.id);
    const usedTodayBefore = quotaToday.count;
    if (!isAdmin && usedTodayBefore >= siaCfg.dailyLimitPerUser) {
      res.status(429).json({
        error: `Keni arritur limitin ditor prej ${siaCfg.dailyLimitPerUser} mesazhesh me Sia AI për sot. Limiti rifreskohet nesër në mesnatë.`,
        dailyLimit: siaCfg.dailyLimitPerUser,
        usedToday: usedTodayBefore,
        remainingToday: 0,
      });
      return;
    }

    let conversation = conversationId
      ? await prisma.siaConversation.findUnique({
          where: { id: conversationId },
          include: {
            messages: {
              orderBy: { createdAt: 'desc' },
              take: 10,
            },
          },
        })
      : null;

    if (conversationId && (!conversation || conversation.deletedAt || conversation.userId !== req.user.id)) {
      res.status(404).json({ error: 'Biseda nuk u gjet.' });
      return;
    }

    const [knowledgeItems, platformContext] = await Promise.all([
      prisma.siaKnowledge.findMany({ where: { isEnabled: true } }),
      siaCfg.includePlatformContext
        ? coreBackendClient.getStudentContext(req.user.id)
        : Promise.resolve(null),
    ]);

    const resolvedSlug = hasExplicitChallengeSlug
      ? focusChallengeSlug
      : conversation?.challengeSlug || platformContext?.activeInstance?.challengeSlug || null;

    const matchedChallengeObj = resolvedSlug
      ? platformContext?.activeInstance?.challengeSlug === resolvedSlug
        ? {
            name: platformContext.activeInstance.challengeName,
            category: platformContext.activeInstance.category,
          }
        : platformContext?.accessibleChallenges?.find((c) => c.slug === resolvedSlug) ?? null
      : null;

    const matchedChallengeName = matchedChallengeObj?.name ?? null;

    const lessonExcerpts = await fetchRelevantLessonsForSia({
      query: rawMessage,
      challengeSlug: resolvedSlug,
      category: matchedChallengeObj?.category ?? null,
      level: platformContext?.user?.level ?? null,
      team: platformContext?.user?.team ?? null,
      isAdmin,
      isTester: Boolean(req.user.isTester),
    });

    const { systemPrompt, usedKnowledge } = buildSiaSystemPrompt({
      siaConfig: siaCfg,
      knowledgeItems,
      userMessage: rawMessage,
      focusChallengeSlug: resolvedSlug,
      platformContext,
      lessonExcerpts,
    });

    const historyTurns = (conversation?.messages || [])
      .slice()
      .reverse()
      .map((m) => ({
        role: m.role === SiaMessageRole.ASSISTANT ? ('assistant' as const) : ('user' as const),
        content: m.content,
      }));

    const aiRes = await callCloudflareChatCompletion({
      model: siaCfg.cloudflareModel,
      systemPrompt,
      history: historyTurns,
      userMessage: rawMessage,
      temperature: siaCfg.temperature,
      maxTokens: siaCfg.maxTokens,
    });

    if (!aiRes.ok) {
      res.status(503).json({
        error: aiRes.reply,
        details: aiRes.error,
      });
      return;
    }

    const saved = await prisma.$transaction(async (tx) => {
      let convRecord = conversation;
      if (!convRecord) {
        const autoTitle =
          rawMessage.length > 52 ? `${rawMessage.slice(0, 49).trim()}...` : rawMessage;
        convRecord = await tx.siaConversation.create({
          data: {
            userId: req.user!.id,
            username: req.user!.username,
            displayName: req.user!.displayName || req.user!.username,
            title: autoTitle,
            challengeSlug: resolvedSlug,
            challengeName: matchedChallengeName,
          },
          include: { messages: true },
        });
      } else if (
        resolvedSlug !== convRecord.challengeSlug ||
        matchedChallengeName !== convRecord.challengeName
      ) {
        await tx.siaConversation.update({
          where: { id: convRecord.id },
          data: {
            challengeSlug: resolvedSlug,
            challengeName: matchedChallengeName,
          },
        });
      } else {
        await tx.siaConversation.update({
          where: { id: convRecord.id },
          data: { updatedAt: new Date() },
        });
      }

      const userMsg = await tx.siaMessage.create({
        data: {
          conversationId: convRecord.id,
          userId: req.user!.id,
          role: SiaMessageRole.USER,
          content: rawMessage,
          isAdminTest: false,
        },
      });

      const assistantMsg = await tx.siaMessage.create({
        data: {
          conversationId: convRecord.id,
          userId: req.user!.id,
          role: SiaMessageRole.ASSISTANT,
          content: aiRes.reply,
          modelUsed: aiRes.modelUsed,
          knowledgeUsed: usedKnowledge as unknown as Prisma.InputJsonValue,
          isAdminTest: false,
        },
      });

      return { conversationId: convRecord.id, userMsg, assistantMsg };
    });

    const newUsed = isAdmin ? usedTodayBefore : usedTodayBefore + 1;
    if (!isAdmin) {
      await setCachedDailyQuota(quotaToday.dateStr, req.user.id, newUsed);
    }
    const newRemaining = isAdmin
      ? siaCfg.dailyLimitPerUser
      : Math.max(0, siaCfg.dailyLimitPerUser - newUsed);

    res.status(200).json({
      conversationId: saved.conversationId,
      userMessage: saved.userMsg,
      assistantMessage: saved.assistantMsg,
      usedToday: newUsed,
      dailyLimit: siaCfg.dailyLimitPerUser,
      remainingToday: newRemaining,
      knowledgeTitles: usedKnowledge.map((k) => k.title),
    });
  } catch (err: any) {
    console.error('[SiaController] sendChatMessage error:', err);
    res.status(500).json({ error: 'Gabim i brendshëm gjatë bisedës me Sia AI.' });
  } finally {
    await chatLock.release();
  }
};
