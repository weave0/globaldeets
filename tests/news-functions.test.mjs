import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';

// Cloudflare Pages Functions are ESM even though the repository's Node tooling is CommonJS.
// Mirror only the Functions under test into an isolated ESM temp tree so contract testing does
// not require a package.json inside the production Functions artifact.
const fixtureRoot = mkdtempSync(join(tmpdir(), 'globaldeets-functions-'));
const fixtureFunctions = join(fixtureRoot, 'functions');
const fixtureNews = join(fixtureFunctions, 'api', 'news.js');
const fixtureHealth = join(fixtureFunctions, 'api', 'news', 'health.js');
const fixtureAdmission = join(fixtureFunctions, 'lib', 'news-source-admission.js');
mkdirSync(dirname(fixtureHealth), { recursive: true });
mkdirSync(dirname(fixtureAdmission), { recursive: true });
writeFileSync(join(fixtureFunctions, 'package.json'), '{"type":"module"}\n');
copyFileSync(fileURLToPath(new URL('../functions/api/news.js', import.meta.url)), fixtureNews);
copyFileSync(fileURLToPath(new URL('../functions/api/news/health.js', import.meta.url)), fixtureHealth);
copyFileSync(
  fileURLToPath(new URL('../functions/lib/news-source-admission.js', import.meta.url)),
  fixtureAdmission
);
copyFileSync(
  fileURLToPath(new URL('../functions/lib/story-membership.js', import.meta.url)),
  join(fixtureFunctions, 'lib', 'story-membership.js')
);

copyFileSync(
  fileURLToPath(new URL('../functions/lib/article-origin-trace.js', import.meta.url)),
  join(fixtureFunctions, 'lib', 'article-origin-trace.js')
);

const newsModule = await import(pathToFileURL(fixtureNews).href);
const healthModule = await import(pathToFileURL(fixtureHealth).href);
const admissionModule = await import(pathToFileURL(fixtureAdmission).href);
const {
  CACHE_KEY_PREFIX,
  DISPLAY_POLICY_VERSION,
  SOURCES,
  SOURCE_FINGERPRINT,
  SOURCE_HEALTH_KEY,
  applyAdmissionPolicy,
  getFeedCacheIdentity,
  getSourceFingerprint,
  onRequestGet: getNews,
  translateNonEnglish,
} = newsModule;
const { onRequestGet: getNewsHealth } = healthModule;
const { ADMISSION_FINGERPRINT, ALLOWED_USE_STATUSES, evaluateItemUse } = admissionModule;
const CACHE_KEY = getFeedCacheIdentity(ADMISSION_FINGERPRINT).cacheKey;

function makeKv(initial = new Map()) {
  const data = new Map(initial);
  const puts = [];
  return {
    data,
    puts,
    async get(key) {
      return data.get(key) ?? null;
    },
    async put(key, value, options) {
      puts.push({ key, value: JSON.parse(value), options });
      data.set(key, JSON.parse(value));
    },
  };
}

function request(path = '/api/news') {
  return new Request(`https://globaldeets.com${path}`, {
    headers: { Origin: 'https://globaldeets.com' },
  });
}

function rssResponse(url = 'https://example.com/feed') {
  return new Response(
    `<rss><channel><item><title>Story ${String(url)}</title><link>https://example.com/story</link><description>Summary</description><pubDate>Wed, 02 Sep 2026 00:00:00 GMT</pubDate></item></channel></rss>`,
    { status: 200, headers: { 'content-type': 'application/rss+xml' } }
  );
}

function captureErrors(t) {
  const original = console.error;
  const entries = [];
  console.error = value => entries.push(String(value));
  t.after(() => {
    console.error = original;
  });
  return entries;
}

function rawStory(source, overrides = {}) {
  return {
    id: `${source.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-1`,
    headline: `${source} headline`,
    summary: `${source} publisher summary`,
    source,
    sourceUrl: 'https://example.com/story',
    published: '2026-09-02T00:00:00.000Z',
    region: 'global',
    lang: 'en',
    translated: false,
    originalLang: 'en',
    ...overrides,
  };
}

const story = {
  ...rawStory('Minnesota Reformer', { region: 'americas' }),
  sourceId: 'minnesota-reformer',
  allowedUseStatus: 'verified-public-use',
  displayMode: 'current-use',
};

