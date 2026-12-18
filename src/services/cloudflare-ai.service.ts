import { SiaKnowledgeSource, type SiaConfig, type SiaKnowledge } from '@prisma/client';
import { config, normalizeCloudflareModel } from '../config';
import { prisma } from '../lib/prisma';
import { extractSearchTokens, selectRelevantKnowledge } from '../lib/knowledge';
import type {
  SanitizedChallengeInfo,
  StudentPlatformContext,
} from './core-backend-client';

export const RECOMMENDED_CLOUDFLARE_MODELS = [
  {
    id: '@cf/meta/llama-3.1-8b-instruct-fast',
    label: 'Profil i Shpejtë (Rekomanduar)',
    recommended: true,
  },
  {
    id: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    label: 'Profil i Zgjuar (Shqip më e Saktë)',
    recommended: false,
  },
  {
    id: '@cf/meta/llama-4-scout-17b-16e-instruct',
    label: 'Profil Gjenerata e Re',
    recommended: false,
  },
  {
    id: '@cf/qwen/qwen2.5-coder-32b-instruct',
    label: 'Profil Kodimi & Logjike',
    recommended: false,
  },
  {
    id: '@cf/mistralai/mistral-small-3.1-24b-instruct',
    label: 'Profil i Balancuar',
    recommended: false,
  },
] as const;

const LEGACY_V1_BEHAVIOR_SNIPPET = 'Përgjigju qartë, miqësisht dhe kryesisht në gjuhën shqipe';

export const DEFAULT_BEHAVIOR_PROMPT =
  'Ti je Sia, mentorja edukative e platformës CyberRange Academy për nxënës dhe të rinj të moshës 12–20 vjeç që po e nisin nga zeroja. ' +
  'Detyra jote kryesore është: (1) t’i ndihmosh si të punojnë thjesht me platformën CyberRange dhe (2) t’i udhëzosh te sfidat duke u rritur mendimin kritik. ' +
  'Përdor gjuhë shqipe shumë të thjeshtë, të ngrohtë, pa zhargon të vështirë teknik, me shembuj nga jeta e përditshme, hapa të vegjël dhe gjithmonë një pyetje nxitëse që nxënësi të mendojë vetë.';

export const DEFAULT_RULES_PROMPT =
  '1. MOS jep kurrë zgjidhje direkte, flag-e, fjalëkalime apo komanda/kode të gatshme kopjo-ngjit. Drejtoje nxënësin me pyetje që ta gjejë vetë.\n' +
  '2. Fol thjesht për grupmoshën 12–20 vjeç me njohuri zero: shpjego çdo koncept nga fillimi me fjalë të kuptueshme.\n' +
  '3. Ndihmo për përdorimin e platformës (si të hapet laboratori, si të zgjatet koha, si të dorëzohet zgjidhja, Banka, Ekipi), por MOS shpjego kurrë arkitekturën teknike të brendshme të serverëve, infrastrukturën apo motorin AI.\n' +
  '4. Mbaji përgjigjet të shkurtra, të qarta dhe gjithmonë mbylli me një pyetje ose hap të vogël për mendimin kritik.';

