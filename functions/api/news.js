// functions/api/news.js
// Cloudflare Pages Function — GET /api/news

import { STORY_MEMBERSHIP_VERSION, withStoryMembership } from '../lib/story-membership.js';
import { ARTICLE_ORIGIN_TRACE_VERSION, extractFeedOriginHint, addExactArticleLinkOverlap } from '../lib/article-origin-trace.js';
//
// Params:
//   ?region=global|middle-east|europe|asia|americas|pacific|africa
//   ?limit=30  (max 100)
//   ?offset=0
//
// Requires KV binding: NEWS_CACHE (add to wrangler.toml)
//   [[kv_namespaces]]
//   binding = "NEWS_CACHE"
//   id = "<your-kv-namespace-id>"

export const SOURCES = [
  // ── Global ───────────────────────────────────────────────────────────────
  {
    name: 'BBC World',
    url: 'https://feeds.bbci.co.uk/news/world/rss.xml',
    region: 'global',
    lang: 'en',
  },
  { name: 'AP', url: 'https://rsshub.app/apnews/topics/world-news', region: 'global', lang: 'en' },
  { name: 'Guardian', url: 'https://www.theguardian.com/world/rss', region: 'global', lang: 'en' },
  // Reuters deprecated public RSS in 2023 — skipped

  // ── Middle East ───────────────────────────────────────────────────────────
  {
    name: 'Al Jazeera',
    url: 'https://www.aljazeera.com/xml/rss/all.xml',
    region: 'middle-east',
    lang: 'en',
  },
  {
    name: 'Anadolu Agency',
    url: 'https://aa.com.tr/en/rss/default?cat=world',
    region: 'middle-east',
    lang: 'en',
  },

  // ── Europe ────────────────────────────────────────────────────────────────
  { name: 'DW', url: 'https://rss.dw.com/xml/rss-en-world', region: 'europe', lang: 'en' },
  { name: 'France 24', url: 'https://www.france24.com/en/rss', region: 'europe', lang: 'en' },
  // Ukrainian sources — English-language editions
  {
    name: 'Kyiv Independent',
    url: 'https://kyivindependent.com/news-archive/rss/',
    region: 'europe',
    lang: 'en',
  },
  {
    name: 'Ukrinform',
    url: 'https://www.ukrinform.net/rss/block-lastnews',
    region: 'europe',
    lang: 'en',
  },

  // ── Asia ──────────────────────────────────────────────────────────────────
  // NHK Japanese-language feed — translation occurs only when the admission ledger permits it.
  { name: 'NHK', url: 'https://www3.nhk.or.jp/rss/news/cat0.xml', region: 'asia', lang: 'ja' },
  { name: 'Yonhap', url: 'https://en.yna.co.kr/RSS/news.xml', region: 'asia', lang: 'en' },
  {
    name: 'The Hindu',
    url: 'https://www.thehindu.com/news/international/feeder/default.rss',
    region: 'asia',
    lang: 'en',
  },
  {
    name: 'CNA',
    url: 'https://www.channelnewsasia.com/api/v1/rss-outbound-feed?_format=xml&category=6311',
    region: 'asia',
    lang: 'en',
  },
  { name: 'Dawn', url: 'https://www.dawn.com/feeds/home/', region: 'asia', lang: 'en' },

  // ── Americas ─────────────────────────────────────────────────────────────
  { name: 'NPR', url: 'https://feeds.npr.org/1004/rss.xml', region: 'americas', lang: 'en' },
  {
    name: 'Mercopress',
    url: 'https://en.mercopress.com/rss/',
    region: 'americas',
    lang: 'en',
  },
  // GD-019 governed subnational pilot. Routing remains "americas"; the actual
  // geographic scope is carried separately by reviewed provenance metadata.
  {
    name: 'Minnesota Reformer',
    url: 'https://minnesotareformer.com/feed/localFeed',
    region: 'americas',
    lang: 'en',
  },
  {
    name: 'CalMatters',
    url: 'https://calmatters.org/feed/',
    region: 'americas',
    lang: 'en',
  },

  // ── Pacific ───────────────────────────────────────────────────────────────
  {
    name: 'ABC Australia',
    url: 'https://www.abc.net.au/news/feed/51120/rss.xml',
    region: 'pacific',
    lang: 'en',
  },

  // ── Africa ───────────────────────────────────────────────────────────────
  {
    name: 'Premium Times',
    url: 'https://www.premiumtimesng.com/feed/',
    region: 'africa',
    lang: 'en',
  },
  {
    name: 'The East African',
    url: 'https://www.theeastafrican.co.ke/rss.xml',
    region: 'africa',
    lang: 'en',
  },
];

