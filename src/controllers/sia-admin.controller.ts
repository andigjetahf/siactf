import { Request, Response } from 'express';
import { SiaKnowledgeSource, SiaMessageRole } from '@prisma/client';
import { isAllowedCloudflareModel, normalizeCloudflareModel } from '../config';
import { prisma } from '../lib/prisma';
import { getLocalDayBounds } from '../lib/timezone';
import {
  extractTextFromUploadedFile,
  KNOWLEDGE_CATEGORIES,
  normalizeChallengeSlug,
  sanitizeTextInput,
} from '../lib/knowledge';
import { coreBackendClient } from '../services/core-backend-client';
import { fetchRelevantLessonsForSia } from '../services/lessons-client';
import {
  buildSiaSystemPrompt,
  callCloudflareChatCompletion,
  DEFAULT_BEHAVIOR_PROMPT,
  DEFAULT_RULES_PROMPT,
  ensureSiaConfig,
  isCloudflareConfigured,
  RECOMMENDED_CLOUDFLARE_MODELS,
  seedStarterPlatformKnowledge,
  SIA_BEHAVIOR_PRESETS,
  testCloudflareAiConnection,
} from '../services/cloudflare-ai.service';

export const getAdminSiaConfig = async (_req: Request, res: Response): Promise<void> => {
  try {
    const [siaCfg, catalog] = await Promise.all([
      ensureSiaConfig(),
      coreBackendClient.getPublicChallengesCatalog(),
    ]);

    res.status(200).json({
      config: siaCfg,
      cloudflareConfigured: isCloudflareConfigured(),
      recommendedModels: RECOMMENDED_CLOUDFLARE_MODELS,
      behaviorPresets: SIA_BEHAVIOR_PRESETS,
      knowledgeCategories: KNOWLEDGE_CATEGORIES,
      availableChallenges: catalog.map((c) => ({
        slug: c.slug,
        name: c.name,
        category: c.category,
        difficulty: c.difficulty,
      })),
      defaults: {
        behaviorPrompt: DEFAULT_BEHAVIOR_PROMPT,
        rulesPrompt: DEFAULT_RULES_PROMPT,
      },
    });
  } catch (err: any) {
    console.error('[SiaAdminController] getAdminSiaConfig error:', err);
    res.status(500).json({ error: 'Failed to load Sia configuration' });
  }
};

export const updateAdminSiaConfig = async (req: Request, res: Response): Promise<void> => {
  try {
    const current = await ensureSiaConfig();
    const body = (req.body || {}) as Partial<{
      botName: string;
      isEnabled: boolean;
      roleTitle: string;
      behaviorPrompt: string;
      rulesPrompt: string;
      cloudflareModel: string;
      temperature: number;
      maxTokens: number;
      dailyLimitPerUser: number;
      includePlatformContext: boolean;
    }>;

    const botName =
      body.botName !== undefined
        ? sanitizeTextInput(body.botName, 60) || current.botName
        : current.botName;
    const roleTitle =
      body.roleTitle !== undefined
        ? sanitizeTextInput(body.roleTitle, 140) || current.roleTitle
        : current.roleTitle;
    const behaviorPrompt =
      body.behaviorPrompt !== undefined
        ? sanitizeTextInput(body.behaviorPrompt, 4000) || current.behaviorPrompt
        : current.behaviorPrompt;
    const rulesPrompt =
      body.rulesPrompt !== undefined
        ? sanitizeTextInput(body.rulesPrompt, 4000) || current.rulesPrompt
        : current.rulesPrompt;
    const rawRequestedModel =
      body.cloudflareModel !== undefined
        ? sanitizeTextInput(body.cloudflareModel, 140) || current.cloudflareModel
        : current.cloudflareModel;
    if (body.cloudflareModel !== undefined && !isAllowedCloudflareModel(rawRequestedModel)) {
      res.status(400).json({
        error: 'Modeli AI i zgjedhur nuk është në listën e modeleve të lejuara.',
      });
      return;
    }
    // Auto-migrate deprecated Cloudflare Workers AI model IDs to an active equivalent before persisting
    const cloudflareModel = normalizeCloudflareModel(rawRequestedModel);
    const modelWasNormalized =
      body.cloudflareModel !== undefined &&
      rawRequestedModel.trim().toLowerCase() !== cloudflareModel.trim().toLowerCase();

    const temperature =
      body.temperature !== undefined && Number.isFinite(Number(body.temperature))
        ? Math.min(1, Math.max(0, Number(body.temperature)))
        : current.temperature;
    const maxTokens =
      body.maxTokens !== undefined && Number.isFinite(Number(body.maxTokens))
        ? Math.min(2048, Math.max(128, Math.floor(Number(body.maxTokens))))
        : current.maxTokens;
    const dailyLimitPerUser =
      body.dailyLimitPerUser !== undefined && Number.isFinite(Number(body.dailyLimitPerUser))
        ? Math.min(500, Math.max(1, Math.floor(Number(body.dailyLimitPerUser))))
        : current.dailyLimitPerUser;

    const updated = await prisma.siaConfig.update({
      where: { id: 'default' },
      data: {
        botName,
        isEnabled: typeof body.isEnabled === 'boolean' ? body.isEnabled : current.isEnabled,
        roleTitle,
        behaviorPrompt,
        rulesPrompt,
        cloudflareModel,
        temperature,
        maxTokens,
        dailyLimitPerUser,
        includePlatformContext:
          typeof body.includePlatformContext === 'boolean'
            ? body.includePlatformContext
            : current.includePlatformContext,
        updatedBy: req.user?.username || 'admin',
      },
    });

    res.status(200).json({
      success: true,
      message: modelWasNormalized
        ? `Cilësimet u ruajtën. Modeli i zgjedhur ishte i vjetruar dhe u kalua automatikisht te profili aktiv (${cloudflareModel}).`
        : 'Cilësimet e Sia AI u ruajtën me sukses.',
      config: updated,
      modelWasNormalized,
    });
  } catch (err: any) {
    console.error('[SiaAdminController] updateAdminSiaConfig error:', err);
    res.status(500).json({ error: 'Dështoi ruajtja e konfigurimit të Sia AI.' });
  }
};