test('diverse selection prevents one prolific publisher from owning the World Desk', async () => {
  const latest = Date.parse('2026-09-02T12:00:00.000Z');
  const prolific = Array.from({ length: 16 }, (_, i) =>
    rawStory('ABC Australia', {
      id: 'abc-' + i, sourceId: 'abc-australia', region: 'pacific',
      published: new Date(latest - i * 1000).toISOString(),
    })
  );
  const varied = [
    ['BBC World', 'bbc-world', 'global'],
    ['DW', 'dw', 'europe'],
    ['NPR', 'npr', 'americas'],
    ['CNA', 'cna', 'asia'],
    ['Premium Times', 'premium-times', 'africa'],
    ['Guardian', 'guardian', 'global'],
  ].map(([source, sourceId, region], i) => rawStory(source, {
    id: 'other-' + i, sourceId, region,
    published: new Date(latest - (i + 1) * 20000).toISOString(),
  }));
  const input = [...prolific, ...varied].sort((a, b) => Date.parse(b.published) - Date.parse(a.published));
  const before = JSON.stringify(input);
  const kv = makeKv(new Map([[CACHE_KEY, input]]));

  const newest = await (await getNews({
    env: { NEWS_CACHE: kv }, request: request('/api/news?limit=8'),
  })).json();
  assert.equal(newest.selection.mode, 'chronological');
  assert.ok(newest.items.every(item => item.sourceId === 'abc-australia'));

  const mixed = await (await getNews({
    env: { NEWS_CACHE: kv }, request: request('/api/news?limit=8&mode=diverse'),
  })).json();
  assert.equal(mixed.selection.mode, 'diverse');
  assert.equal(mixed.selection.policyVersion, newsModule.NEWS_SELECTION_POLICY_VERSION);
  assert.equal(mixed.selection.freshnessWindowHours, 36);
  assert.match(mixed.selection.explanation, /not event location/i);
  assert.equal(mixed.total, input.length);
  assert.ok(new Set(mixed.items.slice(0, 6).map(item => item.sourceId)).size >= 5);
  assert.ok(new Set(mixed.items.slice(0, 6).map(item => item.region)).size >= 5);
  assert.deepEqual(mixed.items.map(item => item.id), newsModule.orderNewsForDisplay(input, 'diverse').slice(0, 8).map(item => item.id));

  const next = await (await getNews({
    env: { NEWS_CACHE: kv }, request: request('/api/news?limit=8&offset=8&mode=diverse'),
  })).json();
  assert.equal(next.total, input.length);
  const combined = [...mixed.items, ...next.items].map(item => item.id);
  assert.equal(new Set(combined).size, 16, 'diverse pagination must never repeat an article');
  assert.deepEqual(combined, newsModule.orderNewsForDisplay(input, 'diverse').slice(0, 16).map(item => item.id));
  assert.equal(JSON.stringify(input), before, 'selection must not mutate the governed KV snapshot');
});

test('diversity never elevates out-of-window stories ahead of fresher reporting', () => {
  const top = '2026-09-02T12:00:00.000Z';
  const items = [
    rawStory('ABC Australia', { id: 'a1', sourceId: 'abc', region: 'pacific', published: top }),
    rawStory('ABC Australia', { id: 'a2', sourceId: 'abc', region: 'pacific', published: '2026-09-02T11:00:00.000Z' }),
    rawStory('DW', { id: 'e1', sourceId: 'dw', region: 'europe', published: '2026-09-02T10:00:00.000Z' }),
    rawStory('NPR', { id: 'old', sourceId: 'npr', region: 'americas', published: '2026-08-30T08:00:00.000Z' }),
  ];
  const selected = newsModule.orderNewsForDisplay(items, 'diverse');
  assert.deepEqual(selected.map(item => item.id), ['a1', 'e1', 'a2', 'old']);
  assert.deepEqual(newsModule.orderNewsForDisplay(items), items, 'default stays chronological');
  assert.deepEqual(newsModule.orderNewsForDisplay([], 'diverse'), []);
});

test('publisher-diverse order is stable across input permutations, missing dates and same-time ties', () => {
  const tie = '2026-09-02T12:00:00.000Z';
  const list = [
    rawStory('ABC Australia', { id: 'z', sourceId: 'abc', region: 'pacific', published: tie }),
    rawStory('ABC Australia', { id: 'a', sourceId: 'abc', region: 'pacific', published: tie }),
    rawStory('DW', { id: 'e', sourceId: 'dw', region: 'europe', published: tie }),
    rawStory('Guardian', { id: 'g', sourceId: 'guardian', region: 'global', published: tie }),
    rawStory('Unknown', { id: 'unknown', region: 'unassigned', published: '' }),
  ];
  const a = newsModule.orderNewsForDisplay(list, 'diverse').map(item => item.id);
  const b = newsModule.orderNewsForDisplay([...list].reverse(), 'diverse').map(item => item.id);
  assert.deepEqual(a, b);
  assert.equal(a.at(-1), 'unknown');
  assert.deepEqual([...a].sort(), list.map(item => item.id).sort(), 'no invented or dropped items');
});