// Map ISO 639-1 codes → language names expected by @cf/meta/m2m100-1.2b
const LANG_NAMES = {
  ja: 'japanese',
  zh: 'chinese',
  ko: 'korean',
  ar: 'arabic',
  fr: 'french',
  de: 'german',
  es: 'spanish',
  pt: 'portuguese',
  ru: 'russian',
  hi: 'hindi',
};

export function getSourceFingerprint(sources = SOURCES) {
  const canonical = sources
    .map(({ name, url, region, lang }) => [name, url, region, lang].join('\u001f'))
    .join('\u001e');
  let hash = 0x811c9dc5;
  for (let i = 0; i < canonical.length; i++) {
    hash ^= canonical.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

export const SOURCE_FINGERPRINT = getSourceFingerprint();
export const DISPLAY_POLICY_VERSION = 'gd057-admission-v2';
export const NEWS_SELECTION_POLICY_VERSION = 'gd040-publisher-region-rotation-v1';
export const DIVERSE_FRESHNESS_HOURS = 36;
export const CACHE_KEY_PREFIX = `news_feed_v5_${SOURCE_FINGERPRINT}_${DISPLAY_POLICY_VERSION}`;
export const SOURCE_HEALTH_KEY = `news_source_health_v3_${SOURCE_FINGERPRINT}`;
const CACHE_TTL_SECONDS = 900; // 15 minutes
export const SOURCE_HEALTH_TTL_SECONDS = 86_400; // retain latest observation for 24 hours
export const SOURCE_TIMEOUT_MS = 5000;
// Frozen at module initialization so caller mutation cannot expand expensive work.
export const MAX_SOURCE_FANOUT = SOURCES.length;
// Independent per-feed retention: one busy region cannot evict another.
export const MAX_ITEMS_PER_SOURCE = 20;
export const MAX_ACQUIRED_ITEMS = MAX_SOURCE_FANOUT * MAX_ITEMS_PER_SOURCE;
export const MAX_TRANSLATION_ITEMS = 8;
export const MAX_TRANSLATION_AI_CALLS = 16;
const inFlightRegenerations = new Map();
const VALID_REGIONS = new Set([
  'global',
  'middle-east',
  'europe',
  'asia',
  'americas',
  'pacific',
  'africa',
]);

const ALLOWED_ORIGINS = new Set([
  'https://globaldeets.com',
  'https://www.globaldeets.com',
  'http://localhost:5500',
  'http://127.0.0.1:5500',
]);

const BASE_HEADERS = {
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Content-Type': 'application/json',
  'Cache-Control': 'public, max-age=900',
};

function logOperationalError(phase, error, details = {}) {
  console.error(
    JSON.stringify({
      event: 'globaldeets.news.error',
      phase,
      sourceFingerprint: SOURCE_FINGERPRINT,
      ...details,
      error: error?.message || String(error || 'unknown error'),
    })
  );
}

function logOperationalEvent(event, details = {}) {
  console.log(
    JSON.stringify({
      event: `globaldeets.news.${event}`,
      sourceFingerprint: SOURCE_FINGERPRINT,
      ...details,
    })
  );
}

function getCorsHeaders(request) {
  const origin = request?.headers?.get('Origin');
  const allowOrigin = ALLOWED_ORIGINS.has(origin) ? origin : 'https://globaldeets.com';

  return {
    ...BASE_HEADERS,
    'Access-Control-Allow-Origin': allowOrigin,
    Vary: 'Origin',
  };
}

export async function onRequestOptions({ request }) {
  return new Response(null, { status: 204, headers: getCorsHeaders(request) });
}

async function loadAdmissionContract() {
  return import('../lib/news-source-admission.js');
}

export function getFeedCacheIdentity(admissionFingerprint) {
  if (typeof admissionFingerprint !== 'string' || !admissionFingerprint) {
    throw new TypeError('admission fingerprint is required');
  }
  return {
    cacheKey: `${CACHE_KEY_PREFIX}_${STORY_MEMBERSHIP_VERSION}_${ARTICLE_ORIGIN_TRACE_VERSION}_${admissionFingerprint}`,
    admissionFingerprint,
    displayPolicyVersion: DISPLAY_POLICY_VERSION,
    storyMembershipVersion: STORY_MEMBERSHIP_VERSION,
    articleOriginTraceVersion: ARTICLE_ORIGIN_TRACE_VERSION,
  };
}

function buildAdmissionIndex(admissions) {
  return new Map(
    (Array.isArray(admissions) ? admissions : [])
      .filter(entry => typeof entry?.sourceId === 'string')
      .map(entry => [entry.sourceId, entry])
  );
}

export async function applyAdmissionPolicy(items, contract = null) {
  const resolvedContract = contract || (await loadAdmissionContract());
  const admissions = resolvedContract.SOURCE_ADMISSIONS || [];
  const evaluateItemUse = resolvedContract.evaluateItemUse;
  const allowedStatuses = new Set(resolvedContract.ALLOWED_USE_STATUSES || []);
  const admissionById = buildAdmissionIndex(admissions);

  if (typeof evaluateItemUse !== 'function') {
    throw new TypeError('source admission evaluator is unavailable');
  }

  const governedItems = [];
  for (const item of Array.isArray(items) ? items : []) {
    const sourceId = slugifySourceName(item?.source || '');
    const admission = admissionById.get(sourceId);
    // Research candidates and unexpected acquired items must not fall back to
    // the legacy headline-link mode. Only governed sources may enter the feed.
    if (!admission) continue;
    const itemStatus = item?.itemAllowedUseStatus ?? null;

    let decision;
    if (itemStatus != null && !allowedStatuses.has(itemStatus)) {
      decision = { allowedUseStatus: 'prohibited', displayMode: 'exclude' };
    } else {
      decision = evaluateItemUse(admission, itemStatus);
    }

    if (decision.displayMode === 'exclude') continue;

    const governed = {
      id: item.id,
      headline: item.headline,
      summary: item.summary,
      source: item.source,
      sourceId,
      sourceUrl: item.sourceUrl,
      published: item.published,
      ...(item.feedDated === true ? { feedDated: true } : {}),
      region: item.region,
      lang: item.lang,
      translated: Boolean(item.translated),
      originalLang: item.originalLang || item.lang,
      allowedUseStatus: decision.allowedUseStatus,
      displayMode: decision.displayMode,
    };

    if (decision.displayMode === 'headline-link') {
      governed.summary = null;
      governed.translated = false;
      governed.originalLang = item.lang;
    } else if (
      item.translated === true &&
      typeof item.originalHeadline === 'string' &&
      item.originalHeadline.trim()
    ) {
      governed.originalHeadline = item.originalHeadline.trim();
    }
    if (decision.displayMode !== 'headline-link') {
      const permitsExcerpt = Array.isArray(admission?.permittedUse)
        ? admission.permittedUse.includes('excerpt')
        : false;
      if (!permitsExcerpt) {
        governed.summary = null;
      } else if (typeof governed.summary === 'string') {
        const maxChars = Number.isInteger(admission?.excerptMaxChars)
          ? admission.excerptMaxChars
          : 0;
        governed.summary = governed.summary.slice(0, Math.max(0, maxChars));
      }
    }

    // Derive sections only from reviewed publisher URL routes, never from untrusted labels or headlines.
    const publisherSection = getPublisherSection(sourceId, item.sourceUrl);
    if (publisherSection) governed.publisherSection = publisherSection;
    if (item.feedOriginHint?.version === ARTICLE_ORIGIN_TRACE_VERSION) {
      governed.feedOriginHint = item.feedOriginHint;
    }
    governedItems.push(withStoryMembership(governed));
  }

  return { items: governedItems, admissionById };
}

export async function onRequestGet({ env, request }) {
  const url = new URL(request.url);
  const headers = getCorsHeaders(request);
  const admissionContract = await loadAdmissionContract();
  const cacheIdentity = getFeedCacheIdentity(admissionContract.ADMISSION_FINGERPRINT);

  const rawRegion = url.searchParams.get('region') || 'global';
  const region = VALID_REGIONS.has(rawRegion) ? rawRegion : 'global';
  // Chronological remains the default, including the News and Timeline readers.
  // The home World Desk explicitly opts into the explainable publisher mix.
  const mode = url.searchParams.get('mode') === 'diverse' ? 'diverse' : 'chronological';
  const selection = mode === 'diverse'
    ? {
        mode,
        scope: region === 'global' ? 'all publisher feed regions' : `only publishers assigned to ${region}`,
        policyVersion: NEWS_SELECTION_POLICY_VERSION,
        freshnessWindowHours: DIVERSE_FRESHNESS_HOURS,
        explanation: 'Rotate among publishers within each feed region, then among feed regions, for articles within 36 hours of the newest available article; append older items by publication date. Feed region is not event location. This is not an importance, truth, or bias score.',
      }
    : {
        mode,
        scope: region === 'global' ? 'all publisher feed regions' : `only publishers assigned to ${region}`,
        policyVersion: NEWS_SELECTION_POLICY_VERSION,
        explanation: 'Publisher items shown by publication timestamp, newest first; not ranked by importance.',
      };
  const limit = Math.min(
    Math.max(parseInt(url.searchParams.get('limit') || '30', 10) || 30, 1),
    100
  );
  const offset = Math.max(parseInt(url.searchParams.get('offset') || '0', 10) || 0, 0);

  // Source definitions, admission ledger state, and the display-policy contract all participate
  // in cache identity. Restrictive governance changes therefore cannot reuse a richer old payload.
  const cached = await readFeedCache(env, cacheIdentity.cacheKey);
  if (cached) {
    const filtered = orderNewsForDisplay(filterByRegion(cached, region), mode);
    const page = filtered.slice(offset, offset + limit);
    return new Response(
      JSON.stringify({
        items: page.map(withStoryMembership),
        cached: true,
        total: filtered.length,
        selection,
        sourceFingerprint: SOURCE_FINGERPRINT,
        admissionFingerprint: cacheIdentity.admissionFingerprint,
        displayPolicyVersion: cacheIdentity.displayPolicyVersion,
        storyMembershipVersion: STORY_MEMBERSHIP_VERSION,
        articleOriginTraceVersion: ARTICLE_ORIGIN_TRACE_VERSION,
      }),
      { headers }
    );
  }

  const { items } = await getOrCreateRegeneration(env, cacheIdentity, admissionContract);
  const filtered = orderNewsForDisplay(filterByRegion(items, region), mode);
  const page = filtered.slice(offset, offset + limit);
  return new Response(
    JSON.stringify({
      items: page.map(withStoryMembership),
      cached: false,
      total: filtered.length,
      selection,
      sourceFingerprint: SOURCE_FINGERPRINT,
      admissionFingerprint: cacheIdentity.admissionFingerprint,
      displayPolicyVersion: cacheIdentity.displayPolicyVersion,
      storyMembershipVersion: STORY_MEMBERSHIP_VERSION,
      articleOriginTraceVersion: ARTICLE_ORIGIN_TRACE_VERSION,
    }),
    { headers }
  );
}

export async function getOrCreateRegeneration(env, cacheIdentity, admissionContract) {
  const key = cacheIdentity.cacheKey;
  const existing = inFlightRegenerations.get(key);
  if (existing) {
    logOperationalEvent('regeneration_coalesced', { cacheKey: key });
    return existing;
  }

  logOperationalEvent('regeneration_started', { cacheKey: key });
  const regeneration = regenerateFeed(env, cacheIdentity, admissionContract).finally(() => {
    inFlightRegenerations.delete(key);
  });
  inFlightRegenerations.set(key, regeneration);
  return regeneration;
}

export async function regenerateFeed(env, cacheIdentity, admissionContract, sources = SOURCES) {
  const { items: acquiredItems, sourceHealth } = await fetchAllSources(sources);
  // Governance is applied before translation and before KV persistence. Restricted summaries
  // therefore never enter the translated or cached consumer payload.
  const { items, admissionById } = await applyAdmissionPolicy(acquiredItems, admissionContract);
  addExactArticleLinkOverlap(items);
  await translateNonEnglish(items, env, admissionById);
  await writeCaches(env, items, sourceHealth, cacheIdentity.cacheKey);
  return { items, sourceHealth };
}

async function readFeedCache(env, cacheKey) {
  if (!env.NEWS_CACHE) return null;
  try {
    return await env.NEWS_CACHE.get(cacheKey, { type: 'json' });
  } catch (error) {
    logOperationalError('kv_read_feed', error, { cacheKey });
    return null;
  }
}

async function writeCaches(env, items, sourceHealth, cacheKey) {
  if (!env.NEWS_CACHE) return;
  try {
    await Promise.all([
      env.NEWS_CACHE.put(cacheKey, JSON.stringify(items), {
        expirationTtl: CACHE_TTL_SECONDS,
      }),
      env.NEWS_CACHE.put(
        SOURCE_HEALTH_KEY,
        JSON.stringify({
          generatedAt: new Date().toISOString(),
          sourceFingerprint: SOURCE_FINGERPRINT,
          sourceHealth,
        }),
        { expirationTtl: SOURCE_HEALTH_TTL_SECONDS }
      ),
    ]);
  } catch (error) {
    logOperationalError('kv_write_news', error, {
      feedCacheKey: cacheKey,
      healthCacheKey: SOURCE_HEALTH_KEY,
    });
  }
}

export async function translateNonEnglish(items, env, admissionById = new Map()) {
  if (!env?.AI) return;

  const candidates = items.filter(item => {
    if (!item?.lang || item.lang === 'en' || item.displayMode !== 'current-use') return false;
    const admission = admissionById.get(item.sourceId);
    return Array.isArray(admission?.permittedUse)
      ? admission.permittedUse.includes('translated-headline-summary')
      : false;
  });
  if (!candidates.length) return;

  const selected = [];
  let remainingCalls = MAX_TRANSLATION_AI_CALLS;
  for (const item of candidates.slice(0, MAX_TRANSLATION_ITEMS)) {
    const callCost = 1 + (item.summary ? 1 : 0);
    if (callCost > remainingCalls) break;
    remainingCalls -= callCost;
    selected.push(item);
  }

  if (selected.length < candidates.length) {
    logOperationalEvent('translation_budget_exhausted', {
      candidateItems: candidates.length,
      selectedItems: selected.length,
      maxItems: MAX_TRANSLATION_ITEMS,
      maxCalls: MAX_TRANSLATION_AI_CALLS,
    });
  }
  if (!selected.length) return;

  await Promise.all(
    selected.map(async item => {
      const sourceLang = LANG_NAMES[item.lang] || item.lang;
      try {
        const originalHeadline = typeof item.headline === 'string' ? item.headline : '';
        const [headlineRes, summaryRes] = await Promise.all([
          env.AI.run('@cf/meta/m2m100-1.2b', {
            text: item.headline,
            source_lang: sourceLang,
            target_lang: 'english',
          }),
          item.summary
            ? env.AI.run('@cf/meta/m2m100-1.2b', {
                text: item.summary,
                source_lang: sourceLang,
                target_lang: 'english',
              })
            : Promise.resolve(null),
        ]);

        const translatedHeadline = headlineRes?.translated_text;
        const translatedSummary = summaryRes?.translated_text;
        const summaryNeedsTranslation = typeof item.summary === 'string' && Boolean(item.summary.trim());
        const headlineReady =
          typeof translatedHeadline === 'string' && Boolean(translatedHeadline.trim()) &&
          Boolean(originalHeadline.trim());
        const summaryReady =
          !summaryNeedsTranslation ||
          (typeof translatedSummary === 'string' && Boolean(translatedSummary.trim()));
        // The reader currently uses one translation badge for the entire card.
        // Commit both translated fields together or leave the original-language
        // headline and summary unchanged; never publish a mixed-language card.
        if (headlineReady && summaryReady) {
          item.originalHeadline = originalHeadline;
          item.headline = translatedHeadline.trim();
          if (summaryNeedsTranslation) item.summary = translatedSummary.trim();
          item.translated = true;
        } else {
          item.translated = false;
          delete item.originalHeadline;
        }
        item.originalLang = item.lang;
      } catch (error) {
        item.translated = false;
        delete item.originalHeadline;
        item.originalLang = item.lang;
        logOperationalError('translation', error, {
          source: item.source,
          sourceLang,
        });
      }
    })
  );
}

export async function fetchAllSources(sources = SOURCES) {
  const requestedSources = Array.isArray(sources) ? sources : [];
  const boundedSources = requestedSources.slice(0, MAX_SOURCE_FANOUT);
  if (boundedSources.length < requestedSources.length) {
    logOperationalEvent('source_fanout_capped', {
      requestedSources: requestedSources.length,
      selectedSources: boundedSources.length,
      maxSources: MAX_SOURCE_FANOUT,
    });
  }

  const results = await Promise.all(boundedSources.map(source => fetchAndParseRSS(source)));

  const items = results.flatMap(result => result.items);
  const sourceHealth = results.map(result => result.health);

  // Each parser already enforces MAX_ITEMS_PER_SOURCE and fan-out is bounded.
  // Keep the complete deduplicated sample; a second global recency cap would
  // erase quieter publishers before rights governance and regional filtering.
  const seen = new Set();
  const normalizedItems = items
    .sort((a, b) => new Date(b.published) - new Date(a.published))
    .filter(item => {
      if (seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    });

  return { items: normalizedItems, sourceHealth };
}

async function fetchAndParseRSS(source) {
  const { name, url, region, lang } = source;
  const startedAt = new Date().toISOString();
  const startedMs = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SOURCE_TIMEOUT_MS);

  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'GlobalDeets/1.0 RSS Reader (+https://globaldeets.com)' },
    });

    if (!res.ok) {
      return {
        items: [],
        health: makeSourceHealth(source, {
          startedAt,
          status: res.status,
          error: `HTTP ${res.status}`,
          storyCount: 0,
          latencyMs: Date.now() - startedMs,
        }),
      };
    }

    const text = await res.text();
    const isHtml = /(?:text\/html|application\/xhtml\+xml)/i.test(res.headers.get('content-type') || '');
    // A successful HTTP response is not evidence of an RSS feed. Reject HTML
    // error/login pages even if they happen to contain item-shaped markup.
    const items = isHtml ? [] : parseRSS(text, name, region, lang);
    const error = items.length === 0 ? 'No stories parsed from source response.' : null;

    return {
      items,
      health: makeSourceHealth(source, {
        startedAt,
        succeededAt: error ? null : new Date().toISOString(),
        status: res.status,
        error,
        storyCount: items.length,
        ...observePublisherDates(items, Date.now()),
        latencyMs: Date.now() - startedMs,
      }),
    };
  } catch (error) {
    const reason =
      error?.name === 'AbortError'
        ? `Timed out after ${SOURCE_TIMEOUT_MS}ms`
        : error?.message || 'Source fetch failed';

    return {
      items: [],
      health: makeSourceHealth(source, {
        startedAt,
        status: null,
        error: reason,
        storyCount: 0,
        latencyMs: Date.now() - startedMs,
      }),
    };
  } finally {
    clearTimeout(timer);
  }
}

