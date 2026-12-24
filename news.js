/**
 * GlobalDeets — News Feed Page Renderer
 * Fetches /api/news and renders region-filtered news cards.
 * Governed provenance, admission, coverage and health hydrate independently so
 * observability failures never block the core source-linked news experience.
 */
(function () {
  'use strict';

  const REGIONS = ['global', 'americas', 'europe', 'asia', 'middle-east', 'pacific', 'africa'];
  const REGION_LABELS = {
    global: 'All Regions',
    americas: 'Americas',
    europe: 'Europe',
    asia: 'Asia',
    'middle-east': 'Middle East',
    pacific: 'Pacific',
    africa: 'Africa',
  };
  // Story membership arrives on the news item. This only checks that the server
  // sent a same-site story path. It does not decide which articles belong.

  const RIGHTS_LABELS = {
    'verified-public-use': 'Bounded reuse reviewed',
    'permission-required': 'Publisher permission required',
    'contract-required': 'Licensed/contract path required',
    unknown: 'Reuse rights unresolved',
    prohibited: 'Reuse prohibited',
  };

  let currentRegion = initialRegion();
  let currentOffset = 0;
  const PAGE_SIZE = 24;
  // The core feed gets longer than optional trust panels: a slow panel must never hold the feed.
  const FEED_TIMEOUT_MS = 15_000;
  const TRUST_TIMEOUT_MS = 8_000;
  const API_BASE = ['localhost', '127.0.0.1'].includes(location.hostname)
    ? 'https://globaldeets.com'
    : '';
  let allItems = [];
  let searchTerm = '';
  const EVIDENCE_FILTERS = new Set(['all', 'source-link', 'external-link', 'shared-url', 'no-resolved-link']);
  let evidenceFilter = initialEvidenceFilter();
  let mixPublishers = false;
  try {
    mixPublishers = new URLSearchParams(location.search).get('order') === 'mix';
  } catch {
    // Keep chronological order when URL parsing is unavailable.
  }
  let distributionData = null;
  let distributionGeneration = 0;
  let feedSourceFingerprint = null;
  let sourceById = new Map();
  let admissionById = new Map();
  let coverageData = null;
  let healthData = null;
  // GD-038 (F4): every feed request carries its own generation and region. A response is applied
  // only if it is still the newest request, so a slow earlier region can never overwrite a later
  // selection. Region resets abort the superseded request; "load more" never runs concurrently.
  let feedGeneration = 0;
  let feedController = null;
  let appendInFlight = false;
  let feedState = 'loading'; // 'loading' | 'ready' | 'error'
  let feedErrorKind = null;
  let feedRetrievedAt = null;
  let feedOfflineCopyAt = null;
  // functions/api/news.js caches the assembled feed for CACHE_TTL_SECONDS (900s).
  const SERVER_CACHE_MAX_MINUTES = 15;
  // Coverage context shows "unavailable" only after both of its inputs have actually settled.
  const coverageSettled = { coverage: false, admission: false };

  const preferences = new Set();
  let personal = false;

  function drawChoices(id, choices) {
    const box = document.getElementById(id);
    if (!box) return;
    if (!choices.length) {
      box.textContent = 'Publisher list unavailable. Region choices still work.';
      return;
    }
    box.replaceChildren(...choices.map(([value, name]) => {
      const label = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.value = value;
      input.checked = preferences.has(value);
      label.append(input, name);
      return label;
    }));
  }

  function refreshDesk() {
    const toggle = document.getElementById('my-toggle');
    if (!toggle) return;
    toggle.disabled = !preferences.size;
    toggle.textContent = personal ? 'Show all stories' : 'Show my stories';
    document.getElementById('my-desk-state').textContent = preferences.size
      ? (personal ? ' · On · ' : ' · ') + preferences.size + ' selected' : '';
  }

  function setPersonal(on) {
    personal = on && preferences.size > 0;
    const panel = document.getElementById('my-desk');
    if (panel) {
      panel.open = false;
      panel.querySelector('summary').focus({ preventScroll: true });
    }
    try {
      const url = new URL(location.href);
      url.hash = personal ? 'my-desk' : '';
      history.replaceState(history.state, '', url);
    } catch { /* Filtering can still work without history. */ }
    refreshDesk();
    renderVisibleCards();
    updateStatus();
  }

  function bindDesk() {
    const panel = document.getElementById('my-desk');
    if (!panel) return;
    const key = 'globaldeets.desk.v1';
    const status = document.getElementById('my-storage');
    const unavailable = 'Storage unavailable. Changes apply to this page only.';
    try {
      const saved = JSON.parse(localStorage.getItem(key) || '[]');
      if (Array.isArray(saved)) {
        for (const value of saved) {
          if (typeof value === 'string' && (/^publisher:[a-z0-9-]{1,100}$/.test(value) ||
            REGIONS.slice(1).some(region => value === 'region:' + region))) preferences.add(value);
        }
      }
    } catch { status.textContent = unavailable; }

    function save() {
      try {
        if (preferences.size) localStorage.setItem(key, JSON.stringify([...preferences]));
        else localStorage.removeItem(key);
        status.textContent = preferences.size ? 'Saved in this browser.' : 'Choices cleared.';
      } catch { status.textContent = unavailable; }
      if (personal && !preferences.size) setPersonal(false);
      else {
        refreshDesk();
        if (personal) {
          renderVisibleCards();
          updateStatus();
        }
      }
    }

    drawChoices('my-regions', REGIONS.slice(1).map(region => ['region:' + region, REGION_LABELS[region]]));
    panel.hidden = false;
    if (location.hash === '#my-desk') {
      personal = preferences.size > 0;
      panel.open = !personal;
    }
    panel.addEventListener('change', event => {
      const input = event.target;
      if (input.type !== 'checkbox') return;
      if (input.checked) preferences.add(input.value);
      else preferences.delete(input.value);
      save();
    });
    document.getElementById('my-toggle').addEventListener('click', () => setPersonal(!personal));
    document.getElementById('my-reset').addEventListener('click', () => {
      preferences.clear();
      panel.querySelectorAll('input').forEach(input => { input.checked = false; });
      save();
    });
    refreshDesk();
  }

  // Compare equal scopes (first pages) separately from publication-time
  // filtering, which may include additional pages loaded during this visit.
  const visitKey = 'globaldeets.visits.v1';
  const previousPages = new Map();
  let firstPage = null;
  let newerOnly = false;
  let storageIssue = false;

  function readVisits() {
    try {
      const raw = localStorage.getItem(visitKey);
      if (!raw) return null;
      const saved = JSON.parse(raw);
      if (saved && typeof saved === 'object' && !Array.isArray(saved)) return saved;
    } catch { storageIssue = true; }
    return null;
  }

  function validPage(page) {
    return page && Number.isSafeInteger(page.at) && page.at > 0 && page.at <= Date.now() &&
      Array.isArray(page.ids) && page.ids.length <= PAGE_SIZE &&
      page.ids.every(id => typeof id === 'string' && /^[a-z0-9-]{1,100}$/.test(id)) &&
      REGIONS.every(key => Number.isInteger(page.counts?.[key]) &&
        page.counts[key] >= 0 && page.counts[key] <= PAGE_SIZE);
  }

  function captureVisit(items) {
    if (feedOfflineCopyAt || !items.length || items.length > PAGE_SIZE ||
      !items.every(item => REGIONS.includes(item?.region) && typeof item.sourceId === 'string' &&
        /^[a-z0-9-]{1,100}$/.test(item.sourceId) && safeHref(item.sourceUrl))) return;
    const counts = Object.fromEntries(REGIONS.map(key => [key, 0]));
    for (const item of items) counts[item.region]++;
    firstPage = { at: feedRetrievedAt.getTime(), counts, ids: [...new Set(items.map(item => item.sourceId))] };
    saveVisit(false);
  }

  function saveVisit(enable) {
    const saved = readVisits();
    if (!enable && !saved) return;
    const pages = saved || {};
    if (firstPage) {
      const old = pages[currentRegion];
      if (!previousPages.has(currentRegion)) {
        previousPages.set(currentRegion, validPage(old) && old.at < firstPage.at ? old : null);
      }
      pages[currentRegion] = firstPage;
    }
    try {
      localStorage.setItem(visitKey, JSON.stringify(pages));
      storageIssue = false;
    } catch { storageIssue = true; }
  }

  function isNewer(item) {
    const last = previousPages.get(currentRegion);
    const time = Date.parse(item.published);
    return Boolean(item.feedDated === true && last && time > last.at && time <= feedRetrievedAt?.getTime());
  }

  function updateVisit() {
    const dialog = document.getElementById('visit-dialog');
    if (!dialog) return;
    const enabled = Boolean(readVisits());
    const prior = previousPages.get(currentRegion);
    const ready = feedState === 'ready' && firstPage && !feedOfflineCopyAt;
    const compare = enabled && ready && prior;
    const open = document.getElementById('visit-open');
    const reports = compare ? allItems.filter(isNewer) : [];
    open.hidden = !enabled && !newerOnly;
    open.textContent = newerOnly ? 'Newer only · Change' : compare
      ? reports.length + ' newer · Catch up' : 'Since your last visit';
    document.getElementById('visit-switch').textContent = enabled
      ? 'Turn off and erase visits' : 'Enable catch-up';
    document.getElementById('visit-report').hidden = !compare;
    let note = 'Enable catch-up to compare future News visits in this browser. Each feed region has its own starting point.';
    if (enabled) {
      note = !ready ? 'Waiting for a complete online feed page. Empty, unavailable or saved copies cannot start a comparison.'
        : prior ? REGION_LABELS[currentRegion] + ' · Published after ' + new Date(prior.at).toLocaleString() +
          '. Counts cover loaded stories before filters. Only confirmed feed dates up to retrieval time count.'
          : 'Starting point saved for ' + REGION_LABELS[currentRegion] + '. Come back to News to see changes.';
    }
    document.getElementById('visit-note').textContent = storageIssue
      ? 'Browser storage unavailable. Changes could not be saved.' : note;
    if (!compare) return;
    const matched = reports.filter(matchesDesk).length;
    document.getElementById('visit-count').textContent = reports.length + ' newer of ' +
      allItems.length + ' loaded' + (preferences.size ? ' · ' + matched + ' match My World Desk' : '');
    document.getElementById('visit-filter').textContent = newerOnly ? 'Remove time filter' : 'Show newer reports';
    const added = firstPage.ids.filter(id => !prior.ids.includes(id));
    const names = added.map(id => allItems.find(item => item.sourceId === id)?.source || id);
    document.getElementById('visit-publishers').textContent = added.length
      ? 'Publishers absent from the previous first page · ' + names.join(', ')
      : 'No additional publishers on this first page.';
    const rows = REGIONS.filter(key => firstPage.counts[key] || prior.counts[key]).map(key => {
      const li = document.createElement('li');
      const value = document.createElement('strong');
      value.textContent = prior.counts[key] + ' → ' + firstPage.counts[key];
      li.append(key === 'global' ? 'Global feeds' : REGION_LABELS[key], value);
      return li;
    });
    document.getElementById('visit-regions').replaceChildren(...rows);
  }

  function bindVisit() {
    const dialog = document.getElementById('visit-dialog');
    if (!dialog) return;
    function show() {
      updateVisit();
      dialog.showModal();
    }
    document.getElementById('visit-setup').addEventListener('click', show);
    document.getElementById('visit-open').addEventListener('click', show);
    document.getElementById('visit-switch').addEventListener('click', () => {
      if (readVisits()) {
        try {
          localStorage.removeItem(visitKey);
          previousPages.clear();
          newerOnly = false;
          storageIssue = false;
          renderVisibleCards();
          updateStatus();
        } catch { storageIssue = true; }
      } else saveVisit(true);
      updateVisit();
    });
    document.getElementById('visit-filter').addEventListener('click', () => {
      newerOnly = !newerOnly;
      dialog.close();
      renderVisibleCards();
      updateStatus();
      document.getElementById('visit-open').focus();
    });
    dialog.addEventListener('close', () => {
      if (location.hash === '#catch-up') {
        history.replaceState(history.state, '', location.pathname + location.search);
        document.querySelector('#my-desk > summary')?.focus({ preventScroll: true });
      }
    });
    window.addEventListener('hashchange', () => {
      if (location.hash === '#catch-up') show();
      else if (dialog.open) dialog.close();
    });
    if (location.hash === '#catch-up') show();
  }

  function matchesDesk(item) {
    return preferences.has('region:' + item.region) || preferences.has('publisher:' + item.sourceId);
  }

  function bindZuluReader() {
    const dialog = document.getElementById('zu-reader');
    if (!dialog) return;
    const list = document.getElementById('zu-list');
    const status = document.getElementById('zu-status');
    const retry = document.getElementById('zu-retry');
    let active;
    function clear() {
      active?.abort();
      active = null;
      list.replaceChildren();
    }
    async function show() {
      clear();
      if (!dialog.open) dialog.showModal();
      dialog.scrollTop = 0;
      status.textContent = 'Loading isiZulu headlines…';
      retry.hidden = true;
      const controller = new AbortController();
      active = controller;
      const timer = setTimeout(() => controller.abort(), 12000);
      try {
        const response = await fetch('/api/news/isolezwe', { cache:'no-store', signal:controller.signal });
        if (!response.ok || response.headers.has('X-GlobalDeets-Offline-Copy')) throw Error();
        const data = await response.json();
        if (active !== controller || !dialog.open) return;
        if (data.notice !== '© Independent Online. All rights reserved.' ||
            !Array.isArray(data.items) || !data.items.length || data.items.length > 10) throw Error();
        const links = data.items.map(item => {
          const url = new URL(item.href);
          if (url.origin !== 'https://isolezwe.co.za' || url.username || url.password ||
              url.pathname === '/' || typeof item.headline !== 'string' || !item.headline.trim() ||
              item.headline.length > 500) throw Error();
          const li = document.createElement('li');
          const link = document.createElement('a');
          link.href = url.href;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          link.textContent = item.headline;
          li.append(link);
          return li;
        });
        list.replaceChildren(...links);
        status.textContent = '';
      } catch {
        if (active !== controller) return;
        status.textContent = 'Headlines unavailable. Visit Isolezwe directly or try again.';
        retry.hidden = false;
      } finally { clearTimeout(timer); }
    }
    retry.addEventListener('click', show);
    window.addEventListener('offline', () => {
      clear();
      status.textContent = 'Reconnect to read Isolezwe headlines.';
      retry.hidden = false;
    });
    dialog.addEventListener('close', () => {
      clear();
      if (location.hash === '#isolezwe') history.replaceState(history.state,'',location.pathname + location.search);
    });
    window.addEventListener('hashchange', () => {
      if (location.hash === '#isolezwe') show();
      else if (dialog.open) dialog.close();
    });
    if (location.hash === '#isolezwe') show();
  }

  function init() {
    bindZuluReader();
    bindDesk();
    bindVisit();
    bindComparison();
    installReaderBridgeStyles();
    renderTabs();
    bindSearch();
    bindEvidenceFilter();
    const order = document.getElementById('news-order');
    if (order) {
      order.value = mixPublishers ? 'mix' : 'latest';
      order.addEventListener('change', () => {
        mixPublishers = order.value === 'mix';
        syncRegionToUrl();
        renderVisibleCards();
        updateStatus();
      });
    }
    document.getElementById('news-grid')?.addEventListener('click', event => {
      const target = event.target instanceof window.Element ? event.target : event.target?.parentElement;
      const link = target?.closest?.('a.news-context-link');
      if (!link) return;
      recordStoryMeasurement('story-context-opened', link.getAttribute('data-story-key'));
    });
    loadNews(true);
    hydrateTrustSurface();
    refreshDistribution();
    window.addEventListener('offline', () => {
      distributionGeneration++;
      distributionData = null;
      if (document.getElementById('compare-dialog')?.open) showComparison();
      if (document.querySelector('.news-distribution-context')) renderVisibleCards();
    });
    window.addEventListener('online', refreshDistribution);
    document.getElementById('load-more-btn')?.addEventListener('click', () => loadNews(false));
  }

  async function refreshDistribution() {
    const generation = ++distributionGeneration;
    const data = await window.GDDistribution?.load();
    if (generation !== distributionGeneration) return;
    const hadRenderedEvidence = Boolean(document.querySelector('.news-distribution-context'));
    distributionData = data || null;
    const hasMatches = distributionData?.sourceFingerprint === feedSourceFingerprint &&
      !feedOfflineCopyAt && allItems.some(item => window.GDDistribution.matches(distributionData, item).length);
    if (hadRenderedEvidence || hasMatches) renderVisibleCards();
  }

  function initialRegion() {
    try {
      const requested = new URLSearchParams(location.search).get('region');
      return REGIONS.includes(requested) ? requested : 'global';
    } catch {
      return 'global';
    }
  }

  function initialEvidenceFilter() {
    try {
      const requested = new URLSearchParams(location.search).get('signal') || 'all';
      return EVIDENCE_FILTERS.has(requested) ? requested : 'all';
    } catch { return 'all'; }
  }

  function syncRegionToUrl() {
    try {
      const url = new URL(location.href);
      if (currentRegion === 'global') url.searchParams.delete('region');
      else url.searchParams.set('region', currentRegion);
      if (evidenceFilter === 'all') url.searchParams.delete('signal');
      else url.searchParams.set('signal', evidenceFilter);
      if (mixPublishers) url.searchParams.set('order', 'mix');
      else url.searchParams.delete('order');
      history.replaceState(history.state, '', url);
    } catch {
      // Shareable URLs are a convenience; the feed works without them.
    }
  }

  function installReaderBridgeStyles() {
    if (document.querySelector('link[data-gd022-reader-bridge]')) return;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = '/news-reader-bridge.css';
    link.dataset.gd022ReaderBridge = 'true';
    document.head.appendChild(link);
  }

  function bindSearch() {
    const input = document.getElementById('news-search');
    if (!input) return;
    input.addEventListener('input', () => {
      searchTerm = input.value.trim().toLowerCase();
      renderVisibleCards();
      updateStatus();
    });
  }

  function bindEvidenceFilter() {
    const select = document.getElementById('news-evidence-filter');
    if (!select) return;
    select.value = evidenceFilter;
    select.addEventListener('change', () => {
      evidenceFilter = EVIDENCE_FILTERS.has(select.value) ? select.value : 'all';
      syncRegionToUrl();
      renderVisibleCards();
      updateStatus();
    });
  }

  function matchesEvidenceFilter(item) {
    if (evidenceFilter === 'all') return true;
    const trace = item?.feedOriginHint;
    const status = trace?.version === 'gd052-feed-origin-v1' ? trace.status : null;
    if (evidenceFilter === 'source-link') {
      return status === 'same-article-host-reference' || status === 'external-host-reference';
    }
    if (evidenceFilter === 'external-link') return status === 'external-host-reference';
    if (evidenceFilter === 'shared-url') {
      const overlap = item?.exactLinkOverlap;
      return overlap?.matchType === 'exact-article-url' &&
        Number.isInteger(overlap.distinctPublisherCount) &&
        overlap.distinctPublisherCount >= 2 && overlap.distinctPublisherCount <= 21 &&
        Array.isArray(overlap.otherPublishers) &&
        overlap.otherPublishers.length === overlap.distinctPublisherCount - 1;
    }
    // This filter means no *resolved feed marker*, not no other reporting origin.
    return !['same-article-host-reference', 'external-host-reference'].includes(status);
  }

  // Preserve the editorial source-and-coverage disclosure already rendered by HTML.
  // Source health and admission details are hydrated independently below.

  class FeedRequestError extends Error {
    constructor(kind, message) {
      super(message);
      this.kind = kind; // 'timeout' | 'offline' | 'upstream' | 'aborted'
    }
  }

  async function fetchJson(path, { timeoutMs = TRUST_TIMEOUT_MS, signal } = {}) {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    const onOuterAbort = () => controller.abort();
    signal?.addEventListener('abort', onOuterAbort, { once: true });
    try {
      const response = await fetch(`${API_BASE}${path}`, {
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      if (!response.ok) {
        // A worker-generated cache miss is not an upstream 503, even if navigator.onLine is true.
        if (response.headers.get('X-GlobalDeets-Offline-Miss') === '1') {
          throw new FeedRequestError('offline', `${path}: offline with no saved copy`);
        }
        throw new FeedRequestError('upstream', `${path}: HTTP ${response.status}`);
      }
      const data = await response.json();
      // The service worker marks API responses it replays from cache while offline.
      const offlineCopy = response.headers.get('X-GlobalDeets-Offline-Copy');
      if (offlineCopy && data && typeof data === 'object') {
        Object.defineProperty(data, 'offlineCopyAt', { value: offlineCopy, enumerable: false });
      }
      return data;
    } catch (error) {
      if (error instanceof FeedRequestError) throw error;
      if (timedOut) throw new FeedRequestError('timeout', `${path}: no response in ${timeoutMs}ms`);
      if (signal?.aborted) throw new FeedRequestError('aborted', `${path}: superseded`);
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        throw new FeedRequestError('offline', `${path}: browser is offline`);
      }
      throw new FeedRequestError('upstream', `${path}: ${error?.message || 'network error'}`);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onOuterAbort);
    }
  }

  // GD-038 (F5): each trust panel resolves on its own deadline and renders as soon as it lands.
  // A hung endpoint degrades only its own panel; it never delays the others or the core feed.
  function hydrateTrustSurface() {
    return Promise.allSettled([
      settle(fetchJson('/api/news/sources'), applySources),
      settle(fetchJson('/api/news/admission'), applyAdmission),
      settle(fetchJson('/api/news/coverage'), applyCoverage),
      settle(fetchJson('/api/news/health'), applyHealth),
    ]);
  }

  function settle(promise, apply) {
    return promise.then(
      value => apply({ status: 'fulfilled', value }),
      reason => apply({ status: 'rejected', reason })
    );
  }

  function applySources(sourcesResult) {
    if (sourcesResult.status === 'fulfilled') {
      const sourceData = sourcesResult.value;
      const sources = Array.isArray(sourceData.sources) ? sourceData.sources : [];
      sourceById = new Map(sources.map(source => [source.sourceId, source]));
      const count = document.getElementById('news-source-count');
      if (count) {
        count.textContent = `${sourceData.totalSources ?? sources.length} source endpoints in the live contract`;
      }
      const sourceNote = document.querySelector('.news-source-inventory .news-sources-note');
      if (sourceNote) {
        const names = sources.map(source => source.name).filter(Boolean);
        sourceNote.textContent = names.length
          ? `Sources: ${names.join(' · ')}`
          : 'Source inventory available in the Observatory.';
      }
    } else {
      const count = document.getElementById('news-source-count');
      if (count) count.textContent = 'Source inventory temporarily unavailable';
      console.warn('GlobalDeets source inventory unavailable:', sourcesResult.reason);
    }
    drawChoices('my-publishers', [...sourceById.values()]
      .filter(source => source.name && /^[a-z0-9-]{1,100}$/.test(source.sourceId || ''))
      .map(source => ['publisher:' + source.sourceId, String(source.name)])
      .sort((a, b) => a[1].localeCompare(b[1])));
    renderVisibleCards();
  }

  function applyAdmission(admissionResult) {
    if (admissionResult.status === 'fulfilled') {
      const admissionData = admissionResult.value;
      const admissions = Array.isArray(admissionData.liveAdmissions) ? admissionData.liveAdmissions : [];
      admissionById = new Map(admissions.map(entry => [entry.sourceId, entry]));
      window.__globalDeetsAdmissionSummary = admissionData.summary || null;
    } else {
      console.warn('GlobalDeets source admission unavailable:', admissionResult.reason);
    }
    coverageSettled.admission = true;
    renderCoverageContext();
    renderVisibleCards();
  }

  function applyCoverage(coverageResult) {
    if (coverageResult.status === 'fulfilled') {
      coverageData = coverageResult.value;
    } else {
      console.warn('GlobalDeets coverage context unavailable:', coverageResult.reason);
    }
    coverageSettled.coverage = true;
    renderCoverageContext();
  }

  function applyHealth(healthResult) {
    if (healthResult.status === 'fulfilled') {
      healthData = healthResult.value;
      const healthNode = document.getElementById('news-health-status');
      if (healthNode) {
        const healthy = Number.isFinite(healthData.healthySources) ? healthData.healthySources : '—';
        const total = Number.isFinite(healthData.totalSources) ? healthData.totalSources : '—';
        healthNode.textContent = `${healthy}/${total} endpoints healthy · checked ${formatSnapshotTime(healthData.generatedAt)}`;
      }
      renderAlerts();
    } else {
      const healthNode = document.getElementById('news-health-status');
      if (healthNode) healthNode.textContent = 'Health snapshot temporarily unavailable';
      console.warn('GlobalDeets health snapshot unavailable:', healthResult.reason);
    }
  }

  function renderCoverageContext() {
    const summary = document.getElementById('news-context-summary');
    const gaps = document.getElementById('news-context-gaps');
    if (!summary || !gaps) return;

    const admissionSummary = window.__globalDeetsAdmissionSummary;
    if (!coverageData && !admissionSummary) {
      if (!coverageSettled.coverage || !coverageSettled.admission) return;
      summary.textContent =
        'Coverage context is temporarily unavailable. Headlines and original publisher links remain available.';
      gaps.replaceChildren();
      return;
    }

    const region =
      currentRegion === 'global'
        ? null
        : Array.isArray(coverageData?.regions)
          ? coverageData.regions.find(item => item.region === currentRegion)
          : null;
    const pieces = [];
    if (region) {
      pieces.push(`${region.sourceCount ?? '—'} source endpoints route into ${REGION_LABELS[currentRegion]}`);
      if (Number.isFinite(region.languageCount)) {
        pieces.push(
          `${region.languageCount} source language${region.languageCount === 1 ? '' : 's'} represented`
        );
      }
    } else if (Number.isFinite(coverageData?.totalSources)) {
      pieces.push(`${coverageData.totalSources} live source endpoints across the portfolio`);
    }
    if (Number.isFinite(admissionSummary?.reviewedSources)) {
      pieces.push(`${admissionSummary.reviewedSources} rights records reviewed`);
    }
    if (Array.isArray(admissionSummary?.unknownRightsSourceIds)) {
      pieces.push(
        `${admissionSummary.unknownRightsSourceIds.length} reviewed rights state${admissionSummary.unknownRightsSourceIds.length === 1 ? '' : 's'} still unresolved`
      );
    }
    summary.textContent = pieces.length
      ? pieces.join(' · ')
      : 'Governed source and coverage records are available.';

    const relevant = relevantCoverageGaps(coverageData?.gaps);
    gaps.replaceChildren(
      ...relevant.map(gap => {
        const item = document.createElement('div');
        item.className = 'news-context-gap';
        item.dataset.severity = gap.severity || 'info';
        const label = gap.detail || gap.type || gap.id || 'Coverage limitation';
        item.innerHTML = `<span class="news-context-gap-label">${escapeHtml(label)}</span>${gap.nextAction ? `<span class="news-context-gap-action">${escapeHtml(gap.nextAction)}</span>` : ''}`;
        return item;
      })
    );
  }

  function relevantCoverageGaps(value) {
    const gaps = Array.isArray(value) ? value : [];
    const regional =
      currentRegion === 'global'
        ? gaps
        : gaps.filter(
            gap => !gap.region || gap.region === currentRegion || gap.routingRegion === currentRegion
          );
    return regional
      .filter(gap => gap && (gap.severity === 'high' || gap.severity === 'medium'))
      .slice(0, 3);
  }

  function formatSnapshotTime(iso) {
    if (!iso) return 'time unavailable';
    const date = new Date(iso);
    const ageMs = Date.now() - date.getTime();
    if (Number.isNaN(ageMs)) return 'time unavailable';
    if (ageMs < 60_000) return 'just now';
    if (ageMs < 3_600_000) return `${Math.max(1, Math.round(ageMs / 60_000))}m ago`;
    if (ageMs < 86_400_000) return `${Math.round(ageMs / 3_600_000)}h ago`;
    return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  }

  function renderTabs() {
    const tabBar = document.getElementById('region-tabs');
    if (!tabBar) return;
    tabBar.innerHTML = REGIONS.map(
      r => `
      <button type="button" class="region-tab${r === currentRegion ? ' active' : ''}" data-region="${r}" aria-pressed="${r === currentRegion}">${REGION_LABELS[r]}</button>`
    ).join('');
    // A deep-linked region may sit off-screen in the phone's single scrolling row.
    tabBar.querySelector('.region-tab.active')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    tabBar.addEventListener('click', e => {
      const btn = e.target.closest('.region-tab');
      if (!btn || btn.classList.contains('active')) return;
      currentRegion = btn.dataset.region;
      searchTerm = '';
      const searchInput = document.getElementById('news-search');
      if (searchInput) searchInput.value = '';
      tabBar.querySelectorAll('.region-tab').forEach(b => {
        b.classList.toggle('active', b === btn);
        b.setAttribute('aria-pressed', String(b === btn));
      });
      syncRegionToUrl();
      renderCoverageContext();
      loadNews(true);
    });
  }

  function loadNews(reset) {
    const grid = document.getElementById('news-grid');
    const loadBtn = document.getElementById('load-more-btn');

    if (reset) {
      // A new selection supersedes everything in flight, including an unfinished "load more".
      feedController?.abort();
      currentOffset = 0;
      allItems = [];
      appendInFlight = false;
      firstPage = null;
      newerOnly = false;
      feedState = 'loading';
      // A region switch must not retain the previous region's saved-copy or retrieval label.
      feedRetrievedAt = null;
      feedOfflineCopyAt = null;
      feedErrorKind = null;
      if (grid) {
        grid.setAttribute('aria-busy', 'true');
        grid.innerHTML = '<div class="news-skeleton"></div>'.repeat(6);
      }
      if (loadBtn) loadBtn.classList.add('js-hidden');
      setLoadMoreNote('');
      updateStatus();
      renderAlerts();
    } else {
      if (appendInFlight || feedState !== 'ready') return;
      appendInFlight = true;
      setLoadMoreNote('');
    }

    const generation = ++feedGeneration;
    const request = { region: currentRegion, offset: currentOffset, reset };
    const controller = new AbortController();
    feedController = controller;
    if (loadBtn) loadBtn.disabled = true;

    const path = `/api/news?region=${encodeURIComponent(request.region)}&limit=${PAGE_SIZE}&offset=${request.offset}`;
    fetchJson(path, { timeoutMs: FEED_TIMEOUT_MS, signal: controller.signal })
      .then(data => {
        if (generation !== feedGeneration || request.region !== currentRegion) return;
        const items = Array.isArray(data?.items) ? data.items : [];
        allItems = request.reset ? items : [...allItems, ...items];
        currentOffset = request.offset + items.length;
        feedState = 'ready';
        window.__globalDeetsNewsTotal = data.total;
        window.__globalDeetsNewsCached = data.cached;
        window.__globalDeetsNewsAdmissionFingerprint = data.admissionFingerprint;
        window.__globalDeetsNewsDisplayPolicyVersion = data.displayPolicyVersion;
        window.__globalDeetsNewsRegion = request.region;
        feedRetrievedAt = new Date();
        feedOfflineCopyAt = data.offlineCopyAt || (request.reset ? null : feedOfflineCopyAt);
        if (request.reset) captureVisit(items);
        if (feedOfflineCopyAt) newerOnly = false;
        feedSourceFingerprint = data.sourceFingerprint || null;
        renderVisibleCards();
        updateStatus();
        renderAlerts();
        if (loadBtn) {
          loadBtn.disabled = false;
          const total = Number.isFinite(data.total) ? data.total : null;
          const exhausted = total != null ? currentOffset >= total : items.length < PAGE_SIZE;
          loadBtn.classList.toggle('js-hidden', exhausted);
        }
      })
      .catch(error => {
        if (generation !== feedGeneration || error?.kind === 'aborted') return;
        console.error('News fetch failed:', error);
        if (loadBtn) loadBtn.disabled = false;
        if (request.reset) {
          feedState = 'error';
          feedErrorKind = error?.kind || 'upstream';
          renderVisibleCards();
          updateStatus();
        } else {
          setLoadMoreNote(
            `${failureMessage(error?.kind)} The stories already shown are unchanged.`
          );
        }
      })
      .finally(() => {
        if (generation !== feedGeneration) return;
        if (!request.reset) appendInFlight = false;
        grid?.removeAttribute('aria-busy');
      });
  }

  function failureMessage(kind) {
    if (kind === 'offline') return 'You appear to be offline, so new stories could not be loaded.';
    if (kind === 'timeout') return 'The news service did not respond in time.';
    return 'The news service returned an error.';
  }

  function setLoadMoreNote(text) {
    let note = document.getElementById('load-more-note');
    if (!note && text) {
      const loadBtn = document.getElementById('load-more-btn');
      if (!loadBtn) return;
      note = document.createElement('p');
      note.id = 'load-more-note';
      note.className = 'news-load-more-note';
      note.setAttribute('role', 'status');
      loadBtn.insertAdjacentElement('afterend', note);
    }
    if (note) note.textContent = text;
  }

  function renderErrorState(grid) {
    const wrapper = document.createElement('div');
    wrapper.className = 'news-error';
    wrapper.dataset.failure = feedErrorKind;
    wrapper.setAttribute('role', 'alert');
    const message = document.createElement('p');
    message.textContent = `${failureMessage(feedErrorKind)} No stories are shown for ${REGION_LABELS[currentRegion]} right now. This is a loading problem, not a sign that nothing is happening.`;
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.textContent = 'Try again';
    retry.addEventListener('click', () => loadNews(true));
    wrapper.append(message, retry);
    grid.replaceChildren(wrapper);
  }

  function renderEmptyState(grid) {
    const empty = document.createElement('div');
    empty.className = 'news-empty';
    const message = document.createElement('p');
    if (newerOnly && allItems.length) {
      message.textContent = 'No newer loaded reports match these filters. Try loading more or remove the time filter.';
      const clear = document.createElement('button');
      clear.type = 'button';
      clear.textContent = 'Remove time filter';
      clear.addEventListener('click', () => {
        newerOnly = false;
        renderVisibleCards();
        updateStatus();
        document.getElementById('visit-open').focus();
      });
      empty.append(message, clear);
    } else if (personal && allItems.length) {
      message.textContent = 'No loaded stories match My World Desk and the current filters. Try loading more or turn off My World Desk.';
      const clear = document.createElement('button');
      clear.type = 'button';
      clear.textContent = 'Turn off My World Desk';
      clear.addEventListener('click', () => setPersonal(false));
      empty.append(message, clear);
    } else if (evidenceFilter !== 'all' && allItems.length) {
      empty.dataset.state = 'no-evidence-matches';
      message.textContent = 'No loaded stories match this evidence lens and search. This does not establish that the signal is absent from other reports or older snapshots.';
      const clear = document.createElement('button');
      clear.type = 'button';
      clear.textContent = 'Clear filters';
      clear.addEventListener('click', () => {
        evidenceFilter = 'all';
        searchTerm = '';
        const select = document.getElementById('news-evidence-filter');
        if (select) select.value = 'all';
        const input = document.getElementById('news-search');
        if (input) input.value = '';
        syncRegionToUrl();
        renderVisibleCards();
        updateStatus();
      });
      empty.append(message, clear);
    } else if (searchTerm && allItems.length) {
      empty.dataset.state = 'no-matches';
      message.textContent = `None of the ${allItems.length} loaded stories match “${searchTerm}”. The filter only searches stories already loaded on this page.`;
      const clear = document.createElement('button');
      clear.type = 'button';
      clear.textContent = 'Clear filter';
      clear.addEventListener('click', () => {
        searchTerm = '';
        const input = document.getElementById('news-search');
        if (input) input.value = '';
        renderVisibleCards();
        updateStatus();
        input?.focus();
      });
      empty.append(message, clear);
    } else {
      empty.dataset.state = 'empty';
      message.textContent = `Our current sources have no recent stories routed to ${REGION_LABELS[currentRegion]}. That reflects our source coverage, not a lack of events.`;
      empty.append(message);
    }
    // Keep free-text searches local. Only pass the validated region.
    const discovery = document.createElement('a');
    discovery.className = 'news-read-link';
    discovery.href = 'source-discovery.html?status=all' +
      (currentRegion === 'global' ? '' : '&region=' + encodeURIComponent(currentRegion));
    discovery.textContent = currentRegion === 'global'
      ? 'Browse publishers by language and region'
      : 'Browse publishers in ' + REGION_LABELS[currentRegion];
    empty.append(discovery);
    grid.replaceChildren(empty);
  }

  function renderCards(grid, items, reset) {
    if (!grid) return;
    if (feedState === 'loading') return;
    if (feedState === 'error') {
      renderErrorState(grid);
      return;
    }
    if (reset) grid.innerHTML = '';
    if (!items.length && reset) {
      renderEmptyState(grid);
      return;
    }
    const fragment = document.createDocumentFragment();
    items.forEach(item => fragment.appendChild(buildCard(item)));
    grid.appendChild(fragment);
  }

  // Card order (GD-038 F3): headline → publisher and publication time → permitted supporting
  // text → the publisher action. Labels appear only when they change how the card should be read.
  function buildCard(item) {
    const card = document.createElement('article');
    card.className = 'news-card';
    const pubTime = formatTime(item.published);
    const dateAttr = item.published ? ` datetime="${escapeAttr(item.published)}"` : '';
    const headlineLinkOnly = item.displayMode === 'headline-link';
    const provenance = sourceById.get(item.sourceId) || null;
    const admission = admissionById.get(item.sourceId) || null;
    const href = safeHref(item.sourceUrl);
    const source = item.source || 'the publisher';
    const headline = escapeHtml(item.headline || 'Untitled story');
    const originalLang = escapeHtml(String(item.originalLang || '').toUpperCase());
    const originalHeadline =
      item.translated === true && typeof item.originalHeadline === 'string' && item.originalHeadline.trim()
        ? item.originalHeadline.trim()
        : '';
    const originalLangCode = /^[a-z]{2,3}$/i.test(item.originalLang || '') ? item.originalLang : '';
    const storyHref = storyContextHref(item);
    const provenanceHref = /^[a-z0-9-]+$/.test(item.sourceId || '')
      ? `source-network.html?source=${encodeURIComponent(item.sourceId)}` : null;

    const flags = [];
    if (headlineLinkOnly) {
      flags.push(
        '<span class="news-source-badge news-source-badge--restricted">Headline only</span>'
      );
    } else if (item.translated) {
      flags.push(
        `<span class="news-mt-badge">Machine-translated from ${originalLang || 'another language'}</span>`
      );
    } else if (item.originalLang && item.originalLang !== 'en') {
      flags.push(
        `<span class="news-mt-badge news-mt-badge--failed">Original language: ${originalLang}; not translated</span>`
      );
    }
    const summaryHtml =
      typeof item.summary === 'string' && item.summary.trim()
        ? `<p class="news-summary">${escapeHtml(item.summary)}</p>`
        : '';
    const regionLabel = item.region === 'global' ? 'Global' : REGION_LABELS[item.region];

    card.innerHTML = `
      <h2 class="news-headline">${
        href
          ? `<a href="${escapeAttr(href)}" target="_blank" rel="noopener noreferrer">${headline}</a>`
          : headline
      }</h2>
      <p class="news-card-meta">
        <span class="news-source-name">${escapeHtml(item.source || 'Unnamed source')}</span>
        ${pubTime ? `<time class="news-time"${dateAttr}>${pubTime}</time>` : ''}
        ${regionLabel ? `<span class="news-region-tag">Feed: ${escapeHtml(regionLabel)}</span>` : ''}
      </p>
      ${flags.length ? `<p class="news-card-flags">${flags.join('')}</p>` : ''}
      ${
        originalHeadline
          ? `<p class="news-original" dir="auto"${originalLangCode ? ` lang="${escapeAttr(originalLangCode)}"` : ''}><span class="visually-hidden">Original headline. </span>${escapeHtml(originalHeadline)}</p>`
          : ''
      }
      ${summaryHtml}
      <div class="news-card-actions">
        ${
          href
            ? `<a class="news-read-link" href="${escapeAttr(href)}" target="_blank" rel="noopener noreferrer">Read at ${escapeHtml(source)} →<span class="visually-hidden"> (opens in a new tab)</span></a>`
            : '<span class="news-read-unavailable">Publisher link unavailable</span>'
        }
        ${
          storyHref
            ? `<a class="news-context-link" href="${escapeAttr(storyHref)}" data-story-key="${escapeAttr(item.story.storyKey)}">Context &amp; sources</a>`
            : ''
        }
        ${
          provenanceHref
            ? `<a class="news-context-link" href="${escapeAttr(provenanceHref)}">About this publisher</a>`
            : ''
        }
      </div>
      ${buildOriginContext(item)}
      ${buildSourceContext(item, provenance, admission)}`;
    if (distributionData && !feedOfflineCopyAt &&
        distributionData.sourceFingerprint === feedSourceFingerprint) {
      const context = window.GDDistribution?.renderArticle(distributionData, item);
      if (context) card.append(context);
    }
    addCompare(card, item, href);
    return card;
  }

  // Keep the selected report snapshots in memory only, including the feed
  // identity at selection time. Region changes must not relabel old reports.
  const picks = new Map();
  const limit = 3;

  function updatePick(button) {
    const selected = picks.has(button.dataset.pick);
    button.setAttribute('aria-pressed', String(selected));
    button.textContent = selected ? '✓ Compare' : '+ Compare';
    button.disabled = !selected && picks.size >= limit;
  }

  function updateTray() {
    document.getElementById('compare-bar').hidden = !picks.size;
    document.getElementById('compare-count').textContent = picks.size + ' of ' + limit;
    document.querySelectorAll('.compare-add').forEach(updatePick);
  }

  function addCompare(card, item, href) {
    if (!href || !document.getElementById('compare-bar')) return;
    const url = new URL(href);
    if (url.username || url.password) return;
    const key = JSON.stringify([item.sourceId || item.source, item.sourceUrl]);
    const button = document.createElement('button');
    button.className = 'compare-add';
    button.type = 'button';
    button.dataset.pick = key;
    button.setAttribute('aria-label', 'Compare report');
    button.setAttribute('aria-description', (item.headline || 'untitled report') + ' from ' + (item.source || 'unnamed source'));
    updatePick(button);
    button.addEventListener('click', () => {
      if (picks.has(key)) picks.delete(key);
      else if (picks.size < limit) picks.set(key, {
        item, href, fingerprint: feedSourceFingerprint, saved: Boolean(feedOfflineCopyAt),
      });
      updateTray();
    });
    card.append(button);
  }

  function showComparison() {
    const dialog = document.getElementById('compare-dialog');
    const reports = document.getElementById('compare-reports');
    const evidence = document.getElementById('compare-evidence');
    const rows = [...picks.values()];
    const notes = [];
    const story = storyContextHref(rows[0].item);
    if (rows.length === 1) {
      notes.push('Choose another report in the feed to compare headlines. You can change regions or search without losing this selection.');
    } else if (story && rows.every(row => storyContextHref(row.item) === story)) {
      notes.push('These reports share a reviewed story record. They may describe different events within that story.');
    } else {
      notes.push('You selected these reports. A common event has not been verified for this selection.');
    }
    if (new Set(rows.map(row => row.item.sourceUrl)).size < rows.length) {
      notes.push('An identical article URL appears more than once. Count that link only once.');
    }
    const records = new Map();
    for (const row of rows) {
      if (!row.saved && row.fingerprint && distributionData?.sourceFingerprint === row.fingerprint) {
        for (const record of window.GDDistribution.matches(distributionData, row.item)) {
          records.set(record, (records.get(record) || 0) + 1);
        }
      }
    }
    if ([...records.values()].some(count => count > 1)) {
      notes.push('A documented distribution relationship connects two selected reports. Open the distribution details below to see the evidence.');
    }
    evidence.replaceChildren(...notes.map(note => {
      const p = document.createElement('p');
      p.textContent = note;
      return p;
    }));
    reports.replaceChildren();
    for (const [key, row] of picks) {
      const { item, href, saved } = row;
      const section = document.createElement('section');
      const source = item.source || 'Unnamed source';
      const operator = sourceById.get(item.sourceId)?.ownershipOperator;
      const date = item.published && new Date(item.published);
      const published = date && Number.isFinite(date.getTime()) ? date.toUTCString() : 'Publication time unavailable';
      const original = item.translated === true && typeof item.originalHeadline === 'string'
        ? item.originalHeadline.trim() : '';
      const context = storyContextHref(item);
      section.innerHTML = `
        <strong>${escapeHtml(source)}</strong>
        <p>${saved ? 'Saved copy · ' : ''}${published}</p>
        <h3 dir="auto"><a href="${escapeAttr(href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(original || item.headline || 'Untitled story')}</a></h3>
        ${item.translated ? '<p>Machine translation · ' + escapeHtml(item.headline || '') +
          (original ? '' : ' (original headline unavailable)') + '</p>' : ''}
        ${item.displayMode === 'headline-link' ? '<p>Headline only</p>' : ''}
        <p>Recorded operator · ${escapeHtml(operator || 'Unavailable')}</p>
        ${context ? '<p><a href="' + escapeAttr(context) + '">Story context and sources →</a></p>' : ''}
        ${buildOriginContext(item)}`;
      if (!saved && row.fingerprint && distributionData?.sourceFingerprint === row.fingerprint) {
        const detail = window.GDDistribution.renderArticle(distributionData, item);
        if (detail) section.append(detail);
      }
      const remove = document.createElement('button');
      remove.textContent = 'Remove';
      remove.setAttribute('aria-label', 'Remove ' + source + ' report');
      remove.addEventListener('click', () => {
        picks.delete(key);
        updateTray();
        if (picks.size) {
          showComparison();
          dialog.querySelector('button').focus();
        } else {
          dialog.close();
          document.getElementById('news-search')?.focus();
        }
      });
      section.append(remove);
      reports.append(section);
    }
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0;
  }

  function bindComparison() {
    const dialog = document.getElementById('compare-dialog');
    if (!dialog) return;
    document.getElementById('compare-open').addEventListener('click', showComparison);
    document.getElementById('compare-clear').addEventListener('click', () => {
      const first = document.querySelector('.compare-add[aria-pressed="true"]');
      picks.clear();
      updateTray();
      (first || document.getElementById('news-search'))?.focus();
    });
    dialog.addEventListener('close', () => {
      document.getElementById('compare-reports').replaceChildren();
      document.getElementById('compare-evidence').replaceChildren();
    });
  }

  function storyContextHref(item) {
    const story = item && item.story;
    if (!story || typeof story !== 'object') return null;
    const key = story.storyKey;
    const href = story.href;
    if (typeof key !== 'string' || typeof href !== 'string') return null;
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(key)) return null;
    if (href !== `/story/${key}/`) return null;
    if (story.storyId != null && story.storyId !== `story:${key}`) return null;
    return href;
  }

  function recordStoryMeasurement(eventName, storyKey) {
    if (eventName !== 'story-context-opened' && eventName !== 'story-opened') return;
    if (typeof storyKey !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(storyKey)) return;
    const body = JSON.stringify({ event: eventName, storyKey });
    try {
      if (typeof navigator.sendBeacon === 'function') {
        const sent = navigator.sendBeacon(
          '/api/intelligence/story-measurement',
          new Blob([body], { type: 'text/plain' })
        );
        if (sent) return;
      }
    } catch {
      /* A failed measurement must not affect the card. */
    }
    fetch('/api/intelligence/story-measurement', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body,
      keepalive: true,
    }).catch(() => {});
  }

  function safeHref(value) {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
    } catch {
      return null;
    }
  }

  function buildSourceContext(item, provenance, admission) {
    if (!provenance && !admission) return '';
    const status = admission?.allowedUseStatus || item.allowedUseStatus || 'unknown';
    const explanation = rightsExplanation(status, item.displayMode);
    const facts = [];
    if (provenance?.sourceClass) {
      facts.push(`<span><strong>Source type:</strong> ${escapeHtml(humanize(provenance.sourceClass))}</span>`);
    }
    if (provenance?.evidenceRole) {
      facts.push(`<span><strong>Role:</strong> ${escapeHtml(humanize(provenance.evidenceRole))}</span>`);
    }
    if (provenance?.geographicScope) {
      facts.push(
        `<span><strong>Reviewed scope:</strong> ${escapeHtml(humanize(provenance.geographicScope))}</span>`
      );
    }
    if (provenance?.ownershipOperator) {
      facts.push(`<span><strong>Operator:</strong> ${escapeHtml(provenance.ownershipOperator)}</span>`);
    }
    if (admission?.reviewedAt) {
      facts.push(`<span><strong>Rights review:</strong> ${escapeHtml(admission.reviewedAt)}</span>`);
    }
    return `
      <details class="news-source-context">
        <summary>Source context</summary>
        <div class="news-source-context-body">
          <p class="news-rights-state"><strong>${escapeHtml(RIGHTS_LABELS[status] || humanize(status))}.</strong> ${escapeHtml(explanation)}</p>
          ${facts.length ? `<div class="news-source-facts">${facts.join('')}</div>` : ''}
          <p class="news-source-context-caveat">These records describe provenance, source role, scope, and reuse permission. They are not a truth score, quality score, bias rating, or claim that this story occurred within the publisher's reviewed scope.</p>
          <a href="/observatory/coverage/">Inspect portfolio evidence and gaps →</a>
        </div>
      </details>`;
  }

  // Item-level signals remain visible even when optional publisher context fails.
  function buildOriginContext(item) {
    const trace = item?.feedOriginHint;
    if (!trace || trace.version !== 'gd052-feed-origin-v1' ||
        !['not-recorded', 'unresolved-marker', 'same-article-host-reference',
          'external-host-reference', 'mixed-references'].includes(trace.status)) return '';
    const messages = {
      'not-recorded': 'No item-level source URL was found in the feed markers inspected. That does not establish that the reporting is original.',
      'unresolved-marker': 'A source-reference marker was present but could not be safely resolved. Its meaning remains unknown.',
      'same-article-host-reference': 'The feed declares a source link on the same host as this article link. Same-host metadata does not prove firsthand reporting.',
      'external-host-reference': 'The feed declares a source link on a different host from the article link. This warrants investigation; it is not proof of syndication.',
      'mixed-references': 'The feed has competing or semantically different source links. No single reporting origin has been established.',
    };
    const markerType = trace.markerKind === 'feed-source' ? 'feed source' :
      trace.markerKind === 'original-link' ? 'original-link marker' : null;
    const link = (() => {
      if (typeof trace.referenceUrl !== 'string') return null;
      try {
        const url = new URL(trace.referenceUrl);
        return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
      } catch { return null; }
    })();
    const ref = link
      ? '<a href="' + escapeAttr(link) + '" target="_blank" rel="noopener noreferrer">Inspect the feed-declared link<span class="visually-hidden"> (opens in a new tab)</span></a>'
      : '';
    const overlap = item.exactLinkOverlap;
    let linkStatement = 'No identical article URL was observed in another monitored publisher feed within this collected snapshot. This does not prove exclusivity.';
    if (overlap?.matchType === 'exact-article-url' &&
        Number.isInteger(overlap.distinctPublisherCount) &&
        overlap.distinctPublisherCount > 1 && overlap.distinctPublisherCount <= 21 &&
        Array.isArray(overlap.otherPublishers) &&
        overlap.otherPublishers.length === overlap.distinctPublisherCount - 1 &&
        overlap.otherPublishers.every(other => /^[a-z0-9-]+$/.test(other.sourceId || '') &&
          typeof other.name === 'string' && other.name.length <= 120)) {
      const linked = overlap.otherPublishers.map(other =>
        '<a href="source-network.html?source=' + encodeURIComponent(other.sourceId) + '">' + escapeHtml(other.name) + '</a>'
      ).join(', ');
      linkStatement = 'This identical article URL appeared in ' + overlap.distinctPublisherCount +
        ' distinct monitored publisher feeds in the same collection snapshot. Other feeds: ' +
        linked + '. Repeated links are not independent corroboration.';
    }
    return '<details class="news-origin-context"' + (evidenceFilter !== 'all' ? ' open' : '') + '>' +
      '<summary>Article origin signals</summary>' +
      '<div class="news-origin-context-body">' +
        '<p class="news-origin-state"><strong>Feed metadata:</strong> ' + escapeHtml(messages[trace.status]) + '</p>' +
        (markerType ? '<p class="news-origin-kind">Marker: ' + escapeHtml(markerType) + '.</p>' : '') +
        (ref ? '<p class="news-origin-reference">' + ref + '</p>' : '') +
        '<p class="news-origin-overlap"><strong>Exact URL overlap:</strong> ' + linkStatement + '</p>' +
        '<p class="news-origin-caveat">These signals describe only this source feed and GlobalDeets\u2019 bounded feed snapshot. They cannot establish original reporting, editorial independence, story agreement, coordinated narratives, reuse rights, or the origin of the underlying event.</p>' +
      '</div></details>';
  }

  function rightsExplanation(status, displayMode) {
    if (status === 'verified-public-use' && displayMode === 'current-use') {
      return 'The reviewed source record supports GlobalDeets’ bounded headline, metadata, and excerpt treatment. This says nothing about whether the story is true or important.';
    }
    if (status === 'permission-required') {
      return 'Published terms indicate richer reuse requires publisher permission, so GlobalDeets withholds the publisher summary and keeps the original headline/link available.';
    }
    if (status === 'contract-required') {
      return 'The reviewed access path requires licensing, subscription, or a contract for richer reuse, so GlobalDeets keeps this card to the headline and original publisher link.';
    }
    if (status === 'prohibited') {
      return 'The reviewed source-use record does not permit this content treatment.';
    }
    return 'GlobalDeets has not established a sufficiently clear reuse permission for richer display, so the card fails closed to the headline and original publisher link.';
  }

  function renderVisibleCards() {
    const grid = document.getElementById('news-grid');
    if (!grid) return;
    renderCards(grid, getVisibleItems(), true);
  }

  function getVisibleItems() {
    const matches = allItems.filter(item => {
      if (newerOnly && !isNewer(item)) return false;
      if (personal && !matchesDesk(item)) return false;
      if (!matchesEvidenceFilter(item)) return false;
      return !searchTerm || [item.headline, item.summary, item.source, item.region]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(searchTerm);
    });
    if (!mixPublishers) return matches;

    // Each round preserves feed order. A publisher's second match enters
    // round two, and so on. Unidentified reports share one fallback queue.
    const seen = new Map();
    const rounds = [];
    for (const item of matches) {
      const key = item.sourceId || null;
      const round = seen.get(key) || 0;
      if (!rounds[round]) rounds[round] = [];
      rounds[round].push(item);
      seen.set(key, round + 1);
    }
    return rounds.flat();
  }

  function updateStatus() {
    updateVisit();
    const note = document.getElementById('news-order-note');
    if (note) note.hidden = !mixPublishers;
    const status = document.getElementById('news-status');
    updateFreshness();
    if (!status) return;
    if (feedState === 'loading') {
      status.textContent = `Loading ${REGION_LABELS[currentRegion]}…`;
      return;
    }
    if (feedState === 'error') {
      status.textContent = `${REGION_LABELS[currentRegion]} stories unavailable`;
      return;
    }
    const total = window.__globalDeetsNewsTotal ?? '?';
    const visibleItems = getVisibleItems();
    const searchNote = (newerOnly || personal || searchTerm || evidenceFilter !== 'all')
      ? ` · ${visibleItems.length} matching loaded-story filters` : '';
    const count = new Set(visibleItems.map(item => item.sourceId).filter(Boolean)).size;
    const mixNote = mixPublishers
      ? ` · ${count} identified source${count === 1 ? '' : 's'} in view` : '';
    status.textContent = `${allItems.length} of ${total} stories${searchNote}${mixNote}`;
  }

  // Publication time lives on each card; this line states only when this page retrieved the feed
  // and how old the server's copy can be. It never claims the stories themselves are current.
  function updateFreshness() {
    const node = document.getElementById('news-freshness');
    if (!node) return;
    if (feedState !== 'ready' || !feedRetrievedAt) {
      node.textContent = '';
      return;
    }
    if (feedOfflineCopyAt) {
      node.textContent = 'saved copy';
      return;
    }
    const retrieved = feedRetrievedAt.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    node.textContent = window.__globalDeetsNewsCached
      ? `retrieved ${retrieved} · server copy up to ${SERVER_CACHE_MAX_MINUTES} min old`
      : `retrieved ${retrieved}`;
  }

  // Consequential conditions stay visible outside the "Sources & coverage" disclosure.
  function renderAlerts() {
    const container = document.getElementById('news-alerts');
    if (!container) return;
    const alerts = [];
    if (feedState === 'ready' && feedOfflineCopyAt) {
      const saved = new Date(feedOfflineCopyAt);
      const when = Number.isNaN(saved.getTime())
        ? 'earlier'
        : `at ${saved.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
      alerts.push([
        'offline',
        `You appear to be offline. These stories were saved ${when} and may be out of date.`,
      ]);
    }
    const healthy = healthData?.healthySources;
    const totalSources = healthData?.totalSources;
    if (Number.isFinite(healthy) && Number.isFinite(totalSources) && healthy < totalSources) {
      const failing = totalSources - healthy;
      alerts.push([
        'partial',
        `${failing} of ${totalSources} sources failed their most recent check, so some stories may be missing.`,
      ]);
    }
    const previous = container.querySelector('details[data-alert="partial"]');
    const restoreFocus = previous?.contains(document.activeElement);
    container.replaceChildren(
      ...alerts.map(([kind, text]) => {
        if (kind === 'partial' && Array.isArray(healthData.sourceHealth)) {
          const names = new Set(healthData.sourceHealth
            .filter(row => row?.consecutiveFailures > 0 && typeof row.name === 'string')
            .map(row => row.name.trim()).filter(Boolean));
          // Only show a list when the snapshot accounts for every failure.
          if (names.size === totalSources - healthy) {
            const details = document.createElement('details');
            details.className = 'news-alert';
            details.dataset.alert = kind;
            details.open = !!previous?.open;
            const summary = document.createElement('summary');
            summary.textContent = text;
            const hint = document.createElement('span');
            hint.textContent = ' Which sources?';
            summary.append(hint);
            const list = document.createElement('p');
            list.textContent = Array.from(names).join(' · ');
            const note = document.createElement('p');
            note.textContent = 'All regions · Checked ' + formatSnapshotTime(healthData.generatedAt)
              + '. A failed feed check does not mean the publisher’s website is down.';
            details.append(summary, list, note);
            return details;
          }
        }
        const item = document.createElement('p');
        item.className = 'news-alert';
        item.dataset.alert = kind;
        item.textContent = text;
        return item;
      })
    );
    if (restoreFocus) container.querySelector('details > summary')?.focus({ preventScroll: true });
  }

  function escapeHtml(str) {
    return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function escapeAttr(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function humanize(value) {
    return String(value || '')
      .replace(/[-_]/g, ' ')
      .replace(/\b\w/g, letter => letter.toUpperCase());
  }

  function formatTime(iso) {
    if (!iso) return '';
    try {
      const d = new Date(iso);
      const diff = Date.now() - d.getTime();
      if (isNaN(diff)) return '';
      if (diff < 3_600_000) return `${Math.max(1, Math.round(diff / 60_000))}m ago`;
      if (diff < 86_400_000) return `${Math.round(diff / 3_600_000)}h ago`;
      return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    } catch {
      return '';
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