test('explicit unknown selection mode fails back to chronological, and regional feed filtering survives', async () => {
  const regional = [
    rawStory('DW', { id: 'e', sourceId: 'dw', region: 'europe', published: '2026-09-02T12:00:00.000Z' }),
    rawStory('ABC Australia', { id: 'p', sourceId: 'abc', region: 'pacific', published: '2026-09-02T11:00:00.000Z' }),
    rawStory('BBC World', { id: 'g', sourceId: 'bbc', region: 'global', published: '2026-09-02T10:00:00.000Z' }),
  ];
  const env = { NEWS_CACHE: makeKv(new Map([[CACHE_KEY, regional]])) };
  const unknown = await (await getNews({ env, request: request('/api/news?mode=unreviewed') })).json();
  assert.equal(unknown.selection.mode, 'chronological');
  assert.deepEqual(unknown.items.map(item => item.id), ['e', 'p', 'g']);
  const europe = await (await getNews({ env, request: request('/api/news?region=europe&mode=diverse') })).json();
  assert.deepEqual(europe.items.map(item => item.id), ['e']);
  assert.equal(europe.total, 1);
  assert.match(europe.selection.scope, /only publishers assigned to europe/);
  const pacific = await (await getNews({ env, request: request('/api/news?region=pacific&mode=diverse') })).json();
  assert.deepEqual(pacific.items.map(item => item.id), ['p']);
  const asia = await (await getNews({ env, request: request('/api/news?region=asia') })).json();
  assert.equal(asia.total, 0, 'unrelated globally-routed items must not pad an empty regional feed');
  assert.equal(unknown.selection.scope, 'all publisher feed regions');
});

test('source and admission fingerprints deterministically version the feed cache', () => {
  assert.equal(getSourceFingerprint(SOURCES), SOURCE_FINGERPRINT);
  assert.equal(getSourceFingerprint(SOURCES), getSourceFingerprint(SOURCES.map(source => ({ ...source }))));

  const changed = SOURCES.map(source => ({ ...source }));
  changed[0].url = `${changed[0].url}?changed=1`;
  assert.notEqual(getSourceFingerprint(changed), SOURCE_FINGERPRINT);

  const identity = getFeedCacheIdentity(ADMISSION_FINGERPRINT);
  const changedAdmission = getFeedCacheIdentity(`${ADMISSION_FINGERPRINT}-changed`);
  assert.match(identity.cacheKey, new RegExp(`^${CACHE_KEY_PREFIX}_`));
  assert.ok(identity.cacheKey.includes(SOURCE_FINGERPRINT));
  assert.ok(identity.cacheKey.includes(DISPLAY_POLICY_VERSION));
  assert.ok(identity.cacheKey.endsWith(ADMISSION_FINGERPRINT));
  assert.notEqual(changedAdmission.cacheKey, identity.cacheKey);
  assert.match(SOURCE_HEALTH_KEY, new RegExp(`${SOURCE_FINGERPRINT}$`));
});

test('/api/news serves only the governed cache and exposes policy identity', async () => {
  const kv = makeKv(new Map([[CACHE_KEY, [story]]]));
  const response = await getNews({ env: { NEWS_CACHE: kv }, request: request('/api/news?limit=5') });
  const json = await response.json();

  assert.equal(response.status, 200);
  assert.equal(json.cached, true);
  assert.equal(json.total, 1);
  assert.deepEqual(json.items, [story]);
  assert.equal(json.sourceFingerprint, SOURCE_FINGERPRINT);
  assert.equal(json.admissionFingerprint, ADMISSION_FINGERPRINT);
  assert.equal(json.displayPolicyVersion, DISPLAY_POLICY_VERSION);
});

test('/api/news ignores the predecessor source-only cache identity', async t => {
  const previousFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = previousFetch;
  });
  globalThis.fetch = async url => rssResponse(url);

  const staleKey = `news_feed_v2_${SOURCE_FINGERPRINT}`;
  const staleStory = rawStory('Guardian', { summary: 'must not survive old cache identity' });
  const kv = makeKv(new Map([[staleKey, [staleStory]]]));
  const response = await getNews({ env: { NEWS_CACHE: kv }, request: request('/api/news?limit=5') });
  const json = await response.json();

  assert.equal(json.cached, false);
  assert.ok(kv.puts.some(put => put.key === CACHE_KEY));
  assert.ok(!json.items.some(item => item.summary === staleStory.summary));
});