// Freshness uses publisher-supplied timestamps, never retrieval-time fallback.
export const FRESHNESS_WINDOW_HOURS = 72;
function observePublisherDates(items, nowMs) {
  const timestamps = items.filter(item => item.feedDated === true)
    .map(item => Date.parse(item.published)).filter(Number.isFinite);
  const valid = timestamps.filter(time => time <= nowMs);
  return {
    publisherDatedStoryCount: timestamps.length,
    futureDatedStoryCount: timestamps.length - valid.length,
    newestPublisherDatedAt: valid.length ? new Date(Math.max(...valid)).toISOString() : null,
  };
}

function makeSourceHealth(source, observation) {
  return {
    sourceId: slugifySourceName(source.name),
    name: source.name,
    url: source.url,
    region: source.region,
    lang: source.lang,
    lastFetchStartedAt: observation.startedAt,
    lastFetchSucceededAt: observation.succeededAt || null,
    lastStatus: observation.status,
    lastError: observation.error || null,
    storyCount: observation.storyCount,
    publisherDatedStoryCount: observation.publisherDatedStoryCount ?? 0,
    futureDatedStoryCount: observation.futureDatedStoryCount ?? 0,
    newestPublisherDatedAt: observation.newestPublisherDatedAt ?? null,
    averageLatencyMs: observation.latencyMs,
    consecutiveFailures: observation.error ? 1 : 0,
  };
}

