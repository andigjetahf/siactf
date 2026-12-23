import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { SiaKnowledge } from '@prisma/client';

const execFileAsync = promisify(execFile);

export const MAX_KNOWLEDGE_CONTENT_CHARS = 35_000;
export const MAX_KNOWLEDGE_UPLOAD_BYTES = 8 * 1024 * 1024; // 8 MB raw file
export const MAX_PROMPT_KNOWLEDGE_CHARS = 5_000;

export const KNOWLEDGE_CATEGORIES = [
  'GENERAL',
  'RULES',
  'CONCEPTS',
  'CHALLENGE_GUIDE',
  'PLATFORM',
] as const;

const ALBANIAN_STOPWORDS = new Set([
  'dhe',
  'ose',
  'nuk',
  'per',
  'nga',
  'tek',
  'me',
  'ne',
  'te',
  'qe',
  'si',
  'pse',
  'kur',
  'ku',
  'cila',
  'cili',
  'cfare',
  'nje',
  'kjo',
  'ky',
  'kete',
  'jam',
  'eshte',
  'jane',
  'mund',
  'dua',
  'kam',
  'the',
  'and',
  'for',
  'with',
  'how',
  'what',
  'this',
  'that',
  'can',
  'you',
]);

export function sanitizeTextInput(raw: unknown, maxLen = MAX_KNOWLEDGE_CONTENT_CHARS): string {
  return String(raw || '')
    .replace(/\r\n/g, '\n')
    .replace(/\u0000/g, '')
    .trim()
    .slice(0, maxLen);
}

export function normalizeChallengeSlug(raw: unknown): string | null {
  const cleaned = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]/g, '')
    .slice(0, 100);
  return cleaned || null;
}

export function normalizeForSearch(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

export function extractSearchTokens(text: string): string[] {
  const cleaned = normalizeForSearch(text).replace(/[^a-z0-9_-]+/g, ' ');
  const tokens = cleaned
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !ALBANIAN_STOPWORDS.has(t));
  return Array.from(new Set(tokens)).slice(0, 30);
}

function splitTextIntoChunks(text: string, chunkSize = 750): string[] {
  if (text.length <= chunkSize) return [text];

  const paragraphs = text.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  const chunks: string[] = [];
  let current = '';

  const flushCurrent = () => {
    if (current.trim()) {
      chunks.push(current.trim());
      current = '';
    }
  };

  for (const para of paragraphs) {
    if (para.length > chunkSize) {
      flushCurrent();
      let offset = 0;
      while (offset < para.length) {
        let end = Math.min(para.length, offset + chunkSize);
        if (end < para.length) {
          const lastBreak = Math.max(para.lastIndexOf('\n', end), para.lastIndexOf('. ', end));
          if (lastBreak > offset + Math.floor(chunkSize * 0.4)) {
            end = lastBreak + 1;
          }
        }
        chunks.push(para.slice(offset, end).trim());
        if (end >= para.length) break;
        offset = Math.max(offset + 1, end - 80);
      }
      continue;
    }

    if (!current) {
      current = para;
    } else if (current.length + 2 + para.length <= chunkSize) {
      current = `${current}\n\n${para}`;
    } else {
      flushCurrent();
      current = para;
    }
  }
  flushCurrent();
  return chunks.length > 0 ? chunks : [text.slice(0, chunkSize)];
}

/**
 * Picks the most relevant section(s) from a long knowledge article/PDF so content
 * on later pages is not silently truncated after the first 1,800 characters.
 */