test('/api/news cache miss writes governed feed and source health under separate identities', async t => {
  const previousFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = previousFetch;
  });
  globalThis.fetch = async url => rssResponse(url);

  const kv = makeKv();
  const response = await getNews({ env: { NEWS_CACHE: kv }, request: request('/api/news?limit=100') });
  const json = await response.json();

  assert.equal(json.cached, false);
  assert.equal(json.sourceFingerprint, SOURCE_FINGERPRINT);
  assert.equal(json.admissionFingerprint, ADMISSION_FINGERPRINT);
  assert.equal(json.displayPolicyVersion, DISPLAY_POLICY_VERSION);
  assert.ok(json.items.length > 0);
  assert.deepEqual(
    kv.puts.map(put => put.key).sort(),
    [CACHE_KEY, SOURCE_HEALTH_KEY].sort()
  );

  const feedWrite = kv.puts.find(put => put.key === CACHE_KEY);
  assert.ok(feedWrite.value.every(item => ['current-use', 'headline-link'].includes(item.displayMode)));
  assert.ok(
    feedWrite.value
      .filter(item => item.displayMode === 'headline-link')
      .every(item => item.summary === null)
  );

  const healthWrite = kv.puts.find(put => put.key === SOURCE_HEALTH_KEY);
  assert.equal(healthWrite.value.sourceFingerprint, SOURCE_FINGERPRINT);
  assert.equal(healthWrite.value.sourceHealth.length, SOURCES.length);
});

test('verified-public-use sources retain only their reviewed bounded excerpt', async () => {
  const longSummary = 'x'.repeat(400);
  const { items } = await applyAdmissionPolicy([
    rawStory('Minnesota Reformer', { summary: longSummary, region: 'americas' }),
  ]);

  assert.equal(items.length, 1);
  assert.equal(items[0].displayMode, 'current-use');
  assert.equal(items[0].allowedUseStatus, 'verified-public-use');
  assert.equal(items[0].summary.length, 280);
  assert.equal(items[0].sourceId, 'minnesota-reformer');
});

test('unresolved legacy sources fail closed to headline-link with no publisher summary', async () => {
  const { items } = await applyAdmissionPolicy([rawStory('NPR')]);
  assert.equal(items.length, 1);
  assert.equal(items[0].allowedUseStatus, 'unknown');
  assert.equal(items[0].displayMode, 'headline-link');
  assert.equal(items[0].summary, null);
});

test('permission-required Guardian items cannot expose publisher summaries', async () => {
  const { items } = await applyAdmissionPolicy([rawStory('Guardian')]);
  assert.equal(items.length, 1);
  assert.equal(items[0].allowedUseStatus, 'permission-required');
  assert.equal(items[0].displayMode, 'headline-link');
  assert.equal(items[0].summary, null);
});

test('contract-required AP items cannot expose RSSHub-derived summaries', async () => {
  const { items } = await applyAdmissionPolicy([rawStory('AP')]);
  assert.equal(items.length, 1);
  assert.equal(items[0].allowedUseStatus, 'contract-required');
  assert.equal(items[0].displayMode, 'headline-link');
  assert.equal(items[0].summary, null);
});

test('prohibited items are excluded from the consumer payload', async () => {
  const contract = {
    SOURCE_ADMISSIONS: [
      {
        sourceId: 'blocked-source',
        allowedUseStatus: 'prohibited',
        permittedUse: [],
        excerptMaxChars: 0,
      },
    ],
    ALLOWED_USE_STATUSES,
    evaluateItemUse,
  };
  const { items } = await applyAdmissionPolicy([rawStory('Blocked Source')], contract);
  assert.deepEqual(items, []);
});

test('stricter item-level restrictions override a verified source', async () => {
  const { items } = await applyAdmissionPolicy([
    rawStory('Minnesota Reformer', {
      region: 'americas',
      itemAllowedUseStatus: 'permission-required',
    }),
  ]);

  assert.equal(items.length, 1);
  assert.equal(items[0].allowedUseStatus, 'permission-required');
  assert.equal(items[0].displayMode, 'headline-link');
  assert.equal(items[0].summary, null);
});

test('unsupported item-level restriction signals fail closed to exclusion', async () => {
  const { items } = await applyAdmissionPolicy([
    rawStory('Minnesota Reformer', {
      region: 'americas',
      itemAllowedUseStatus: 'not-a-supported-status',
    }),
  ]);
  assert.deepEqual(items, []);
});

test('restricted translated-source content is stripped before any AI translation call', async () => {
  const { items, admissionById } = await applyAdmissionPolicy([
    rawStory('NHK', {
      lang: 'ja',
      originalLang: 'ja',
      region: 'asia',
      headline: '原文見出し',
      summary: '原文要約',
    }),
  ]);
  let aiCalls = 0;
  const env = {
    AI: {
      async run() {
        aiCalls += 1;
        return { translated_text: 'translated' };
      },
    },
  };

  await translateNonEnglish(items, env, admissionById);

  assert.equal(items.length, 1);
  assert.equal(items[0].displayMode, 'headline-link');
  assert.equal(items[0].summary, null);
  assert.equal(items[0].translated, false);
  assert.equal(aiCalls, 0);
});

