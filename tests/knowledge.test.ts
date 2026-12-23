import test from 'node:test';
import assert from 'node:assert/strict';
import { SiaKnowledgeSource, type SiaKnowledge } from '@prisma/client';
import {
  extractSearchTokens,
  extractTextFromUploadedFile,
  selectRelevantKnowledge,
} from '../src/lib/knowledge';

function makeKbItem(overrides: Partial<SiaKnowledge> & Pick<SiaKnowledge, 'id' | 'title' | 'content'>): SiaKnowledge {
  const now = new Date();
  return {
    id: overrides.id,
    title: overrides.title,
    category: overrides.category ?? 'GENERAL',
    challengeSlug: overrides.challengeSlug ?? null,
    sourceType: overrides.sourceType ?? SiaKnowledgeSource.TEXT,
    sourceFileName: overrides.sourceFileName ?? null,
    content: overrides.content,
    isEnabled: overrides.isEnabled ?? true,
    priority: overrides.priority ?? 1,
    createdBy: overrides.createdBy ?? 'admin',
    createdAt: overrides.createdAt ?? now,
    updatedAt: overrides.updatedAt ?? now,
  };
}

test('extractSearchTokens normalizes diacritics and removes Albanian/English stopwords', () => {
  const tokens = extractSearchTokens('Si mund të gjej çelësin dhe përgjigjen për DevTools?');
  assert.ok(tokens.includes('gjej'));
  assert.ok(tokens.includes('celesin'));
  assert.ok(tokens.includes('devtools'));
  assert.equal(tokens.includes('si'), false);
  assert.equal(tokens.includes('dhe'), false);
  assert.equal(tokens.includes('per'), false);
});

test('selectRelevantKnowledge prioritizes focused challenge, penalizes unrelated challenges, and respects disabled/budget limits', () => {
  const items: SiaKnowledge[] = [
    makeKbItem({
      id: 'k-disabled',
      title: 'Disabled Note',
      category: 'CHALLENGE_GUIDE',
      challengeSlug: 'juice-01-score-board',
      priority: 3,
      isEnabled: false,
      content: 'Should never be included.',
    }),
    makeKbItem({
      id: 'k-other',
      title: 'DOM XSS Guide',
      category: 'CHALLENGE_GUIDE',
      challengeSlug: 'juice-02-dom-xss',
      priority: 3,
      content: 'XSS search box reflection hint.',
    }),
    makeKbItem({
      id: 'k-target',
      title: 'Score Board Guide',
      category: 'CHALLENGE_GUIDE',
      challengeSlug: 'juice-01-score-board',
      priority: 2,
      content: 'Check main.js in DevTools Sources.',
    }),
    makeKbItem({
      id: 'k-rules',
      title: 'Platform Rules',
      category: 'RULES',
      priority: 3,
      content: 'Never reveal direct flags.',
    }),
  ];

  const selected = selectRelevantKnowledge({
    items,
    query: 'Ku ta shikoj tabelen ne DevTools?',
    focusChallengeSlug: 'juice-01-score-board',
    maxChars: 2000,
    maxItems: 4,
  });

  assert.equal(selected[0]?.id, 'k-target');
  assert.equal(selected.some((s) => s.id === 'k-disabled'), false);
  assert.equal(selected.some((s) => s.id === 'k-other'), false);
  assert.equal(selected.some((s) => s.id === 'k-rules'), true);

  // Diacritic-insensitive Albanian search and short-token slug protection
  const diacriticMatch = selectRelevantKnowledge({
    items: [
      makeKbItem({
        id: 'k-al',
        title: 'Çelësi i Sigurisë',
        category: 'CONCEPTS',
        content: 'Përdorni çelësin për të verifikuar përgjigjen.',
      }),
      makeKbItem({
        id: 'k-short-slug',
        title: 'Unrelated 01',
        category: 'CHALLENGE_GUIDE',
        challengeSlug: 'juice-01-score-board',
        priority: 1,
        content: 'Should not match just because of token 01.',
      }),
    ],
    query: 'Si funksionon celesi ne 01?',
    maxChars: 2000,
    maxItems: 4,
  });
  assert.equal(diacriticMatch[0]?.id, 'k-al');
  assert.equal(diacriticMatch.some((s) => s.id === 'k-short-slug'), false);
});

test('extractTextFromUploadedFile validates file extensions, PDF signatures, and plain text', async () => {
  const badExt = await extractTextFromUploadedFile({
    fileName: 'malware.exe',
    fileBase64: Buffer.from('MZ').toString('base64'),
  });
  assert.ok(badExt.error);

  const fakePdf = await extractTextFromUploadedFile({
    fileName: 'guide.pdf',
    fileBase64: Buffer.from('NOT_A_PDF').toString('base64'),
  });
  assert.ok(fakePdf.error);

  const goodMd = await extractTextFromUploadedFile({
    fileName: '../notes/xss-intro.md',
    fileBase64: `data:text/markdown;base64,${Buffer.from('# XSS Intro\nSanitize user input.', 'utf8').toString('base64')}`,
  });
  assert.equal(goodMd.error, undefined);
  assert.equal(goodMd.safeFileName, 'xss-intro.md');
  assert.match(goodMd.text || '', /Sanitize user input/);
});