function extractRelevantExcerpt(
  cleanBody: string,
  tokens: string[],
  maxExcerptChars: number
): string {
  if (cleanBody.length <= maxExcerptChars) {
    return cleanBody;
  }

  const chunks = splitTextIntoChunks(cleanBody, 750);
  if (chunks.length <= 1 || tokens.length === 0) {
    return `${cleanBody.slice(0, maxExcerptChars - 3)}...`;
  }

  const scoredChunks = chunks.map((chunk, idx) => {
    const norm = normalizeForSearch(chunk);
    let hits = 0;
    for (const tok of tokens) {
      if (norm.includes(tok)) hits += 1;
    }
    return { idx, chunk, hits };
  });

  scoredChunks.sort((a, b) => b.hits - a.hits || a.idx - b.idx);

  if (scoredChunks[0].hits === 0) {
    return `${cleanBody.slice(0, maxExcerptChars - 3)}...`;
  }

  const chosen: Array<{ idx: number; chunk: string }> = [];
  let used = 0;
  for (const candidate of scoredChunks) {
    if (candidate.hits === 0 && chosen.length > 0) break;
    const addedLen = candidate.chunk.length + (chosen.length > 0 ? 7 : 0);
    if (used + addedLen > maxExcerptChars) {
      if (chosen.length === 0) {
        chosen.push({
          idx: candidate.idx,
          chunk: `${candidate.chunk.slice(0, maxExcerptChars - 3)}...`,
        });
      }
      continue;
    }
    chosen.push({ idx: candidate.idx, chunk: candidate.chunk });
    used += addedLen;
    if (chosen.length >= 2) break;
  }

  chosen.sort((a, b) => a.idx - b.idx);
  const parts: string[] = [];
  if (chosen[0].idx > 0) {
    parts.push('...');
  }
  for (let i = 0; i < chosen.length; i += 1) {
    if (i > 0 && chosen[i].idx > chosen[i - 1].idx + 1) {
      parts.push('...');
    }
    parts.push(chosen[i].chunk);
  }
  const hasTrailing = chosen[chosen.length - 1].idx < chunks.length - 1;
  if (hasTrailing) {
    parts.push('...');
  }

  return parts.join('\n').slice(0, maxExcerptChars);
}

/**
 * Selects the most relevant enabled Knowledge articles without overflowing the AI context budget.
 * Challenge-scoped articles take highest priority when the user is working on or asks about that challenge.
 */