export const testAdminCloudflareConnection = async (req: Request, res: Response): Promise<void> => {
  try {
    const cfg = await ensureSiaConfig();
    if (req.body?.model !== undefined && req.body?.model !== '' && !isAllowedCloudflareModel(String(req.body.model))) {
      res.status(400).json({ error: 'Modeli AI i zgjedhur nuk është në listën e modeleve të lejuara.' });
      return;
    }
    const model = normalizeCloudflareModel(
      req.body?.model ? String(req.body.model).trim() : cfg.cloudflareModel
    );
    const result = await testCloudflareAiConnection(model);
    res.status(200).json(result);
  } catch (err: any) {
    console.error('[SiaAdminController] testAdminCloudflareConnection error:', err);
    res.status(500).json({ error: 'Dështoi testimi i lidhjes me motorin AI.' });
  }
};

export const runAdminSandboxChat = async (req: Request, res: Response): Promise<void> => {
  if (!req.user) {
    res.status(401).json({ error: 'Not authenticated' });
    return;
  }

  const message = sanitizeTextInput(req.body?.message, 2000);
  const focusChallengeSlug = normalizeChallengeSlug(req.body?.challengeSlug);
  const rawHistory = Array.isArray(req.body?.history) ? req.body.history : [];
  const rawOverrides =
    req.body?.overrides && typeof req.body.overrides === 'object' ? req.body.overrides : null;

  if (!message || message.length < 2) {
    res.status(400).json({ error: 'Shkruani një mesazh testues (min. 2 karaktere).' });
    return;
  }

  try {
    const [siaCfg, knowledgeItems, platformContext] = await Promise.all([
      ensureSiaConfig(),
      prisma.siaKnowledge.findMany({ where: { isEnabled: true } }),
      coreBackendClient.getStudentContext(req.user.id),
    ]);

    const effectiveCfg = {
      ...siaCfg,
      botName:
        rawOverrides?.botName !== undefined
          ? sanitizeTextInput(rawOverrides.botName, 60) || siaCfg.botName
          : siaCfg.botName,
      roleTitle:
        rawOverrides?.roleTitle !== undefined
          ? sanitizeTextInput(rawOverrides.roleTitle, 140) || siaCfg.roleTitle
          : siaCfg.roleTitle,
      behaviorPrompt:
        rawOverrides?.behaviorPrompt !== undefined
          ? sanitizeTextInput(rawOverrides.behaviorPrompt, 4000) || siaCfg.behaviorPrompt
          : siaCfg.behaviorPrompt,
      rulesPrompt:
        rawOverrides?.rulesPrompt !== undefined
          ? sanitizeTextInput(rawOverrides.rulesPrompt, 4000) || siaCfg.rulesPrompt
          : siaCfg.rulesPrompt,
      cloudflareModel: (() => {
        if (rawOverrides?.cloudflareModel === undefined) return siaCfg.cloudflareModel;
        const requested = sanitizeTextInput(rawOverrides.cloudflareModel, 140);
        return isAllowedCloudflareModel(requested)
          ? normalizeCloudflareModel(requested)
          : siaCfg.cloudflareModel;
      })(),
      temperature:
        rawOverrides?.temperature !== undefined && Number.isFinite(Number(rawOverrides.temperature))
          ? Math.min(1, Math.max(0, Number(rawOverrides.temperature)))
          : siaCfg.temperature,
      maxTokens:
        rawOverrides?.maxTokens !== undefined && Number.isFinite(Number(rawOverrides.maxTokens))
          ? Math.min(2048, Math.max(128, Math.floor(Number(rawOverrides.maxTokens))))
          : siaCfg.maxTokens,
      includePlatformContext:
        typeof rawOverrides?.includePlatformContext === 'boolean'
          ? rawOverrides.includePlatformContext
          : siaCfg.includePlatformContext,
    };

    const matchedChallengeObj = focusChallengeSlug
      ? platformContext?.activeInstance?.challengeSlug === focusChallengeSlug
        ? { category: platformContext.activeInstance.category }
        : platformContext?.accessibleChallenges?.find((c) => c.slug === focusChallengeSlug) ?? null
      : null;

    // Lidh kontekstin e mësimeve (Kurrikulë + Wiki Cornell + Tutorial 5W) edhe në Admin Sandbox.
    const lessonExcerpts = await fetchRelevantLessonsForSia({
      query: message,
      challengeSlug: focusChallengeSlug,
      category: matchedChallengeObj?.category ?? null,
      level: platformContext?.user?.level ?? 'Legendary',
      team: platformContext?.user?.team ?? null,
      isAdmin: true,
      isTester: Boolean(req.user.isTester),
    });

    const { systemPrompt, usedKnowledge, contextSummary } = buildSiaSystemPrompt({
      siaConfig: effectiveCfg,
      knowledgeItems,
      userMessage: message,
      focusChallengeSlug,
      platformContext,
      lessonExcerpts,
    });

    const history = rawHistory
      .slice(-8)
      .filter(
        (h: any) =>
          h &&
          (h.role === 'user' || h.role === 'assistant') &&
          typeof h.content === 'string' &&
          h.content.trim()
      )
      .map((h: any) => ({
        role: h.role === 'assistant' ? ('assistant' as const) : ('user' as const),
        content: String(h.content).slice(0, 2000),
      }));

    const result = await callCloudflareChatCompletion({
      model: effectiveCfg.cloudflareModel,
      systemPrompt,
      history,
      userMessage: message,
      temperature: effectiveCfg.temperature,
      maxTokens: effectiveCfg.maxTokens,
    });

    if (!result.ok) {
      res.status(503).json({ error: result.reply, details: result.error });
      return;
    }

    res.status(200).json({
      reply: result.reply,
      modelUsed: result.modelUsed,
      appliedParams: {
        model: effectiveCfg.cloudflareModel,
        temperature: effectiveCfg.temperature,
        maxTokens: effectiveCfg.maxTokens,
      },
      usedKnowledge,
      contextSummary,
    });
  } catch (err: any) {
    console.error('[SiaAdminController] runAdminSandboxChat error:', err);
    res.status(500).json({ error: 'Dështoi testimi në Sandbox.' });
  }
};