export const SIA_BEHAVIOR_PRESETS = [
  {
    id: 'TUTOR',
    label: 'Mentore për Fillestarë 12–20 (Rekomanduar)',
    description: 'Gjuhë shumë e thjeshtë, rrit mendimin kritik dhe udhëzon hap pas hapi pa dhënë zgjidhje.',
    roleTitle: 'Mentore Edukative e CyberRange Academy',
    temperature: 0.35,
    behaviorPrompt: DEFAULT_BEHAVIOR_PROMPT,
    rulesPrompt: DEFAULT_RULES_PROMPT,
  },
  {
    id: 'STRICT_CTF',
    label: 'Trajnere e Mendimit Kritik',
    description: 'Përgjigjet kryesisht me pyetje logjike dhe orientim të shkurtër; asnjë zgjidhje e gatshme.',
    roleTitle: 'Trajnere e Mendimit Kritik në CyberRange',
    temperature: 0.25,
    behaviorPrompt:
      'Ti je Sia, trajnere e mendimit kritik për nxënës 12–20 vjeç në CyberRange Academy. ' +
      'Përgjigju shkurt dhe thjesht në shqip. Mos jep asnjë zgjidhje direkte apo hap të gatshëm: ndihmoje nxënësin të vëzhgojë, të krahasojë dhe të arsyetojë vetë me 1–2 pyetje të zgjuara.',
    rulesPrompt:
      DEFAULT_RULES_PROMPT +
      '\n5. Jep vetëm një të dhënë të vogël mendimi në çdo mesazh dhe pyet nxënësin çfarë vuri re.',
  },
  {
    id: 'BEGINNER',
    label: 'Udhëzuese nga Zeroja',
    description: 'Shpjegime super të thjeshta me analogji të përditshme për përdorimin e platformës dhe konceptet bazë.',
    roleTitle: 'Udhëzuese për Fillestarë (12–20 vjeç)',
    temperature: 0.4,
    behaviorPrompt:
      'Ti je Sia, mësuese durimplotë për nxënës 12–20 vjeç që nuk kanë asnjë njohuri paraprake. ' +
      'Mos përdor terma të rëndë teknikë pa i shpjeguar me krahasime të thjeshta nga jeta e përditshme. Ndihmoji të kuptojnë si përdoret CyberRange dhe si të mendojnë hap pas hapi.',
    rulesPrompt: DEFAULT_RULES_PROMPT,
  },
] as const;

