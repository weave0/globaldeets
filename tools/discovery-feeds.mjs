// GD-066. Inspect only first-party declarations. No article content leaves memory.
import { pathToFileURL } from 'node:url';
import { DIRECT_DISCOVERY } from '../functions/lib/source-discovery.js';
import { inspectFeed, readBounded, MAX_FEED_BYTES } from './source-research-probe.mjs';

const sites = DIRECT_DISCOVERY.filter(site => site.reviewedAt === '2026-12-19');

export function declaredFeed(html, home) {
  const head = html.split(/<\/head\s*>|<body\b/i, 1)[0]
    .replace(/<!--[\s\S]*?-->|<(script|style|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
  for (const [tag] of head.matchAll(/<link\s[^<>]*>/gi)) {
    const attrs = Object.fromEntries([...tag.matchAll(/\s([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)]
      .map(([,key,a,b]) => [key.toLowerCase(),a ?? b]));
    if (!/^alternate$/i.test(attrs.rel) || !/^application\/(rss|atom)\+xml$/i.test(attrs.type) ||
        !attrs.href || /comment|reply/i.test(attrs.href)) continue;
    try {
      const url = new URL(attrs.href,home);
      if (url.origin === new URL(home).origin && url.protocol === 'https:' &&
          !url.username && !url.password && !url.search && !url.hash &&
          /^\/[a-z0-9._/-]{1,160}$/i.test(url.pathname)) return url.href;
    } catch { /* Ignore malformed declarations. */ }
  }
  return null;
}

async function get(url) {
  const response = await fetch(url,{ redirect:'manual', signal:AbortSignal.timeout(10000),
    headers:{'User-Agent':'GlobalDeets/1.0 (+https://globaldeets.com/about)'} });
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel();
    throw Error('HTTP ' + response.status);
  }
  return response;
}

async function observe(site) {
  const row = {id:site.id,stage:'homepage',eligible:false};
  // Legit.ng terms prohibit automated access. Never issue a request here.
  if (site.id === 'legit-hausa') return {...row,stage:'policy-hold'};
  try {
    const page = await get(site.url);
    const reader = page.body.getReader();
    const decoder = new TextDecoder();
    let html = '';
    let remaining = 192 * 1024;
    try {
      while (remaining > 0 && !/<\/head\s*>/i.test(html)) {
        const {value,done} = await reader.read();
        if (done) break;
        html += decoder.decode(value.subarray(0,remaining),{stream:true});
        remaining -= value.length;
      }
    } finally { await reader.cancel().catch(()=>{}); }
    row.url = declaredFeed(html,site.url);
    if (!row.url) return {...row,stage:'no-supported-declaration'};
    row.stage = 'feed';
    const xml = await readBounded(await get(row.url),MAX_FEED_BYTES);
    row.stage = 'structure';
    const e = inspectFeed(xml,{publisherHost:new URL(site.url).hostname});
    return {...row,stage:'observed',format:e.format,sample:e.sampledItems,pairs:e.attributionLinkPairs,
      local:e.samePublisherHostLinks,rightsMarkers:e.itemRightsSignals,newestHours:e.newestSampleAgeHours};
  } catch (error) {
    return {...row,error:/^HTTP \d{3}$/.test(error.message) ? error.message : 'unverified'};
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (sites.length !== 20) throw Error('Review the batch before running');
  for (let i=0;i<sites.length;i+=4) {
    for (const row of await Promise.all(sites.slice(i,i+4).map(observe))) console.log(JSON.stringify(row));
  }
}