export const listAdminKnowledge = async (_req: Request, res: Response): Promise<void> => {
  try {
    const items = await prisma.siaKnowledge.findMany({
      orderBy: [{ priority: 'desc' }, { updatedAt: 'desc' }],
    });
    res.status(200).json(items);
  } catch (err: any) {
    console.error('[SiaAdminController] listAdminKnowledge error:', err);
    res.status(500).json({ error: 'Failed to load knowledge items' });
  }
};

export const createAdminKnowledge = async (req: Request, res: Response): Promise<void> => {
  try {
    const title = sanitizeTextInput(req.body?.title, 180);
    const content = sanitizeTextInput(req.body?.content);
    const category = sanitizeTextInput(req.body?.category || 'GENERAL', 40).toUpperCase() || 'GENERAL';
    const challengeSlug = normalizeChallengeSlug(req.body?.challengeSlug);
    const priority = Math.min(3, Math.max(1, parseInt(String(req.body?.priority || '1'), 10) || 1));
    const isEnabled = req.body?.isEnabled !== false;

    if (title.length < 2) {
      res.status(400).json({ error: 'Titulli duhet të ketë të paktën 2 karaktere.' });
      return;
    }
    if (content.length < 5) {
      res.status(400).json({ error: 'Përmbajtja e njohurisë duhet të ketë të paktën 5 karaktere.' });
      return;
    }

    const created = await prisma.siaKnowledge.create({
      data: {
        title,
        category,
        challengeSlug,
        sourceType: SiaKnowledgeSource.TEXT,
        content,
        priority,
        isEnabled,
        createdBy: req.user?.username || 'admin',
      },
    });

    res.status(201).json({
      success: true,
      message: `Njohuria "${created.title}" u shtua me sukses.`,
      item: created,
    });
  } catch (err: any) {
    console.error('[SiaAdminController] createAdminKnowledge error:', err);
    res.status(500).json({ error: 'Dështoi shtimi i njohurisë.' });
  }
};