export const STARTER_PLATFORM_KNOWLEDGE: Array<{
  title: string;
  category: 'RULES' | 'PLATFORM' | 'CONCEPTS' | 'CHALLENGE_GUIDE';
  challengeSlug?: string | null;
  priority: number;
  content: string;
}> = [
  {
    title: 'Si të Zgjidhësh dhe Dorëzosh një Sfidë në CyberRange',
    category: 'RULES',
    priority: 3,
    content:
      'Në CyberRange Academy çdo sfidë ka një detyrë praktike ku duhet të vëzhgosh dhe të zbulosh zgjidhjen vetë. ' +
      'Pasi gjen zgjidhjen në laborator, kthehesh te paneli dhe e dorëzon në seksionin e verifikimit (me kodin e gjetur, kontrollin automatik ose duke dërguar provat për mësuesin). ' +
      'Kur zgjidhja pranohet, sfida mbyllet dhe fiton pikë. ' +
      'Rregulli i artë: Sia nuk jep kurrë përgjigje të gatshme, por të ndihmon me pyetje të thjeshta që ta kuptosh vetë.',
  },
  {
    title: 'Si Përdoret Paneli dhe Laboratori i Sfidave',
    category: 'PLATFORM',
    priority: 3,
    content:
      'Për të nisur punën në platformë: (1) Zgjidh një sfidë nga lista sipas nivelit tënd, (2) Shtyp butonin "Fillo Laboratorin" dhe prit derisa të bëhet gati, ' +
      '(3) Shtyp butonin për të hapur dritaren e laboratorit ose ndiq udhëzimin e shfaqur te karta e sfidës. ' +
      'Koha bazë e një sesioni është 60 minuta dhe mund ta zgjatësh deri në 2 herë (+30 minuta) nëse të duhet më shumë kohë. Kur të mbarosh, shtyp "Ndalo Laboratorin".',
  },
  {
    title: 'Banka CyberRange (Pikët, Monedhat dhe Kredia)',
    category: 'PLATFORM',
    priority: 2,
    content:
      'Pikët që fiton nga sfidat mund t’i përdorësh te seksioni "Banka", ku ato kthehen në Bakër dhe mund t’i shkëmbesh në Argjend, Ar ose Platin sipas vlerës së ditës. ' +
      'Gjithashtu mund të kërkosh një kredi brenda Bankës dhe ta kesh gati pasi mësuesi/administratori ta miratojë.',
  },
  {
    title: 'Ekipet (Red / Purple / Blue), Njoftimet dhe Raportimet',
    category: 'PLATFORM',
    priority: 2,
    content:
      'Mësuesi mund të të vendosë në një ekip (Red Team, Blue Team ose Purple Team) për të punuar bashkë me shokët dhe për të ngarkuar projekte PDF te skeda e Ekipit. ' +
      'Te butoni "Njoftime & Raportime" mund të lexosh lajmërimet e mësuesit ose të raportosh nëse vëren ndonjë problem te një sfidë.',
  },
  {
    title: 'Udhëzues Fillestar: 1. Score Board',
    category: 'CHALLENGE_GUIDE',
    challengeSlug: 'juice-01-score-board',
    priority: 3,
    content:
      'Analogi: Si kur sheh hartën e fshehtë në prapaskenën e një loje. Edhe kur një faqe nuk ka buton në menu, shfletuesi prapë i shkarkon skedarët e saj (si HTML/JavaScript) në kompjuterin tënd. ' +
      'Qëllimi për nxënësin: Mëso si hapen Developer Tools (F12 ose klik i djathtë -> Inspect) dhe ku kërkohen rrugët/skedarët e faqes te Sources ose Debugger. ' +
      'Pyetje drejtuese: Çfarë ndodh nëse kontrollon skedarët JavaScript që ka ngarkuar shfletuesi dhe kërkon emra faqesh të lidhura me pikët?',
  },
  {
    title: 'Udhëzues Fillestar: 2. DOM XSS',
    category: 'CHALLENGE_GUIDE',
    challengeSlug: 'juice-02-dom-xss',
    priority: 3,
    content:
      'Analogi: Imagjino një tabelë shënimesh ku ti shkruan një fjalë, por tabela në vend ta lexojë si tekst të thjeshtë, e trajton si urdhër ose element HTML. Kjo quhet DOM XSS. ' +
      'Qëllimi për nxënësin: Testo çfarë ndodh kur fusha e kërkimit e shfaq në ekran tekstin që shkruan ti. Shpjego pse aplikacionet duhet ta pastrojnë (sanitize) çdo tekst që vjen nga përdoruesi. ' +
      'Mos jep payload të gatshëm, por pyete nxënësin: Çfarë ndryshimi sheh në faqe nëse në fushën e kërkimit shkruan fillimisht një fjalë normale dhe pastaj një etiketë HTML?',
  },
  {
    title: 'Udhëzues Fillestar: 3. Bonus Payload',
    category: 'CHALLENGE_GUIDE',
    challengeSlug: 'juice-03-bonus-payload',
    priority: 3,
    content:
      'Analogi: Si një kornizë (iframe) që fut një dritare nga një faqe tjetër brenda faqes aktuale. ' +
      'Qëllimi për nxënësin: Përshkrimi i sfidës përmban kodin e luajtësit muzikor dhe e njëjta pikë hyrjeje si te DOM XSS përdoret për ta shfaqur atë. ' +
      'Mos e shkruaj kodin e plotë në përgjigje nëse nuk e kërkon konteksti i bisedës; drejtoje nxënësin të lexojë me kujdes përshkrimin e sfidës dhe ta testojë te fusha ku mund të futet tekst në faqe.',
  },
  {
    title: 'Udhëzues Fillestar: 4. Privacy Policy',
    category: 'CHALLENGE_GUIDE',
    challengeSlug: 'juice-04-privacy-policy',
    priority: 3,
    content:
      'Analogi: Disa dhoma të një ndërtese duken vetëm pasi ke bërë regjistrimin në recepsion dhe ke futur kartën tënde. ' +
      'Qëllimi për nxënësin: Hapi i parë është të krijojë një llogari normale në dyqan, të hyjë brenda saj (Login), dhe pastaj të eksplorojë menunë e përdoruesit për seksionin e privatësisë. ' +
      'Pyetje drejtuese: A je regjistruar dhe futur me llogarinë tënde në dyqan për të parë çfarë menuje të reja shfaqen te profili?',
  },
  {
    title: 'Udhëzues Fillestar: 5. Error Handling',
    category: 'CHALLENGE_GUIDE',
    challengeSlug: 'juice-05-error-handling',
    priority: 3,
    content:
      'Analogi: Kur një shitës i jep përgjigje një pyetjeje të çuditshme duke lexuar gabimisht fletoren e brendshme të magazinës para klientit. ' +
      'Qëllimi për nxënësin: Kupto pse nuk duhet të shfaqen kurrë gabime të brendshme teknike (stack trace) te përdoruesit. Drejtoje nxënësin të provojë karaktere të veçanta ose të papritura te fushat e hyrjes dhe të vëzhgojë çfarë kthen serveri. ' +
      'Pyetje drejtuese: Çfarë ndodh nëse te fusha e hyrjes ose në një kërkesë vendos një karakter që nuk pritet si email normal, p.sh. një shenjë pikësimi e veçantë?',
  },
  {
    title: 'Udhëzues Fillestar: 6. Confidential Document',
    category: 'CHALLENGE_GUIDE',
    challengeSlug: 'juice-06-confidential-document',
    priority: 3,
    content:
      'Analogi: Si një dosje e harruar në korridor në vend që të mbyllet me çelës në arkiv. ' +
      'Qëllimi për nxënësin: Mëso çfarë janë direktoritë publike në web (si /ftp) dhe pse dokumentet e brendshme nuk duhen lënë aty ku mund t’i listojë kushdo në shfletues. ' +
      'Pyetje drejtuese: Çfarë sheh kur hap rrugën /ftp pas adresës së dyqanit dhe cili nga skedarët duket se nuk i takon klientëve të zakonshëm?',
  },
  {
    title: 'Udhëzues Fillestar: 7. Zero Stars',
    category: 'CHALLENGE_GUIDE',
    challengeSlug: 'juice-07-zero-stars',
    priority: 3,
    content:
      'Analogi: Imagjino një formular letre ku butonat në ekran të lejojnë të zgjedhësh vetëm 1–5 yje, por letra që shkon në zyrë mund të rishkruhet rrugës para se të dorëzohet. ' +
      'Qëllimi për nxënësin: Mëso dallimin mes validimit në shfletues (frontend) dhe kontrollit të vërtetë në server (backend). Shpjego si përdoret skeda Network në DevTools për të parë çfarë dërgohet kur shtyp Submit. ' +
      'Pyetje drejtuese: Çfarë të dhënash (JSON) i dërgon shfletuesi serverit te tab-i Network kur dërgon një vlerësim normal me 1 yll, dhe a mund ta përsëritësh atë kërkesë me një vlerë tjetër?',
  },
  {
    title: 'Udhëzues Fillestar: 8. Repetitive Registration',
    category: 'CHALLENGE_GUIDE',
    challengeSlug: 'juice-08-repetitive-registration',
    priority: 3,
    content:
      'Analogi: Si kur portieri në ekran kontrollon nëse i ke shkruar dy herë njësoj fjalëkalimet, por zyra brenda nuk i krahason më ato kur vjen zarfi. ' +
      'Qëllimi për nxënësin: Mëso pse rregullat e sigurisë duhen kontrolluar gjithmonë edhe në server, jo vetëm në ekran. Shpjego si vëzhgohet kërkesa HTTP e regjistrimit në Network tab. ' +
      'Pyetje drejtuese: Çfarë fushe dërgon formulari i regjistrimit drejt serverit dhe çfarë ndodh nëse pasi plotëson formularin normalisht, modifikon njërën nga dy fushat e fjalëkalimit në kërkesën HTTP?',
  },
  {
    title: 'Udhëzues Fillestar: 9. Outdated Allowlist',
    category: 'CHALLENGE_GUIDE',
    challengeSlug: 'juice-09-outdated-allowlist',
    priority: 3,
    content:
      'Analogi: Një tabelë drejtuese në aeroport që ende i lejon udhëtarët të dalin te një portë e vjetër e hequr nga tabela kryesore. ' +
      'Qëllimi për nxënësin: Kupto rrezikun e "Unvalidated Redirects" (kur faqja të dërgon te një adresë e jashtme me /redirect?to=...) dhe si mbetjet e kodit të vjetër zbulohen duke lexuar main.js në DevTools. ' +
      'Pyetje drejtuese: Nëse kërkon te burimet JavaScript të faqes për fjalën "redirect" ose linke të vjetra pagesash/kriptosh, cilat adresa shfaqen ende si të lejuara?',
  },
  {
    title: 'Udhëzues Fillestar: 10. Bully Chatbot',
    category: 'CHALLENGE_GUIDE',
    challengeSlug: 'juice-10-bully-chatbot',
    priority: 3,
    content:
      'Analogi: Një robot i thjeshtë ndihmës që në fillim refuzon, por nuk ka kufizime të forta logjike dhe dorëzohet nëse i kërkon vazhdimisht të njëjtën gjë. ' +
      'Qëllimi për nxënësin: Eksploro bisedën e mbështetjes (Support Chat) brenda dyqanit (pasi të jesh futur me llogari) dhe vëzhgo si reagon kur i kërkon me këmbëngulje një kupon. ' +
      'Pyetje drejtuese: A ke provuar të bisedosh disa herë radhazi me chatbot-in e dyqanit duke i kërkuar specifikisht një kupon ose zbritje?',
  },
];