test('translation commits headline and summary atomically to match a single badge', async () => {
  const admissionById = new Map([['translated-fixture', { permittedUse: ['translated-headline-summary'] }]]);
  const originals = () => ({
    sourceId: 'translated-fixture',
    source: 'Translation Fixture',
    lang: 'ja',
    displayMode: 'current-use',
    headline: '原文見出し',
    summary: '原文要約',
    translated: false,
  });
  for (const [label, aiResult, expectedTranslated] of [
    ['both translated', ['English headline', 'English summary'], true],
    ['headline missing', [undefined, 'English summary'], false],
    ['summary missing', ['English headline', undefined], false],
    ['blank summary', ['English headline', '   '], false],
  ]) {
    const item = originals();
    let calls = 0;
    const env = {
      AI: {
        async run() {
          return { translated_text: aiResult[calls++] };
        },
      },
    };
    await translateNonEnglish([item], env, admissionById);
    assert.equal(calls, 2, label);
    assert.equal(item.translated, expectedTranslated, label);
    assert.equal(item.originalLang, 'ja', label);
    assert.equal(item.headline, expectedTranslated ? 'English headline' : '原文見出し', label);
    assert.equal(item.summary, expectedTranslated ? 'English summary' : '原文要約', label);
    assert.equal(item.originalHeadline, expectedTranslated ? '原文見出し' : undefined, label);
  }
  const withoutSummary = { ...originals(), summary: null };
  await translateNonEnglish([withoutSummary], { AI: { async run() {
    return { translated_text: 'English headline' };
  } } }, admissionById);
  assert.equal(withoutSummary.translated, true);
  assert.equal(withoutSummary.summary, null);
  assert.equal(withoutSummary.headline, 'English headline');
});

test('/api/news degrades to live fetch when KV read fails and emits structured telemetry', async t => {
  const previousFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = previousFetch;
  });
  globalThis.fetch = async url => rssResponse(url);
  const errors = captureErrors(t);
  const kv = makeKv();
  kv.get = async () => {
    throw new Error('simulated KV read failure');
  };

  const response = await getNews({ env: { NEWS_CACHE: kv }, request: request('/api/news?limit=5') });
  const json = await response.json();

  assert.equal(response.status, 200);
  assert.equal(json.cached, false);
  assert.ok(json.items.length > 0);
  assert.ok(errors.some(entry => entry.includes('"phase":"kv_read_feed"')));
  assert.ok(errors.some(entry => entry.includes(SOURCE_FINGERPRINT)));
});

test('/api/news remains available when KV writes fail and emits structured telemetry', async t => {
  const previousFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = previousFetch;
  });
  globalThis.fetch = async url => rssResponse(url);
  const errors = captureErrors(t);
  const kv = makeKv();
  kv.put = async () => {
    throw new Error('simulated KV write failure');
  };

  const response = await getNews({ env: { NEWS_CACHE: kv }, request: request('/api/news?limit=5') });
  const json = await response.json();

  assert.equal(response.status, 200);
  assert.equal(json.cached, false);
  assert.ok(json.items.length > 0);
  assert.ok(errors.some(entry => entry.includes('"phase":"kv_write_news"')));
});

test('/api/news/health reuses only a snapshot matching source fingerprint and source count', async () => {
  const snapshot = {
    generatedAt: '2026-09-02T00:00:00.000Z',
    sourceFingerprint: SOURCE_FINGERPRINT,
    sourceHealth: SOURCES.map(source => ({
      sourceId: source.name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
      name: source.name,
      url: source.url,
      region: source.region,
      lang: source.lang,
      lastError: null,
    })),
  };
  const kv = makeKv(new Map([[SOURCE_HEALTH_KEY, snapshot]]));
  const response = await getNewsHealth({
    env: { NEWS_CACHE: kv },
    request: request('/api/news/health'),
  });
  const json = await response.json();

  assert.equal(json.sourceFingerprint, SOURCE_FINGERPRINT);
  assert.equal(json.totalSources, SOURCES.length);
  assert.equal(json.healthySources, SOURCES.length);
  assert.equal(kv.puts.length, 0);
});

test('/api/news/health regenerates a fingerprint-mismatched snapshot', async t => {
  const previousFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = previousFetch;
  });
  globalThis.fetch = async () => new Response('ok', { status: 200 });

  const stale = {
    generatedAt: '2026-09-01T00:30:00.000Z',
    sourceFingerprint: 'stale000',
    sourceHealth: SOURCES.map(source => ({ name: source.name, lastError: null })),
  };
  const kv = makeKv(new Map([[SOURCE_HEALTH_KEY, stale]]));
  const response = await getNewsHealth({
    env: { NEWS_CACHE: kv },
    request: request('/api/news/health'),
  });
  const json = await response.json();

  assert.equal(json.sourceFingerprint, SOURCE_FINGERPRINT);
  assert.equal(json.totalSources, SOURCES.length);
  assert.equal(kv.puts.length, 1);
  assert.equal(kv.puts[0].key, SOURCE_HEALTH_KEY);
  assert.equal(kv.puts[0].value.sourceFingerprint, SOURCE_FINGERPRINT);
});

