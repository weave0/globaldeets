const { chromium } = require('@playwright/test');

const baseArg = process.argv.find(arg => arg.startsWith('--base='));
const BASE = (baseArg ? baseArg.slice('--base='.length) : 'https://globaldeets.com').replace(/\/$/, '');

function requireCondition(condition, message) {
  if (!condition) throw new Error(message);
}

async function verifyNoHorizontalOverflow(page, label) {
  const overflow = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
    bodyScrollWidth: document.body.scrollWidth,
  }));
  requireCondition(
    overflow.scrollWidth <= overflow.viewport + 1 && overflow.bodyScrollWidth <= overflow.viewport + 1,
    `${label} has horizontal overflow: viewport=${overflow.viewport}, document=${overflow.scrollWidth}, body=${overflow.bodyScrollWidth}`
  );
}

async function requireTouchTarget(locator, label, minimum = 44) {
  const box = await locator.boundingBox();
  requireCondition(
    box && box.width >= minimum && box.height >= minimum,
    `${label} touch target is too small: ${box ? `${box.width}x${box.height}` : 'missing'}`
  );
}

// The homepage now describes the actual governed selection, not the number of
// configured sources. Capture the same response the reader renders so a wrong
// hard-coded label, stale number, or missing policy disclosure fails certification.
async function verifyHomepageSelection(page) {
  const responsePromise = page.waitForResponse(response => {
    try {
      const url = new URL(response.url());
      return url.pathname === '/api/news' && url.searchParams.get('mode') === 'diverse';
    } catch {
      return false;
    }
  }, { timeout: 30_000 });
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  const response = await responsePromise;
  requireCondition(response.ok(), `governed homepage selection returned HTTP ${response.status()}`);
  const data = await response.json();
  requireCondition(Array.isArray(data?.items), 'homepage did not receive a governed report selection');
  requireCondition(data.articleOriginTraceVersion === 'gd052-feed-origin-v1',
    'feed origin-trace contract is missing or stale');
  requireCondition(
    data.selection?.mode === 'diverse' &&
      data.selection?.policyVersion === 'gd040-publisher-region-rotation-v1',
    'homepage response did not declare the approved diversity policy'
  );
  await page.waitForFunction(
    () => document.body.dataset.deskLatest === 'ready',
    undefined,
    { timeout: 20_000 }
  );
  const shown = await page.evaluate(() => {
    const value = id => document.getElementById(id)?.textContent?.trim();
    return {
      publishers: value('desk-audit-publishers'),
      regions: value('desk-audit-regions'),
      total: value('desk-audit-total'),
      share: value('desk-audit-share'),
      note: value('desk-selection-note') || '',
      cards: document.querySelectorAll('#desk-latest .desk-story').length,
      obsoleteClaim: document.body.textContent.includes('21 Live Sources'),
    };
  });
  const isLinked = item => {
    try {
      const url = new URL(item?.sourceUrl);
      return url.protocol === 'https:' || url.protocol === 'http:';
    } catch {
      return false;
    }
  };
  const linked = data.items.filter(isLinked);
  const publishers = new Map();
  const regions = new Set();
  for (const item of linked) {
    const id = String(item.sourceId || item.source || '').trim();
    if (!id) continue;
    publishers.set(id, (publishers.get(id) || 0) + 1);
    if (['global', 'americas', 'europe', 'asia', 'middle-east', 'pacific', 'africa'].includes(item.region)) {
      regions.add(item.region);
    }
  }
  const maxShare = publishers.size && linked.length
    ? Math.round(100 * Math.max(...publishers.values()) / linked.length) + '%'
    : '—';
  const total = Number.isSafeInteger(data.total) && data.total >= 0 ? String(data.total) : '—';
  requireCondition(shown.cards === data.items.length, 'rendered homepage headlines do not match the audited feed');
  requireCondition(shown.publishers === String(publishers.size), 'homepage linked-publisher count is not from the response');
  requireCondition(shown.regions === String(regions.size), 'homepage feed-region count is not from the response');
  requireCondition(shown.total === total, 'homepage available-report count is not from the response');
  requireCondition(shown.share === maxShare, 'homepage publisher-concentration figure is not from the response');
  requireCondition(
    !shown.obsoleteClaim && shown.note.includes('rotates among publishers and regions') &&
      shown.note.includes('not event locations or impartiality'),
    'homepage reintroduced a false live-source claim or lost the coverage limitations'
  );
}