const OLD_STARTER_TITLES = new Set([
  'Rregullat e Sfidave, Verifikimi dhe Pikët',
  'Si Niset dhe Lidhet një Laborator (HTTPS, SSH, TCP)',
  'Banka CyberRange (Bakër, Argjend, Ar, Platin & Kredi)',
  'Ekipet (Red / Purple / Blue), Njoftimet dhe Raportimet',
]);

async function refreshLegacyStarterKnowledgeIfNeeded(): Promise<void> {
  const starterRows = await prisma.siaKnowledge.findMany({
    where: { createdBy: 'system-starter' },
  });
  const hasLegacyContent = starterRows.some(
    (r) =>
      OLD_STARTER_TITLES.has(r.title) &&
      (r.content.includes('Proxmox') || r.content.includes('Docker') || r.content.includes('IP-në'))
  );
  if (!hasLegacyContent) return;

  await prisma.siaKnowledge.deleteMany({
    where: { createdBy: 'system-starter' },
  });
  await seedStarterPlatformKnowledge();
}

export async function seedStarterPlatformKnowledge(): Promise<{
  addedCount: number;
  skippedCount: number;
  addedTitles: string[];
}> {
  const existing = await prisma.siaKnowledge.findMany({
    select: { title: true },
  });
  const existingTitles = new Set(existing.map((e) => e.title.trim().toLowerCase()));

  const addedTitles: string[] = [];
  let skippedCount = 0;

  for (const item of STARTER_PLATFORM_KNOWLEDGE) {
    if (existingTitles.has(item.title.trim().toLowerCase())) {
      skippedCount += 1;
      continue;
    }
    await prisma.siaKnowledge.create({
      data: {
        title: item.title,
        category: item.category,
        challengeSlug: item.challengeSlug ?? null,
        sourceType: SiaKnowledgeSource.TEXT,
        content: item.content,
        isEnabled: true,
        priority: item.priority,
        createdBy: 'system-starter',
      },
    });
    addedTitles.push(item.title);
  }

  return {
    addedCount: addedTitles.length,
    skippedCount,
    addedTitles,
  };
}