test('/api/news/health regenerates when KV read fails and emits structured telemetry', async t => {
  const previousFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = previousFetch;
  });
  globalThis.fetch = async () => new Response('ok', { status: 200 });
  const errors = captureErrors(t);
  const kv = makeKv();
  kv.get = async () => {
    throw new Error('simulated health KV read failure');
  };

  const response = await getNewsHealth({
    env: { NEWS_CACHE: kv },
    request: request('/api/news/health'),
  });
  const json = await response.json();

  assert.equal(response.status, 200);
  assert.equal(json.totalSources, SOURCES.length);
  assert.ok(errors.some(entry => entry.includes('"phase":"kv_read_health"')));
});

test('/api/news/health remains available when snapshot write fails', async t => {
  const previousFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = previousFetch;
  });
  globalThis.fetch = async () => new Response('ok', { status: 200 });
  const errors = captureErrors(t);
  const kv = makeKv();
  kv.put = async () => {
    throw new Error('simulated health KV write failure');
  };

  const response = await getNewsHealth({
    env: { NEWS_CACHE: kv },
    request: request('/api/news/health'),
  });
  const json = await response.json();

  assert.equal(response.status, 200);
  assert.equal(json.totalSources, SOURCES.length);
  assert.ok(errors.some(entry => entry.includes('"phase":"kv_write_health"')));
});

test('unadmitted source items cannot enter even the headline-link consumer payload', async () => {
  const { items } = await applyAdmissionPolicy([
    rawStory('Global Voices (originating stories)', { itemAllowedUseStatus:'verified-public-use' }),
    rawStory('Agencia Brasil', { lang:'pt', originalLang:'pt' }),
    rawStory('Unexpected feed', { itemAllowedUseStatus:'verified-public-use' }),
    rawStory('NPR'),
  ]);
  assert.equal(items.length, 1);
  assert.equal(items[0].sourceId, 'npr');
});

test('catch-up distinguishes supplied RSS dates from missing and invalid fallback dates', async t => {
  const previous = globalThis.fetch;
  t.after(() => { globalThis.fetch = previous; });
  globalThis.fetch = async () => new Response('<rss><channel>' +
    ['Wed, 02 Sep 2026 00:00:00 GMT', 'unknown', ''].map((date, i) =>
      '<item><title>Report ' + i + '</title><link>https://example.com/' + i + '</link>' +
      (date ? '<pubDate>' + date + '</pubDate>' : '') + '</item>').join('') +
    '</channel></rss>', { headers: { 'content-type': 'application/rss+xml' } });
  const { items } = await newsModule.fetchAllSources([
    { name: 'DW', url: 'https://example.com/feed', region: 'europe', lang: 'en' },
  ]);
  assert.equal(items.length, 3);
  assert.deepEqual(items.filter(item => item.feedDated).map(item => item.headline), ['Report 0']);
});

test('health cold start parses feeds and distinguishes HTTP success from usable stories', async t => {
  const previousFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = previousFetch; });
  const now = Date.now();
  const date = ms => new Date(ms).toUTCString();
  const rss = dates => new Response('<rss><channel>' + dates.map((d, i) =>
    '<item><title>Report ' + i + '</title><link>https://example.com/' + i + '</link>' +
    (d ? '<pubDate>' + d + '</pubDate>' : '') + '</item>').join('') +
    '</channel></rss>', { headers: { 'content-type': 'application/rss+xml' } });
  const byUrl = new Map([
    [SOURCES[0].url, () => new Response('<html>Denied</html>', { status: 200, headers: { 'content-type': 'text/html' } })],
    [SOURCES[1].url, () => new Response('Denied', { status: 403 })],
    [SOURCES[2].url, () => rss([date(now - 3600000), date(now + 86400000), ''])],
    [SOURCES[3].url, () => rss([date(now - 7 * 86400000)])],
    [SOURCES[4].url, () => rss([''])],
    [SOURCES[5].url, () => rss([date(now + 86400000)])],
  ]);
  let requests = 0;
  globalThis.fetch = async url => {
    requests++;
    return (byUrl.get(url) || (() => new Response('Missing', { status: 404 })))();
  };
  const kv = makeKv();
  const env = { NEWS_CACHE: kv };
  const json = await (await getNewsHealth({ env, request: request('/api/news/health') })).json();
  assert.equal(requests, SOURCES.length);
  assert.equal(json.healthySources, 4);
  assert.equal(json.freshSources, 1);
  assert.equal(json.freshnessWindowHours, 72);
  const [html, denied, fresh, stale, undated, future] = json.sourceHealth;
  assert.equal(html.lastStatus, 200);
  assert.equal(html.storyCount, 0);
  assert.equal(html.freshnessState, 'unavailable');
  assert.equal(denied.lastStatus, 403);
  assert.equal(fresh.storyCount, 3);
  assert.equal(fresh.publisherDatedStoryCount, 2);
  assert.equal(fresh.futureDatedStoryCount, 1);
  assert.equal(fresh.newestPublisherDatedAt, new Date(date(now - 3600000)).toISOString());
  assert.equal(fresh.freshnessState, 'fresh');
  assert.equal(stale.freshnessState, 'stale');
  assert.equal(undated.freshnessState, 'unknown');
  assert.equal(future.freshnessState, 'unknown');
  assert.equal(future.newestPublisherDatedAt, null);
  const cached = await (await getNewsHealth({ env, request: request('/api/news/health') })).json();
  assert.deepEqual(cached.sourceHealth, json.sourceHealth);
  assert.equal(requests, SOURCES.length, 'cached health must not fetch again');
});