export function slugifySourceName(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

// Read only direct RSS 2.0 or RSS 1.0/RDF items and their immediate fields.
// Comments, CDATA and nested article markup cannot manufacture feed items.
function directRssItems(xml) {
  if (typeof xml !== 'string') return [];
  const stack = [], items = [];
  let pos = 0, root = null, rootClosed = false, item = null;
  let channelCount = 0;
  const fields = new Set(['title', 'link', 'description', 'pubDate', 'dc:date']);
  function path() { return stack.map(entry => entry.name).join('/'); }
  function itemParent() { return root === 'rss' ? 'rss/channel' : 'rdf:RDF'; }
  function endTag(start) {
    let quote = null;
    for (let i = start + 1; i < xml.length; i++) {
      const c = xml[i];
      if (quote) { if (c === quote) quote = null; }
      else if (c === '"' || c === "'") quote = c;
      else if (c === '>') return i;
    }
    return -1;
  }
  while (pos < xml.length) {
    const start = xml.indexOf('<', pos);
    const until = start < 0 ? xml.length : start;
    if (!stack.length && xml.slice(pos, until).trim()) return [];
    if (start < 0) break;
    const special = xml.startsWith('<!--',start) ? [4,'-->']
      : xml.startsWith('<![CDATA[',start) ? [9,']]>']
      : xml.startsWith('<?',start) ? [2,'?>'] : null;
    if (special) {
      if (special[0] === 9 && !stack.length) return [];
      const end = xml.indexOf(special[1], start + special[0]);
      if (end < 0) return [];
      pos = end + special[1].length;
      continue;
    }
    if (xml.startsWith('<!',start)) return [];
    const end = endTag(start);
    if (end < 0) return [];
    const tag = xml.slice(start,end+1);
    const match = /^<(\/)?([A-Za-z_][\w:.-]*)([\s\S]*)>$/.exec(tag);
    if (!match) return [];
    const name = match[2], closing = Boolean(match[1]);
    const selfClosing = !closing && /\/\s*>$/.test(tag);
    const current = path();
    if (closing) {
      const entry = stack.pop();
      if (!entry || entry.name !== name || match[3].trim()) return [];
      if (item && current === itemParent() + '/item/' + name && fields.has(name)) {
        const value = xml.slice(entry.start,start).trim();
        if (item.values.has(name)) item.values.set(name,null);
        else item.values.set(name,value);
      }
      if (item && current === itemParent() + '/item') {
        item.block = xml.slice(item.start,start);
        items.push(item);
        item = null;
      }
      if (!stack.length) rootClosed = true;
    } else {
      if (rootClosed) return [];
      if (!stack.length) {
        if (root || !['rss','rdf:RDF'].includes(name) || selfClosing) return [];
        root = name;
      }
      if (current === root && name === 'channel') channelCount++;
      if (current === itemParent() && name === 'item' && !selfClosing && items.length < 500)
        item = { start:end+1, values:new Map(), block:'' };
      if (!selfClosing) stack.push({name,start:end+1});
      else if (item && current === itemParent() + '/item' && fields.has(name)) {
        item.values.set(name,item.values.has(name) ? null : '');
      }
      if (stack.length > 64) return [];
    }
    pos = end + 1;
  }
  return rootClosed && !stack.length && channelCount === 1 ? items : [];
}
function rssField(entry, name) {
  const raw = entry.values.get(name);
  if (typeof raw !== 'string') return '';
  const cdata = /^<!\[CDATA\[([\s\S]*)\]\]>$/.exec(raw);
  // Mixed or nested metadata is ambiguous. Descriptions may contain markup;
  // the existing cleanText normalization strips it before any display.
  if (!cdata && name !== 'description' && /[<>]/.test(raw)) return '';
  return (cdata ? cdata[1] : raw).trim();
}

function parseRSS(xml, sourceName, region, lang = 'en') {
  const items = [];
  for (const entry of directRssItems(xml)) {
    const block = entry.block;
    const title = rssField(entry, 'title');
    const link = rssField(entry, 'link');
    const desc = rssField(entry, 'description');
    const pubDate = rssField(entry, 'pubDate') || rssField(entry, 'dc:date');

    if (!title || !link) continue;
    if (!link.startsWith('https://') && !link.startsWith('http://')) continue;

    // Preserve retrieval-time sorting for legacy feeds, but never use
    // that fallback as evidence of publication since a reader's visit.
    let published = new Date().toISOString();
    let feedDated = false;
    if (pubDate) {
      const parsed = new Date(pubDate);
      if (!isNaN(parsed.getTime())) {
        published = parsed.toISOString();
        feedDated = true;
      }
    }

    items.push({
      id: `${sourceName}-${hashStr(title)}`,
      headline: cleanText(title),
      summary: cleanText(desc).slice(0, 280),
      source: sourceName,
      sourceUrl: link,
      published,
      feedDated,
      region,
      lang,
      translated: false,
      originalLang: lang,
      feedOriginHint: extractFeedOriginHint(block, link),
    });
  }

  return items.slice(0, MAX_ITEMS_PER_SOURCE);
}

// The linked publisher has titled section archives for /opinion and /promoted.
// A section label is not a determination of sponsorship, authorship or factual accuracy.
function getPublisherSection(sourceId, sourceUrl) {
  if (sourceId !== 'premium-times' || typeof sourceUrl !== 'string') return null;
  try {
    const url = new URL(sourceUrl);
    if (url.protocol !== 'https:' || url.username || url.password || url.port ||
        !['www.premiumtimesng.com', 'premiumtimesng.com'].includes(url.hostname)) return null;
    if (/^\/opinion\/[^/]/.test(url.pathname)) return 'opinion';
    if (/^\/promoted\/[^/]/.test(url.pathname)) return 'promoted-stories';
  } catch { /* invalid URLs carry no section label */ }
  return null;
}

const TEXT_ENTITIES = Object.freeze({
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', hellip: '…',
});

function cleanText(str) {
  // Decode one entity layer only. Renderers still escape this text, and raw-title
  // IDs are unchanged. Invalid scalars and unknown named entities remain literal.
  return str
    .replace(/<[^>]+>/g, '')
    .replace(/&(?:#([0-9]{1,10})|#x([0-9a-f]{1,8})|([a-z][a-z0-9]{1,15}));/gi,
      (match, decimal, hex, named) => {
        if (named) {
          const key = named.toLowerCase();
          return Object.hasOwn(TEXT_ENTITIES, key) ? TEXT_ENTITIES[key] : match;
        }
        const codePoint = Number.parseInt(decimal || hex, decimal ? 10 : 16);
        if (!Number.isInteger(codePoint) || codePoint <= 0 || codePoint > 0x10ffff ||
            (codePoint >= 0xd800 && codePoint <= 0xdfff) ||
            (codePoint < 32 && ![9, 10, 13].includes(codePoint)) ||
            (codePoint >= 127 && codePoint <= 159)) return match;
        return String.fromCodePoint(codePoint);
      })
    .replace(/\s+/g, ' ')
    .trim();
}

function hashStr(str) {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = (hash << 5) - hash + str.charCodeAt(i);
    hash |= 0;
  }
  return Math.abs(hash).toString(36);
}

// GD-040. The selection acts ONLY on the governed consumer payload after region
// filtering, never on source admission, rights, translation or the shared KV cache.
// Deterministic within a 15-minute cache snapshot: pagination cannot drift because
// there is no wall-clock/random weighting and the complete list is ordered before
// slicing. Publication time limits how far diversity can promote older reports.
function publishedTime(item) {
  const time = Date.parse(typeof item?.published === 'string' ? item.published : '');
  return Number.isFinite(time) ? time : Number.NEGATIVE_INFINITY;
}

function compareForNews(itemA, itemB) {
  const timeA = publishedTime(itemA);
  const timeB = publishedTime(itemB);
  if (timeA !== timeB) return timeA > timeB ? -1 : 1;
  const keyA = String(itemA?.sourceId || itemA?.source || '') + '\u001f' + String(itemA?.id || itemA?.sourceUrl || '');
  const keyB = String(itemB?.sourceId || itemB?.source || '') + '\u001f' + String(itemB?.id || itemB?.sourceUrl || '');
  return keyA < keyB ? -1 : keyA > keyB ? 1 : 0;
}

export function orderNewsForDisplay(items, mode = 'chronological') {
  const list = Array.isArray(items) ? items : [];
  if (mode !== 'diverse' || list.length < 2) return list;

  const chronological = [...list].sort(compareForNews);
  const newest = publishedTime(chronological[0]);
  if (!Number.isFinite(newest)) return chronological;

  // Relative to this cache snapshot's newest published item, not Date.now().
  // An old feed remains visibly dated and is never relabeled as current.
  const boundary = newest - DIVERSE_FRESHNESS_HOURS * 60 * 60 * 1000;
  const recent = [];
  const older = [];
  for (const item of chronological) {
    (publishedTime(item) >= boundary ? recent : older).push(item);
  }
  if (recent.length < 2) return chronological;

  const regionMap = new Map();
  for (const item of recent) {
    // This is the source's feed-routing region, NOT the reported event location.
    const region = VALID_REGIONS.has(item?.region) ? item.region : 'unassigned';
    const source = String(item?.sourceId || item?.source || 'unidentified-source');
    if (!regionMap.has(region)) regionMap.set(region, new Map());
    const publishers = regionMap.get(region);
    if (!publishers.has(source)) publishers.set(source, []);
    publishers.get(source).push(item);
  }
  const buckets = [...regionMap].map(([name, publishers]) => ({
    name,
    freshest: publishedTime([...publishers.values()][0][0]),
    cursor: 0,
    sources: [...publishers].map(([id, queue]) => ({ id, queue })),
  }));
  // The freshest feed-routing region starts each pass. For equal times, use an
  // explicit stable tie-breaker; no geography or outlet is assigned a weight.
  buckets.sort((a, b) => b.freshest - a.freshest || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  const ordered = [];
  while (ordered.length < recent.length) {
    for (const bucket of buckets) {
      if (!bucket.sources.length) continue;
      bucket.cursor %= bucket.sources.length;
      const source = bucket.sources[bucket.cursor];
      ordered.push(source.queue.shift());
      if (!source.queue.length) {
        bucket.sources.splice(bucket.cursor, 1);
      } else {
        bucket.cursor++;
      }
    }
  }
  return ordered.concat(older);
}

function filterByRegion(items, region) {
  if (region === 'global') return items;
  // A feed region groups publisher channels, NOT the geographic location of
  // their events. Including "global" channels in every regional tab previously
  // made Asia/Pacific/Africa views lead with unrelated global-source reports.
  // Readers wanting the full cross-region list can choose All Regions.
  return items.filter(item => item.region === region);
}