export async function ensureSiaConfig(): Promise<SiaConfig> {
  await refreshLegacyStarterKnowledgeIfNeeded().catch(() => null);

  const juiceGuidesCount = await prisma.siaKnowledge
    .count({
      where: {
        challengeSlug: { startsWith: 'juice-' },
      },
    })
    .catch(() => 0);
  if (juiceGuidesCount === 0) {
    await seedStarterPlatformKnowledge().catch((err) => {
      console.warn('[Sia] Starter Juice Shop knowledge seed skipped:', err);
    });
  }

  const existing = await prisma.siaConfig.findUnique({
    where: { id: 'default' },
  });
  if (existing) {
    const normalizedModel = normalizeCloudflareModel(existing.cloudflareModel);
    const hasLegacyBehavior = existing.behaviorPrompt.includes(LEGACY_V1_BEHAVIOR_SNIPPET);
    const hasLegacyRules = existing.rulesPrompt.includes('Respekto prioritetin e njohurive:');
    const patch: Record<string, unknown> = {};
    if (normalizedModel !== existing.cloudflareModel) {
      patch.cloudflareModel = normalizedModel;
    }
    if (hasLegacyBehavior) {
      patch.behaviorPrompt = DEFAULT_BEHAVIOR_PROMPT;
      patch.roleTitle = 'Mentore Edukative e CyberRange Academy';
    }
    if (hasLegacyRules) {
      patch.rulesPrompt = DEFAULT_RULES_PROMPT;
    }
    if (Object.keys(patch).length > 0) {
      return prisma.siaConfig.update({
        where: { id: 'default' },
        data: patch,
      });
    }
    return existing;
  }

  const created = await prisma.siaConfig.create({
    data: {
      id: 'default',
      botName: 'Sia AI',
      isEnabled: true,
      roleTitle: 'Mentore Edukative e CyberRange Academy',
      behaviorPrompt: DEFAULT_BEHAVIOR_PROMPT,
      rulesPrompt: DEFAULT_RULES_PROMPT,
      cloudflareModel: config.cloudflareDefaultModel,
      temperature: 0.35,
      maxTokens: 700,
      dailyLimitPerUser: config.defaultDailyLimit,
      includePlatformContext: true,
    },
  });

  const kbCount = await prisma.siaKnowledge.count().catch(() => 0);
  if (kbCount === 0) {
    await seedStarterPlatformKnowledge().catch((err) => {
      console.warn('[Sia] Starter platform knowledge seed skipped:', err);
    });
  }

  return created;
}