test('bounded publisher samples survive global acquisition, governance and regional pagination', async t => {
  const previousFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = previousFetch; });
  const { MAX_ACQUIRED_ITEMS, MAX_ITEMS_PER_SOURCE, MAX_SOURCE_FANOUT } = newsModule;
  const indices = new Map(SOURCES.map((source, index) => [source.url, index]));
  let requests = 0;
  globalThis.fetch = async url => {
    requests++;
    const index = indices.get(url);
    assert.notEqual(index, undefined);
    // All early publishers are newer than both African feeds. Under the old
    // 300-story limit, neither African publisher reached the reader at all.
    const date = new Date(Date.UTC(2026, 9, 25 - index)).toUTCString();
    const items = Array.from({ length: MAX_ITEMS_PER_SOURCE + 5 }, (_, item) =>
      '<item><title>Report ' + item + '</title><link>https://example.com/' +
      index + '/' + item + '</link><pubDate>' + date + '</pubDate></item>').join('');
    return new Response('<rss><channel>' + items + '</channel></rss>',
      { headers: { 'content-type': 'application/rss+xml' } });
  };
  const kv = makeKv();
  const env = { NEWS_CACHE: kv };
  const result = await (await getNews({ env, request: request('/api/news?limit=100') })).json();
  assert.equal(MAX_ACQUIRED_ITEMS, MAX_SOURCE_FANOUT * MAX_ITEMS_PER_SOURCE);
  assert.ok(MAX_ACQUIRED_ITEMS > 300, 'fixture must exceed the retired global ceiling');
  assert.equal(result.total, MAX_ACQUIRED_ITEMS);
  assert.equal(requests, SOURCES.length);
  const retained = kv.data.get(CACHE_KEY);
  assert.equal(retained.length, MAX_ACQUIRED_ITEMS);
  for (const source of SOURCES) {
    assert.equal(retained.filter(item => item.source === source.name).length, MAX_ITEMS_PER_SOURCE);
  }
  assert.ok(retained.every(item => ['current-use', 'headline-link'].includes(item.displayMode)));
  assert.ok(retained.filter(item => item.displayMode === 'headline-link').every(item => item.summary === null));
  const first = await (await getNews({ env, request: request('/api/news?region=africa&limit=20') })).json();
  const second = await (await getNews({ env, request: request('/api/news?region=africa&limit=20&offset=20') })).json();
  assert.equal(first.total, 2 * MAX_ITEMS_PER_SOURCE);
  assert.equal(second.total, first.total);
  assert.deepEqual(new Set([...first.items, ...second.items].map(item => item.source)),
    new Set(['Premium Times', 'The East African']));
  assert.equal(new Set([...first.items, ...second.items].map(item => item.id)).size, first.total);
  assert.equal(requests, SOURCES.length, 'regional pagination must reuse the shared cache');
});

test('publisher retention policy ignores the former globally truncated cache', async t => {
  const previousFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = previousFetch; });
  globalThis.fetch = async url => rssResponse(url);
  const oldKey = CACHE_KEY.replace('news_feed_v5_', 'news_feed_v3_');
  assert.notEqual(oldKey, CACHE_KEY);
  const kv = makeKv(new Map([[oldKey, [story]]]));
  const result = await (await getNews({ env: { NEWS_CACHE: kv }, request: request('/api/news') })).json();
  assert.equal(result.cached, false);
  assert.ok(kv.puts.some(put => put.key === CACHE_KEY));
});