async function waitForNewsTrust(page) {
  await page.waitForFunction(
    () =>
      document
        .querySelector('#news-trust-bar')
        ?.textContent?.includes('21 sources we follow'),
    undefined,
    { timeout: 20_000 }
  );
}

async function verifyHomepage(page) {
  await verifyHomepageSelection(page);
  requireCondition(
    (await page.locator('a[href="/observatory/coverage/"]').count()) > 0,
    'homepage coverage observatory link missing'
  );
}

async function verifyNews(page) {
  const rawResponse = await page.request.get(`${BASE}/news.html`);
  requireCondition(rawResponse.ok(), `news document returned HTTP ${rawResponse.status()}`);
  const rawHtml = await rawResponse.text();
  requireCondition(
    rawHtml.includes('We follow 21 sources'),
    'raw news HTML does not describe the 21-source governed portfolio'
  );
  requireCondition(
    rawHtml.includes('Minnesota Reformer') && rawHtml.includes('CalMatters'),
    'raw news HTML fallback source list is missing admitted subnational sources'
  );

  await page.goto(`${BASE}/news.html`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await page.waitForFunction(
    () => {
      const subtitle = document.querySelector('.news-page-subtitle')?.textContent || '';
      return (
        subtitle.includes('We follow 21 sources') &&
        subtitle.includes('original publisher') &&
        subtitle.includes('headlines only')
      );
    },
    undefined,
    { timeout: 20_000 }
  );
  await page.locator('#news-grid .news-card').first().waitFor({ state: 'visible', timeout: 30_000 });
  // GD-038 F3: coverage detail is behind the "Sources & coverage" disclosure; stories come first.
  await page.locator('#news-sources-coverage summary').click();
  await page.locator('#news-coverage-context').waitFor({ state: 'visible', timeout: 30_000 });
  await waitForNewsTrust(page);

  await page.waitForFunction(() => document.querySelector('#news-context-summary')?.textContent?.includes('Some countries and languages have more coverage than others.'), undefined, { timeout: 20_000 });
  const coverageText = (await page.locator('#news-coverage-context').textContent()) || '';
  requireCondition(
    coverageText.includes('How regions work') &&
      coverageText.includes('Regions group news sources. A story can cover events anywhere in the world.') &&
      coverageText.includes('Some countries and languages have more coverage than others.'),
    'reader coverage context did not render governed scope caveats'
  );
  await page.locator('.news-source-context').first().waitFor({ state: 'attached', timeout: 20_000 });
  const origin = page.locator('.news-origin-context').first();
  await origin.waitFor({ state: 'attached', timeout: 20_000 });
  await origin.locator('summary').click();
  requireCondition((await origin.locator('.news-origin-state').count()) === 1 &&
      (await origin.locator('.news-origin-overlap').count()) === 1,
    'reader article-level origin signals did not render');
  requireCondition(
    (await page.locator('link[data-gd022-reader-bridge]').count()) === 1,
    'reader evidence-bridge stylesheet was not loaded'
  );
}

async function verifyMobileSurface(browser, viewport, label) {
  const context = await browser.newContext({ viewport, isMobile: true, hasTouch: true });
  const page = await context.newPage();

  try {
    await verifyHomepageSelection(page);
    await page.locator('#coverage-explorer').waitFor({ state: 'visible', timeout: 20_000 });
    requireCondition((await page.locator('#globe-hero-container').count()) === 0, `${label} retained retired globe hero`);
    await verifyNoHorizontalOverflow(page, `${label} homepage`);
    await requireTouchTarget(page.locator('header .nav-icon-btn').first(), `${label} primary nav`);

    await page.goto(`${BASE}/news.html`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await page.locator('#news-grid .news-card').first().waitFor({ state: 'visible', timeout: 30_000 });
    await requireTouchTarget(page.locator('#news-sources-coverage summary'), `${label} sources & coverage toggle`);
    await page.locator('#news-sources-coverage summary').click();
    await page.locator('#news-coverage-context').waitFor({ state: 'visible', timeout: 30_000 });
    await waitForNewsTrust(page);
    const sourceContext = page.locator('.news-source-context').first();
    await sourceContext.waitFor({ state: 'attached', timeout: 20_000 });
    await verifyNoHorizontalOverflow(page, `${label} news reader`);
    await requireTouchTarget(page.locator('.region-tab').first(), `${label} region tab`);
    await requireTouchTarget(sourceContext.locator('summary'), `${label} source context disclosure`);
    const originContext = page.locator('.news-origin-context').first();
    await originContext.waitFor({ state: 'attached', timeout: 20_000 });
    await requireTouchTarget(originContext.locator('summary'), `${label} article origin disclosure`);
    await requireTouchTarget(page.locator('.news-read-link').first(), `${label} publisher link`);
  } finally {
    await context.close();
  }
}

async function verifyServiceWorker(browser) {
  // Do not certify a PWA just because the JS file contains the expected cache version. A fresh
  // production browser must receive real Pages headers, register, control and replay its shell.
  const context = await browser.newContext({ serviceWorkers: 'allow' });
  const page = await context.newPage();
  try {
    const types = [
      ['/styles.css', 'text/css'],
      ['/editorial-reader.css', 'text/css'],
      ['/world-desk.css', 'text/css'],
      ['/news.js', 'javascript'],
      ['/site-nav.js', 'javascript'],
      ['/service-worker.js', 'javascript'],
    ];
    for (const [path, expectedType] of types) {
      const response = await page.request.get(`${BASE}${path}`);
      requireCondition(response.ok(), `${path} returned HTTP ${response.status()}`);
      const actualType = response.headers()['content-type'] || '';
      requireCondition(actualType.includes(expectedType), `${path} served ${actualType}, expected ${expectedType}`);
    }

    const response = await page.goto(`${BASE}/index.html`, {
      waitUntil: 'domcontentloaded',
      timeout: 30_000,
    });
    requireCondition(response?.ok(), 'production homepage did not load for service-worker certification');
    const csp = response.headers()['content-security-policy'] || '';
    requireCondition(
      /worker-src\s+[^;]*'self'/.test(csp),
      'production CSP does not permit same-origin service-worker registration'
    );

    const workerUrl = await page.evaluate(async () => {
      if (!('serviceWorker' in navigator)) return null;
      return Promise.race([
        navigator.serviceWorker.ready.then(registration => registration.active?.scriptURL || null),
        new Promise(resolve => setTimeout(() => resolve(null), 15_000)),
      ]);
    });
    requireCondition(
      workerUrl && new URL(workerUrl).pathname === '/service-worker.js',
      'production browser did not register the same-origin service worker'
    );
    await page.waitForFunction(
      () => navigator.serviceWorker.controller?.scriptURL?.endsWith('/service-worker.js'),
      undefined,
      { timeout: 15_000 }
    );
    const cached = await page.evaluate(async () => {
      const names = await caches.keys();
      const cache = await caches.open('globaldeets-cache-v14');
      const shell = await Promise.all(['/index.html', '/news.html', '/source-network.html', '/source-network.js', '/source-network.css', '/article-distribution.js', '/source-discovery.html', '/source-discovery.js', '/source-discovery.css', '/styles.css', '/editorial-reader.css', '/news.js'].map(path => cache.match(path)));
      return { names, complete: shell.every(Boolean) };
    });
    requireCondition(cached.names.includes('globaldeets-cache-v14'), 'production cache v14 did not install');
    requireCondition(cached.complete, 'the production offline shell is incomplete after first install');

    // Browser-context route aborts can prevent navigation before the controlling worker
    // handles the request. Fail the network fetch *inside* the worker to prove its fallback.
    const swTarget = context.serviceWorkers().find(item =>
      new URL(item.url()).pathname === '/service-worker.js'
    );
    requireCondition(swTarget, 'production service worker target is not inspectable');
    await swTarget.evaluate(() => {
      const onlineFetch = self.fetch.bind(self);
      self.__gdOfflineProbeCount = 0;
      self.fetch = (...args) => {
        const value = args[0];
        const target = new URL(typeof value === 'string' ? value : value.url, self.location.href);
        if (target.origin === self.location.origin) {
          self.__gdOfflineProbeCount += 1;
          return Promise.reject(new TypeError('simulated worker network loss'));
        }
        return onlineFetch(...args);
      };
    });
    await page.goto(`${BASE}/news?region=europe`, {
      waitUntil: 'domcontentloaded',
      timeout: 30_000,
    });
    const offlineRequests = await swTarget.evaluate(() => self.__gdOfflineProbeCount);
    requireCondition(offlineRequests > 0, 'production offline fallback did not run');
    requireCondition(
      (await page.title()).includes('World News Feed'),
      'offline clean-route navigation did not load the precached News page'
    );
    requireCondition(
      new URL(page.url()).searchParams.get('region') === 'europe',
      'offline navigation discarded the region query'
    );
    const stylesApplied = await page.evaluate(() =>
      [...document.styleSheets]
        .filter(sheet => sheet.href && /\/(styles|world-desk)\.css$/.test(sheet.href))
        .map(sheet => sheet.cssRules.length)
    );
    requireCondition(
      stylesApplied.length === 2 && stylesApplied.every(n => n > 10),
      'offline production News did not retain the expected stylesheets'
    );
  } finally {
    await context.close();
  }
}

async function verifyDiscovery(page) {
  const authority = await page.request.get(BASE + '/api/news/discovery');
  requireCondition(authority.ok(), 'source discovery authority unavailable');
  requireCondition(/no-store/i.test(authority.headers()['cache-control'] || ''), 'discovery authority must not be cached');
  const payload = await authority.json();
  requireCondition(payload.validation?.valid === true && payload.counts?.monitored > 0 &&
    payload.counts?.research > 0 && payload.counts?.linkOnly > 0, 'source discovery registry is invalid or empty');
  await page.goto(BASE + '/source-discovery.html', {waitUntil:'domcontentloaded',timeout:30000});
  await page.locator('#discovery-status-filter').waitFor({state:'visible'});
  await page.waitForFunction(() => !document.getElementById('discovery-status-filter')?.disabled,undefined,{timeout:20000});
  requireCondition(await page.locator('.discovery-record[data-status="research"]').count() === payload.counts.research &&
    await page.locator('.discovery-record[data-status="link-only"]').count() === payload.counts.linkOnly,
    'discovery view does not preserve research/link-only distinctions');
  await page.locator('#discovery-status-filter').selectOption('monitored');
  requireCondition(await page.locator('.discovery-record[data-status="monitored"]').count() === payload.counts.monitored,
    'discovery monitored inventory does not agree with authority');
  await verifyNoHorizontalOverflow(page, 'global source discovery');
}

async function verifySourceNetwork(page) {
  const response = await page.goto(`${BASE}/source-network.html`, {
    waitUntil: 'domcontentloaded', timeout: 30_000,
  });
  requireCondition(response?.ok(), 'source relationships page is not reachable');
  await page.locator('#sn-status').filter({ hasText: 'Reviewed source registry loaded' })
    .waitFor({ state: 'visible', timeout: 20_000 });
  const sourceCount = await page.locator('#sn-publishers .sn-publisher-btn').count();
  const reportedCount = Number(await page.locator('#sn-count').textContent());
  requireCondition(sourceCount > 0 && sourceCount === reportedCount,
    'source relationships roster does not match the governed source count');
  await page.locator('#sn-publishers .sn-publisher-btn').first().click();
  requireCondition(await page.locator('#sn-inspector .sn-details').count() === 1,
    'source relationship details are not accessible');
  const authority = await page.request.get(BASE + '/api/news/syndication');
  requireCondition(authority.ok(), 'article distribution authority unavailable');
  requireCondition(/no-store/i.test(authority.headers()['cache-control'] || ''), 'article distribution authority must not be cached');
  const distribution = await authority.json();
  requireCondition(distribution.validation?.valid === true && distribution.scope === 'reviewed-article-pairs-only' &&
    Array.isArray(distribution.records), 'article distribution authority invalid');
  const record = distribution.records.find(entry => entry.status === 'active');
  if (record) {
    await page.goto(BASE + '/source-network.html?source=' + encodeURIComponent(record.origin.sourceId),
      { waitUntil: 'domcontentloaded', timeout: 30_000 });
    const visible = page.locator('.sn-distribution .gd-distribution-record').filter({ hasText: record.title });
    await visible.first().waitFor({ state: 'visible', timeout: 20_000 });
    const hrefs = await visible.first().locator('a').evaluateAll(links => links.map(link => link.href));
    requireCondition(hrefs.includes(record.origin.url) && hrefs.includes(record.republication.url),
      'reviewed distribution record does not expose both exact article URLs');
  }
  await verifyNoHorizontalOverflow(page, 'source relationships page');
}
(async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  const page = await context.newPage();

  try {
    await verifyHomepage(page);
    await verifyNews(page);
    await verifySourceNetwork(page);
    await verifyDiscovery(page);
    await verifyServiceWorker(browser);
    await verifyMobileSurface(browser, { width: 390, height: 844 }, 'iPhone-class');
    await verifyMobileSurface(browser, { width: 360, height: 800 }, 'narrow Android-class');
    console.log(
      'Production reader verification passed: desktop + mobile rendered surfaces, source relationships, audited publisher selection, 44px touch targets, raw news HTML, evidence bridge, and live MIME/CSP/service-worker registration/offline shell are current.'
    );
  } finally {
    await context.close();
    await browser.close();
  }
})().catch(error => {
  console.error(error.stack || error.message || error);
  process.exit(1);
});