export const importAdminKnowledgeFile = async (req: Request, res: Response): Promise<void> => {
  try {
    const fileName = String(req.body?.fileName || '').trim();
    const fileBase64 = String(req.body?.fileBase64 || '').trim();
    const rawTitle = sanitizeTextInput(req.body?.title, 180);
    const category = sanitizeTextInput(req.body?.category || 'GENERAL', 40).toUpperCase() || 'GENERAL';
    const challengeSlug = normalizeChallengeSlug(req.body?.challengeSlug);
    const priority = Math.min(3, Math.max(1, parseInt(String(req.body?.priority || '2'), 10) || 2));

    const parsed = await extractTextFromUploadedFile({ fileName, fileBase64 });
    if (parsed.error || !parsed.text || !parsed.safeFileName) {
      res.status(400).json({ error: parsed.error || 'Skedari nuk u lexua dot.' });
      return;
    }

    const resolvedTitle =
      rawTitle.length >= 2
        ? rawTitle
        : parsed.safeFileName.replace(/\.(pdf|txt|md|csv|json)$/i, '').slice(0, 160) ||
          'Dokument i ngarkuar';

    const created = await prisma.siaKnowledge.create({
      data: {
        title: resolvedTitle,
        category,
        challengeSlug,
        sourceType: SiaKnowledgeSource.FILE,
        sourceFileName: parsed.safeFileName,
        content: parsed.text,
        priority,
        isEnabled: true,
        createdBy: req.user?.username || 'admin',
      },
    });

    res.status(201).json({
      success: true,
      message: `Skedari "${parsed.safeFileName}" u lexua (${parsed.text.length} karaktere) dhe u shtua te njohuritë.`,
      item: created,
    });
  } catch (err: any) {
    console.error('[SiaAdminController] importAdminKnowledgeFile error:', err);
    res.status(500).json({ error: 'Dështoi importimi i skedarit të njohurisë.' });
  }
};

export const updateAdminKnowledge = async (req: Request, res: Response): Promise<void> => {
  const { id } = req.params;
  try {
    const existing = await prisma.siaKnowledge.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ error: 'Njohuria nuk u gjet.' });
      return;
    }

    const title =
      req.body?.title !== undefined ? sanitizeTextInput(req.body.title, 180) : existing.title;
    const content =
      req.body?.content !== undefined ? sanitizeTextInput(req.body.content) : existing.content;
    const category =
      req.body?.category !== undefined
        ? sanitizeTextInput(req.body.category, 40).toUpperCase() || existing.category
        : existing.category;
    const challengeSlug =
      req.body?.challengeSlug !== undefined
        ? normalizeChallengeSlug(req.body.challengeSlug)
        : existing.challengeSlug;
    const priority =
      req.body?.priority !== undefined
        ? Math.min(3, Math.max(1, parseInt(String(req.body.priority), 10) || existing.priority))
        : existing.priority;
    const isEnabled =
      req.body?.isEnabled !== undefined ? Boolean(req.body.isEnabled) : existing.isEnabled;

    if (title.length < 2 || content.length < 5) {
      res.status(400).json({ error: 'Titulli (min 2) dhe përmbajtja (min 5) janë të detyrueshme.' });
      return;
    }

    const updated = await prisma.siaKnowledge.update({
      where: { id },
      data: {
        title,
        content,
        category,
        challengeSlug,
        priority,
        isEnabled,
      },
    });

    res.status(200).json({
      success: true,
      message: 'Njohuria u përditësua me sukses.',
      item: updated,
    });
  } catch (err: any) {
    console.error('[SiaAdminController] updateAdminKnowledge error:', err);
    res.status(500).json({ error: 'Dështoi përditësimi i njohurisë.' });
  }
};