export function selectRelevantKnowledge(params: {
  items: SiaKnowledge[];
  query: string;
  activeChallengeSlug?: string | null;
  focusChallengeSlug?: string | null;
  maxChars?: number;
  maxItems?: number;
}): Array<{
  id: string;
  title: string;
  category: string;
  challengeSlug: string | null;
  priority: number;
  excerpt: string;
}> {
  const maxChars = params.maxChars ?? MAX_PROMPT_KNOWLEDGE_CHARS;
  const maxItems = params.maxItems ?? 6;
  const tokens = extractSearchTokens(params.query);
  const targetSlug = (params.focusChallengeSlug || params.activeChallengeSlug || '')
    .trim()
    .toLowerCase();

  const scored = params.items
    .filter((item) => item.isEnabled && item.content.trim().length > 0)
    .map((item) => {
      let score = Math.max(1, item.priority || 1) * 10;

      const itemSlug = (item.challengeSlug || '').trim().toLowerCase();
      if (itemSlug) {
        const slugParts = itemSlug.split(/[-_]+/).filter((p) => p.length >= 3);
        const matchesSlug = tokens.some(
          (tok) =>
            (tok.length >= 4 && (itemSlug.includes(tok) || tok.includes(itemSlug))) ||
            slugParts.includes(tok)
        );
        if (targetSlug && itemSlug === targetSlug) {
          score += 120; // Direct challenge match wins clearly
        } else if (matchesSlug) {
          score += 80;
        } else {
          // Scoped to a different challenge -> penalize so hints from unrelated labs don't leak into context
          score -= 40;
        }
      }

      if (item.category === 'RULES') {
        score += 18;
      } else if (item.category === 'PLATFORM') {
        score += 8;
      }

      const titleNorm = normalizeForSearch(item.title);
      const bodyNorm = normalizeForSearch(item.content);
      for (const tok of tokens) {
        if (titleNorm.includes(tok)) score += 16;
        if (bodyNorm.includes(tok)) score += 6;
      }

      return { item, score };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || b.item.priority - a.item.priority);

  const selected: Array<{
    id: string;
    title: string;
    category: string;
    challengeSlug: string | null;
    priority: number;
    excerpt: string;
  }> = [];

  let usedChars = 0;
  for (const { item } of scored) {
    if (selected.length >= maxItems) break;
    const remaining = maxChars - usedChars;
    if (remaining < 180) break;

    const cleanBody = item.content.trim();
    const maxExcerptChars = Math.min(remaining, 1800);
    const excerpt = extractRelevantExcerpt(cleanBody, tokens, maxExcerptChars);

    usedChars += excerpt.length + item.title.length + 40;
    selected.push({
      id: item.id,
      title: item.title,
      category: item.category,
      challengeSlug: item.challengeSlug,
      priority: item.priority,
      excerpt,
    });
  }

  return selected;
}

/**
 * Extracts readable UTF-8 text from an uploaded .txt, .md, .csv, .json, or .pdf base64 file.
 */
export async function extractTextFromUploadedFile(params: {
  fileName: string;
  fileBase64: string;
}): Promise<{ text?: string; safeFileName?: string; error?: string }> {
  const rawName = String(params.fileName || 'njohuri.txt').trim();
  const baseName = path.basename(rawName).replace(/[^\w.\-()\s]/g, '_') || 'njohuri.txt';
  const ext = path.extname(baseName).toLowerCase();

  if (!['.txt', '.md', '.csv', '.json', '.pdf'].includes(ext)) {
    return {
      error: 'Formati i skedarit nuk mbështetet. Përdorni .pdf, .txt, .md, .csv ose .json.',
    };
  }

  let rawB64 = String(params.fileBase64 || '').trim();
  if (!rawB64) {
    return { error: 'Skedari i ngarkuar është bosh.' };
  }

  const prefixMatch = rawB64.match(/^data:[^;]+;base64,(.*)$/i);
  if (prefixMatch) {
    rawB64 = prefixMatch[1];
  }

  const buffer = Buffer.from(rawB64, 'base64');
  if (!buffer || buffer.length === 0) {
    return { error: 'Skedari është bosh ose i dëmtuar.' };
  }
  if (buffer.length > MAX_KNOWLEDGE_UPLOAD_BYTES) {
    return { error: 'Skedari tejkalon limitin maksimal prej 8 MB.' };
  }

  if (ext !== '.pdf') {
    const text = sanitizeTextInput(buffer.toString('utf8'));
    if (!text) {
      return { error: 'Skedari nuk përmban tekst të lexueshëm.' };
    }
    return { text, safeFileName: baseName };
  }

  // Verify %PDF- header before passing to pdftotext
  if (buffer.length < 5 || buffer.subarray(0, 5).toString('ascii') !== '%PDF-') {
    return { error: 'Skedari PDF nuk ka nënshkrim të vlefshëm (%PDF-).' };
  }

  const tmpPath = path.join(os.tmpdir(), `sia-pdf-${randomUUID()}.pdf`);
  try {
    await fs.writeFile(tmpPath, buffer);
    // Invoke poppler `pdftotext` via execFile (no shell interpolation) on a temp file bounded by timeout
    const { stdout } = await execFileAsync('pdftotext', ['-layout', '-enc', 'UTF-8', tmpPath, '-'], {
      maxBuffer: 10 * 1024 * 1024,
      timeout: 15_000,
    });
    const extracted = sanitizeTextInput(stdout.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n'));
    if (!extracted) {
      return {
        error:
          'PDF-ja nuk përmban tekst të nxjerrshëm (mund të jetë skanim/foto). Kopjoni tekstin manualisht ose përdorni një PDF me tekst.',
      };
    }
    return { text: extracted, safeFileName: baseName };
  } catch (err: any) {
    const code = err?.code;
    if (code === 'ENOENT') {
      return {
        error:
          'Vegla `pdftotext` mungon në këtë mjedis lokal (brenda Docker-it është e instaluar automatikisht).',
      };
    }
    return {
      error: `Dështoi leximi i PDF-së: ${err?.message || 'gabim i panjohur'}`,
    };
  } finally {
    await fs.unlink(tmpPath).catch(() => null);
  }
}