test('publisher section labels are derived from the reviewed exact host and route only', async () => {
  const base = 'https://www.premiumtimesng.com';
  const fixtures = [
    ['Premium Times', base + '/opinion/columns/one.html', 'opinion'],
    ['Premium Times', base + '/promoted/two.html', 'promoted-stories'],
    ['Premium Times', 'https://premiumtimesng.com/opinion/three.html', 'opinion'],
    ['Premium Times', base + '/news/a.html?section=opinion', undefined],
    ['Premium Times', base + '/regional/opinion/a.html', undefined],
    ['Premium Times', base + '/opinionated/a.html', undefined],
    ['Premium Times', base + '/promoted', undefined],
    ['Premium Times', 'https://premiumtimesng.com.example.org/opinion/a.html', undefined],
    ['Premium Times', 'https://premiumtimesng.com@example.org/promoted/a.html', undefined],
    ['Premium Times', 'https://example.org@premiumtimesng.com/promoted/a.html', undefined],
    ['Guardian', base + '/opinion/a.html', undefined],
  ];
  const raw = fixtures.map(([source, url], i) =>
    rawStory(source, { id: 'section-' + i, sourceUrl: url, publisherSection: 'untrusted-field' }));
  const { items } = await applyAdmissionPolicy(raw);
  assert.equal(items.length, fixtures.length);
  assert.deepEqual(items.map(item => item.publisherSection), fixtures.map(row => row[2]));
  assert.ok(items.every(item => item.displayMode === 'headline-link' && item.summary === null));
});

test('RSS headline normalization handles numeric Unicode entities and decodes a single layer', async t => {
  const previousFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = previousFetch; });
  const [source] = SOURCES;
  globalThis.fetch = async () => new Response(
    '<rss><channel><item><title><![CDATA[News &#038; culture &#x1F30D; &#8217; &apos; &amp;#38; &#xD800; &#1114112; &unknown;]]></title>' +
    '<link>https://example.com/report</link><description><![CDATA[Fran&#231;ais &#x65E5;&#x672C;&#x8A9E;]]></description></item>' +
    '<item><title><![CDATA[&lt;script&gt;plain&lt;/script&gt;]]></title><link>https://example.com/second</link></item></channel></rss>',
    { headers: { 'content-type': 'application/rss+xml' } });
  const { items } = await newsModule.fetchAllSources([source]);
  assert.equal(items.length, 2);
  assert.equal(items.find(item => item.sourceUrl.endsWith('/report')).headline,
    "News & culture 🌍 ’ ' &#38; &#xD800; &#1114112; &unknown;");
  assert.equal(items.find(item => item.sourceUrl.endsWith('/report')).summary, 'Français 日本語');
  assert.equal(items.find(item => item.sourceUrl.endsWith('/second')).headline, '<script>plain</script>');
});

test('editorial cache identity cannot reuse the pre-normalization retained feed', async t => {
  const previousFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = previousFetch; });
  globalThis.fetch = async url => rssResponse(url);
  const oldKey = CACHE_KEY.replace('news_feed_v5_', 'news_feed_v4_');
  assert.notEqual(oldKey, CACHE_KEY);
  const kv = makeKv(new Map([[oldKey, [story]]]));
  const result = await (await getNews({ env: { NEWS_CACHE: kv }, request: request('/api/news') })).json();
  assert.equal(result.cached, false);
  assert.ok(kv.puts.some(put => put.key === CACHE_KEY));
});


test('structured RDF feed items with attributes and dc:date preserve real publication dates', async t => {
  const oldFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = oldFetch; });
  const date = '2026-12-29T12:01:00.000Z';
  globalThis.fetch = async () => new Response(
    '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel rdf:about="https://example.org"><title>Example</title></channel>' +
    '<item rdf:about="https://example.org/one"><title>Valid RDF report</title><link>https://example.org/one</link><dc:date>' + date + '</dc:date></item>' +
    '</rdf:RDF>',{headers:{'content-type':'application/rss+xml'}});
  const {items,sourceHealth} = await newsModule.fetchAllSources([SOURCES[0]]);
  assert.equal(items.length,1);
  assert.equal(items[0].published,date);
  assert.equal(items[0].feedDated,true);
  assert.equal(items[0].headline,'Valid RDF report');
  assert.equal(sourceHealth[0].publisherDatedStoryCount,1);
});

test('RSS metadata cannot be forged by nested markup, comments, CDATA or lookalike fields', async t => {
  const oldFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = oldFetch; });
  const fake = '<item><title>Forged</title><link>https://example.org/fake</link></item>';
  globalThis.fetch = async () => new Response(
    '<rss><channel><!--' + fake + '--><description><![CDATA[' + fake + ']]></description>' +
    '<item data-note=">"><title>Real</title><link>https://example.org/real</link><description><![CDATA[' + fake + ']]></description></item>' +
    '<item><description>' + fake + '</description></item>' +
    '<item><title>Ambiguous</title><title>Duplicate</title><link>https://example.org/duplicate</link></item>' +
    '</channel></rss>',{headers:{'content-type':'application/rss+xml'}});
  const {items} = await newsModule.fetchAllSources([SOURCES[0]]);
  assert.equal(items.length,1);
  assert.equal(items[0].headline,'Real');
  assert.equal(items[0].sourceUrl,'https://example.org/real');
});