export const deleteAdminKnowledge = async (req: Request, res: Response): Promise<void> => {
  const { id } = req.params;
  try {
    await prisma.siaKnowledge.delete({ where: { id } });
    res.status(200).json({ success: true, message: 'Njohuria u fshi.' });
  } catch (err: any) {
    console.error('[SiaAdminController] deleteAdminKnowledge error:', err);
    res.status(404).json({ error: 'Njohuria nuk u gjet.' });
  }
};

export const seedAdminDefaultKnowledge = async (_req: Request, res: Response): Promise<void> => {
  try {
    const result = await seedStarterPlatformKnowledge();
    const message =
      result.addedCount > 0
        ? `U shtuan ${result.addedCount} njohuri bazë të platformës (${result.skippedCount} ekzistonin tashmë).`
        : 'Të gjitha njohuritë bazë të platformës ekzistojnë tashmë.';
    res.status(200).json({
      success: true,
      ...result,
      message,
    });
  } catch (err: any) {
    console.error('[SiaAdminController] seedAdminDefaultKnowledge error:', err);
    res.status(500).json({ error: 'Dështoi ngarkimi i njohurive bazë të platformës.' });
  }
};

export const getAdminSiaStatsAndLogs = async (_req: Request, res: Response): Promise<void> => {
  try {
    const { dateStr, startUtc, endUtc } = getLocalDayBounds();
    const [siaCfg, totalKnowledge, activeKnowledge, totalConversations, messagesToday, recentConvs] =
      await Promise.all([
        ensureSiaConfig(),
        prisma.siaKnowledge.count(),
        prisma.siaKnowledge.count({ where: { isEnabled: true } }),
        prisma.siaConversation.count({ where: { deletedAt: null } }),
        prisma.siaMessage.count({
          where: {
            role: SiaMessageRole.USER,
            isAdminTest: false,
            createdAt: { gte: startUtc, lt: endUtc },
          },
        }),
        prisma.siaConversation.findMany({
          where: { deletedAt: null },
          orderBy: { updatedAt: 'desc' },
          take: 40,
          include: {
            _count: { select: { messages: true } },
            messages: {
              orderBy: { createdAt: 'desc' },
              take: 2,
              select: { role: true, content: true, createdAt: true },
            },
          },
        }),
      ]);

    const todayUsersRaw = await prisma.siaMessage.groupBy({
      by: ['userId'],
      where: {
        role: SiaMessageRole.USER,
        isAdminTest: false,
        createdAt: { gte: startUtc, lt: endUtc },
      },
      _count: { _all: true },
    });

    res.status(200).json({
      dateStr,
      cloudflareConfigured: isCloudflareConfigured(),
      isEnabled: siaCfg.isEnabled,
      dailyLimitPerUser: siaCfg.dailyLimitPerUser,
      totalKnowledge,
      activeKnowledge,
      totalConversations,
      messagesToday,
      activeUsersToday: todayUsersRaw.length,
      recentConversations: recentConvs.map((c) => ({
        id: c.id,
        userId: c.userId,
        username: c.username,
        displayName: c.displayName,
        title: c.title,
        challengeSlug: c.challengeSlug,
        challengeName: c.challengeName,
        messagesCount: c._count.messages,
        lastMessage: c.messages[0]?.content.slice(0, 140) || '',
        updatedAt: c.updatedAt,
      })),
    });
  } catch (err: any) {
    console.error('[SiaAdminController] getAdminSiaStatsAndLogs error:', err);
    res.status(500).json({ error: 'Failed to load Sia statistics' });
  }
};