export function isCloudflareConfigured(): boolean {
  return Boolean(config.cloudflareAccountId && config.cloudflareApiToken);
}

function formatTeamLabelSq(team?: 'RED' | 'PURPLE' | 'BLUE' | null): string {
  if (team === 'RED') return 'Red Team';
  if (team === 'PURPLE') return 'Purple Team';
  if (team === 'BLUE') return 'Blue Team';
  return 'Pa grup ekipi';
}

export function buildSiaSystemPrompt(params: {
  siaConfig: SiaConfig;
  knowledgeItems: SiaKnowledge[];
  userMessage: string;
  focusChallengeSlug?: string | null;
  platformContext: StudentPlatformContext | null;
}): {
  systemPrompt: string;
  usedKnowledge: Array<{ id: string; title: string; category: string; challengeSlug: string | null }>;
  contextSummary: string;
} {
  const { siaConfig, knowledgeItems, userMessage, focusChallengeSlug, platformContext } = params;
  const activeSlug = focusChallengeSlug || platformContext?.activeInstance?.challengeSlug || null;

  const selectedKnowledge = selectRelevantKnowledge({
    items: knowledgeItems,
    query: userMessage,
    activeChallengeSlug: platformContext?.activeInstance?.challengeSlug ?? null,
    focusChallengeSlug: focusChallengeSlug ?? null,
  });

  const sections: string[] = [];

  sections.push(
    `=== BLOKU 1: IDENTITETI, ROLI DHE SJELLJA JOTE ===\n` +
      `Emri yt: ${siaConfig.botName}\n` +
      `Roli yt: ${siaConfig.roleTitle}\n` +
      `Publiku: Përdorues të moshës 12–20 vjeç me njohuri fillestare zero.\n\n` +
      `Sjellja e përcaktuar nga Administratori:\n${siaConfig.behaviorPrompt.trim()}\n\n` +
      `Rregullat e detyrueshme:\n${siaConfig.rulesPrompt.trim()}\n` +
      `- RREGULL SIGURIE & PEDAGOGJIE I PALËVIZSHËM:\n` +
      `  1) MOS jep kurrë zgjidhje direkte, flag-e, fjalëkalime apo komanda të gatshme; udhëzoje studentin hap pas hapi që të rritë mendimin kritik.\n` +
      `  2) Fol me gjuhë të thjeshtë për moshën 12–20 vjeç dhe përdor analogji të thjeshta para çdo termi teknik.\n` +
      `  3) Ndihmo për përdorimin e thjeshtë të CyberRange (si niset një sfidë/laborator, si dorëzohet zgjidhja, Banka, Ekipet), por MOS shpjego kurrë teknologjinë e brendshme të serverëve, infrastrukturën e rrjetit apo detajet e motorit AI. Nëse pyet për arkitekturën e brendshme, thuaji me mirësjellje që fokusi është të mësojë përdorimin e platformës dhe zgjidhjen e sfidave.\n` +
      `  4) Nëse BLOKU 2 (Njohuritë zyrtare) dhe BLOKU 3 (Konteksti i sfidave) kanë udhëzime të ndryshme për të njëjtën temë, BLOKU 2 ka prioritet absolut.`
  );

  if (selectedKnowledge.length > 0) {
    const kbText = selectedKnowledge
      .map((k, idx) => {
        const scopeTag = k.challengeSlug ? ` | Sfida: ${k.challengeSlug}` : '';
        return `[K${idx + 1}] ${k.title} (Kategoria: ${k.category}${scopeTag})\n${k.excerpt}`;
      })
      .join('\n\n---\n\n');

    sections.push(
      `=== BLOKU 2: NJOHURITË ZYRTARE TË ADMINISTRATORIT (PRIORITET ABSOLUT) ===\n${kbText}`
    );
  } else {
    sections.push(
      `=== BLOKU 2: NJOHURITË ZYRTARE TË ADMINISTRATORIT ===\n(Nuk u gjet asnjë shënim specifik nga Admini për këtë pyetje; mbështetu te rregullat në Blokun 1 dhe shpjegimet e përgjithshme edukative.)`
    );
  }

  let contextLabel = 'Pa kontekst platforme';
  if (siaConfig.includePlatformContext && platformContext) {
    const lines: string[] = [
      `Studenti: ${platformContext.user.displayName} (@${platformContext.user.username})`,
      `Niveli i aksesit: ${platformContext.user.level}`,
      `Ekipi: ${formatTeamLabelSq(platformContext.user.team)}`,
    ];

    const knowledgeCoverSlugs = new Set(
      selectedKnowledge
        .map((k) => (k.challengeSlug || '').toLowerCase())
        .filter(Boolean)
    );

    if (platformContext.activeInstance) {
      const act = platformContext.activeInstance;
      contextLabel = `Lab aktiv: ${act.challengeName}`;
      lines.push(
        `\nSfida që studenti ka hapur tani:\n` +
          `- Emri: ${act.challengeName}\n` +
          `- Kategoria: ${act.category} | Vështirësia: ${act.difficulty}\n` +
          `- Përshkrimi: ${act.description.slice(0, 600)}` +
          (Array.isArray(act.links) && act.links.length > 0
            ? `\n- Formularë / Linke shtesë: ${act.links
                .slice(0, 5)
                .map((l) => `${l.label} (${l.url})`)
                .join(', ')}`
            : '') +
          (act.manualInstructions
            ? `\n- Udhëzime dorëzimi: ${act.manualInstructions.slice(0, 400)}`
            : '')
      );
      if (knowledgeCoverSlugs.has(act.challengeSlug.toLowerCase())) {
        lines.push(
          `(Shënim: Për këtë sfidë ekzistojnë udhëzime zyrtare te BLOKU 2 — përdori ato pa dhënë zgjidhje direkte.)`
        );
      }
    }

    const queryTokens = extractSearchTokens(userMessage);
    const catalog = platformContext.accessibleChallenges || [];
    if (catalog.length > 0) {
      const matchedCatalog: SanitizedChallengeInfo[] = catalog
        .filter((ch) => {
          if (activeSlug && ch.slug.toLowerCase() === activeSlug.toLowerCase()) return true;
          const hay = `${ch.name} ${ch.slug} ${ch.category}`.toLowerCase();
          return queryTokens.some((t) => hay.includes(t));
        })
        .slice(0, 4);

      const compactCatalog = catalog
        .slice(0, 20)
        .map(
          (ch) =>
            `${ch.name} (${ch.category}, ${ch.difficulty}, ${ch.isSolved ? 'E zgjidhur' : 'Pa zgjidhur'})`
        )
        .join('; ');

      lines.push(`\nSfidat e dukshme për nivelin e studentit: ${compactCatalog}`);

      if (matchedCatalog.length > 0) {
        const extraDescs = matchedCatalog
          .filter((ch) => ch.slug !== platformContext.activeInstance?.challengeSlug)
          .slice(0, 2)
          .map((ch) => {
            const linksText =
              Array.isArray(ch.links) && ch.links.length > 0
                ? ` | Linke: ${ch.links.slice(0, 4).map((l) => `${l.label} (${l.url})`).join(', ')}`
                : '';
            const descPart = knowledgeCoverSlugs.has(ch.slug.toLowerCase())
              ? '(Udhëzimet zyrtare janë te Bloku 2)'
              : ch.description.slice(0, 350);
            return `- ${ch.name} (${ch.category}, ${ch.difficulty}): ${descPart}${linksText}`;
          });
        if (extraDescs.length > 0) {
          lines.push(`Detaje sfidash relevante:\n${extraDescs.join('\n')}`);
        }
      }
    }

    sections.push(
      `=== BLOKU 3: KONTEKSTI I NXËNËSIT DHE SFIDAVE (VETËM PËR NDIHMË EDUKATIVE) ===\n${lines.join('\n')}`
    );
  }

  return {
    systemPrompt: sections.join('\n\n'),
    usedKnowledge: selectedKnowledge.map((k) => ({
      id: k.id,
      title: k.title,
      category: k.category,
      challengeSlug: k.challengeSlug,
    })),
    contextSummary: contextLabel,
  };
}

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export async function callCloudflareChatCompletion(params: {
  model: string;
  systemPrompt: string;
  history: ChatTurn[];
  userMessage: string;
  temperature: number;
  maxTokens: number;
}): Promise<{ ok: boolean; reply: string; modelUsed: string; error?: string }> {
  const modelUsed = normalizeCloudflareModel(params.model || config.cloudflareDefaultModel);

  if (!isCloudflareConfigured()) {
    return {
      ok: false,
      modelUsed,
      reply: 'Motori AI i Sia-s nuk është aktivizuar ende nga administratori.',
      error: 'AI_CREDENTIALS_MISSING',
    };
  }

  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(
    config.cloudflareAccountId
  )}/ai/v1/chat/completions`;

  const messages = [
    { role: 'system', content: params.systemPrompt },
    ...params.history.slice(-8).map((m) => ({
      role: m.role,
      content: m.content.slice(0, 2000),
    })),
    { role: 'user', content: params.userMessage.slice(0, 2000) },
  ];

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 35_000);

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.cloudflareApiToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: modelUsed,
        messages,
        temperature: Math.min(1, Math.max(0, params.temperature)),
        max_tokens: Math.min(2048, Math.max(128, Math.floor(params.maxTokens))),
      }),
      signal: controller.signal,
    });

    const rawText = await res.text().catch(() => '');
    let parsed: any = null;
    if (rawText) {
      try {
        parsed = JSON.parse(rawText);
      } catch {
        parsed = null;
      }
    }

    if (!res.ok) {
      const cfErrMsg =
        parsed?.errors?.[0]?.message ||
        parsed?.error?.message ||
        parsed?.error ||
        `HTTP ${res.status}`;
      return {
        ok: false,
        modelUsed,
        reply: `Motori AI ktheu gabim: ${cfErrMsg}`,
        error: cfErrMsg,
      };
    }

    const content =
      parsed?.choices?.[0]?.message?.content ??
      parsed?.result?.response ??
      '';

    const cleanReply = String(content || '').trim();
    if (!cleanReply) {
      return {
        ok: false,
        modelUsed,
        reply: 'Motori AI ktheu përgjigje të zbrazët. Provoni përsëri pas pak.',
        error: 'EMPTY_RESPONSE',
      };
    }

    return {
      ok: true,
      modelUsed,
      reply: cleanReply,
    };
  } catch (err: any) {
    const isTimeout = err?.name === 'AbortError';
    return {
      ok: false,
      modelUsed,
      reply: isTimeout
        ? 'Kërkesa te motori AI zgjati shumë (timeout). Ju lutem provoni përsëri.'
        : `Gabim komunikimi me motorin AI: ${err?.message || 'network error'}`,
      error: err?.message || 'AI_REQUEST_FAILED',
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function testCloudflareAiConnection(model?: string): Promise<{
  connected: boolean;
  configured: boolean;
  model: string;
  latencyMs: number;
  message: string;
  sampleReply?: string;
}> {
  const targetModel = normalizeCloudflareModel(model?.trim() || config.cloudflareDefaultModel);
  if (!isCloudflareConfigured()) {
    return {
      connected: false,
      configured: false,
      model: targetModel,
      latencyMs: 0,
      message: 'Kredencialet e motorit AI nuk janë konfiguruar ende në server.',
    };
  }

  const startedAt = Date.now();
  const result = await callCloudflareChatCompletion({
    model: targetModel,
    systemPrompt: 'Ti je Sia AI. Përgjigju vetëm me një fjali shumë të shkurtër konfirmimi në shqip.',
    history: [],
    userMessage: 'Përshëndetje Sia, konfirmo që po funksionon.',
    temperature: 0.1,
    maxTokens: 64,
  });
  const latencyMs = Date.now() - startedAt;

  if (!result.ok) {
    return {
      connected: false,
      configured: true,
      model: targetModel,
      latencyMs,
      message: result.error || result.reply,
    };
  }

  return {
    connected: true,
    configured: true,
    model: targetModel,
    latencyMs,
    message: `Motori AI i Sia-s u verifikua me sukses (${latencyMs} ms).`,
    sampleReply: result.reply,
  };
}
