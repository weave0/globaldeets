/* GD-049 source-backed coverage explorer. Country is publisher origin, never event location. */
(() => {
  'use strict';
  const root = document.getElementById('coverage-explorer');
  if (!root) return;
  const $ = selector => root.querySelector(selector);
  const regions = ['global','africa','americas','asia','europe','middle-east','pacific'];
  const labels = {'global':'All publishers','africa':'Africa','americas':'Americas','asia':'Asia','europe':'Europe','middle-east':'Middle East','pacific':'Pacific'};
  const countryName = code => {
    try { return new Intl.DisplayNames(['en'], {type:'region'}).of(code) || code; }
    catch { return code; }
  };
  const state = {
    region:'global', country:null, coverage:null, sources:null,
    stories:null, registryState:'loading', requestVersion:0,
    storiesController:null,
  };
  const TIMEOUT_MS = 12_000;
  const status = $('#coverage-status'), list = $('#coverage-sources'), map = $('#coverage-map'),
    report = $('#coverage-reports'), metrics = $('#coverage-metrics'), heading = $('#coverage-selection'),
    summary = $('#coverage-summary'), feed = $('#coverage-feed-link'), gap = $('#coverage-gaps');
  const safeHref = url => {
    try { const x = new URL(url); return x.protocol === 'https:' ? x.href : null; } catch { return null; }
  };
  const el = (tag, text, cls) => {
    const n = document.createElement(tag);
    if (text !== null) n.textContent = text;
    if (cls) n.className = cls;
    return n;
  };
  async function json(url, signal) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    const onAbort = () => controller.abort();
    if (signal) signal.addEventListener('abort', onAbort, {once:true});
    try {
      if (signal?.aborted) controller.abort();
      const response = await fetch(url, {headers:{Accept:'application/json'}, signal:controller.signal});
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return await response.json();
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    }
  }
  function link(text, href, cls) {
    const valid = safeHref(href);
    if (!valid) return el('span', text, cls);
    const a = el('a',text,cls);
    a.href = valid;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    return a;
  }
  // Direct editorial destinations, independent of feed URLs and their availability.
  const publisherSites = new Map(Object.entries({
    'bbc-world': 'https://www.bbc.com/news/world',
    ap: 'https://apnews.com/',
    guardian: 'https://www.theguardian.com/world',
    'al-jazeera': 'https://www.aljazeera.com/',
    'anadolu-agency': 'https://www.aa.com.tr/en',
    dw: 'https://www.dw.com/en/',
    'france-24': 'https://www.france24.com/en/',
    'kyiv-independent': 'https://kyivindependent.com/',
    ukrinform: 'https://www.ukrinform.net/',
    nhk: 'https://news.web.nhk/',
    yonhap: 'https://en.yna.co.kr/',
    'the-hindu': 'https://www.thehindu.com/',
    cna: 'https://www.channelnewsasia.com/',
    dawn: 'https://www.dawn.com/',
    npr: 'https://www.npr.org/',
    mercopress: 'https://en.mercopress.com/',
    'minnesota-reformer': 'https://minnesotareformer.com/',
    calmatters: 'https://calmatters.org/',
    'abc-australia': 'https://www.abc.net.au/news/',
    'premium-times': 'https://www.premiumtimesng.com/',
    'the-east-african': 'https://www.theeastafrican.co.ke/',
  }));

  const picker = $('#coverage-country');
  function buildCountries() {
    if (!picker) return;
    const codes = [...new Set(state.sources.sources.map(s => s.primaryCountry)
      .filter(code => /^[A-Z]{2}$/.test(code)))];
    codes.sort((a,b) => countryName(a).localeCompare(countryName(b),'en'));
    for (const code of codes) {
      const option = el('option',countryName(code));
      option.value = code;
      picker.append(option);
    }
    picker.disabled = false;
    picker.addEventListener('change', () => select('global',picker.value || null));
  }

  function renderSelection(region, country) {
    if (state.registryState !== 'ready') return;
    state.region = regions.includes(region) ? region : 'global';
    state.country = country || null;
    if (picker) picker.value = state.country || '';
    root.querySelectorAll('[data-coverage-region]').forEach(b => {
      const chosen = b.dataset.coverageRegion === state.region && !state.country;
      b.setAttribute('aria-pressed',String(chosen));
    });
    list.scrollTop = 0;
  }
  root.querySelectorAll('[data-coverage-region]').forEach(b => b.addEventListener('click',() => select(b.dataset.coverageRegion,null)));
  $('#coverage-reset').addEventListener('click',() => select('global',null));
  function sourcesForSelection() {
    const all = state.sources?.sources || [];
    const byId = new Set(state.coverage?.regions?.find(r => r.region === state.region)?.sourceIds || []);
    if (state.country) return all.filter(s => s.primaryCountry === state.country);
    if (state.region === 'global') return all;
    return all.filter(s => byId.has(s.sourceId));
  }
  function renderMap() {
    const origins = new Set((state.sources?.sources || []).map(s => s.primaryCountry).filter(Boolean));
    const matches = new Set(sourcesForSelection().map(s => s.primaryCountry));
    map.querySelectorAll('path[id]').forEach(path => {
      const code = path.id.toUpperCase();
      const monitored = origins.has(code);
      path.classList.toggle('is-covered',monitored);
      path.classList.toggle('is-selected',code === state.country);
      path.setAttribute('aria-label',countryName(code) + (monitored ? ': monitored publisher origin' : ': no publisher origin in registry'));
      path.classList.toggle('is-muted',monitored && !matches.has(code));
      if (monitored) {
        path.setAttribute('role','button');
        path.setAttribute('aria-pressed',String(code === state.country));
        path.setAttribute('tabindex','0');
      } else {
        path.setAttribute('aria-hidden','true');
      }
      let title = path.querySelector('title');
      if (!title) { title = document.createElementNS('http://www.w3.org/2000/svg','title');path.prepend(title); }
      title.textContent = countryName(code) + (monitored ? ' — source details' : ' — no monitored publisher origin');
    });
  }
  function render() {
    if (state.registryState !== 'ready') return;
    const subset = sourcesForSelection();
    const country = state.country ? countryName(state.country) : null;
    heading.textContent = country ? country : labels[state.region];
    const selectedIds = new Set(subset.map(s => s.sourceId));
    const languages = [...new Set(subset.flatMap(s => s.sourceLanguages || []))].sort();
    const countries = new Set(subset.map(s => s.primaryCountry).filter(Boolean));
    metrics.replaceChildren();
    for (const [number,label] of [[subset.length,'Publishers'],[countries.size,'Countries'],[languages.length,'Languages']]) {
      const cell = el('div',null,'coverage-metric');
      cell.append(el('strong',String(number)),el('span',label));
      metrics.append(cell);
    }
    summary.textContent = country ? 'The country shows where a publisher is based. It does not locate news events.' : 'Regions group publishers. Select a country to see all publishers based there, including those with global coverage.';
    feed.href = 'news.html?region=' + encodeURIComponent(state.region);
    feed.textContent = country ? 'Browse full news feed (not filtered to this country) →' : 'Open ' + labels[state.region].toLowerCase() + ' news feed →';
    // Do not rebuild focused publisher links when a report request settles.
    const selectionKey = state.country || state.region;
    if (list.dataset.selection !== selectionKey) {
      list.dataset.selection = selectionKey;
      renderPublishers(subset);
    }
    renderReports(selectedIds, subset.length, country);
    renderMap();
  }
  function renderPublishers(subset) {
    list.replaceChildren();
    if (!subset.length) list.append(el('p','No publishers in this selection. Explore the directory for more sources.','coverage-empty'));
    for (const source of subset) {
      const card = el('article',null,'coverage-source');
      card.append(el('h4',source.name));
      const language = (source.sourceLanguages || []).join(', ').toUpperCase() || 'unrecorded';
      card.append(el('p','Publisher country: ' + (source.primaryCountry ? countryName(source.primaryCountry) : 'Unknown') + ' · Language: ' + language + ' · Scope: ' + (source.geographicScope || 'unknown')));
      const reviewDate = source.reviewedAt || state.sources.reviewedAt;
      card.append(el('p', 'Publisher details checked: ' + (reviewDate || 'date unavailable'), 'coverage-review-date'));
      const site = publisherSites.get(source.sourceId);
      if (site) card.append(link('Visit ' + source.name + ' ↗', site, 'coverage-visit'));
      const href = source.evidenceUrls?.map(safeHref).find(Boolean);
      if (href) card.append(link('About the publisher ↗',href,'coverage-evidence-link'));
      list.append(card);
    }
  }
  function renderReports(selectedIds, count, country) {
    const regionGaps = state.country ? [] : state.coverage?.gaps?.filter(g => g.region === state.region || (state.region === 'global' && !state.country && g.region == null)) || [];
    gap.replaceChildren();
    gap.hidden = !regionGaps.length;
    if (regionGaps.length) {
      gap.append(el('h4','Coverage notes'));
      const notes = {
        'regional-redundancy': 'This region has very few news sources. Our coverage here is limited.',
        'source-language-diversity': 'This region currently has only English-language feeds.',
        'portfolio-language-concentration': 'Our reporting sources are highly concentrated in English-language feeds.',
        'evidence-role': 'The news feed contains publisher reporting, not a direct feed of official records.',
        'geographic-scope': 'Local reporting coverage is limited.',
        'source-admission-remediation': 'Some publishers allow only limited use of their material here.',
        'source-admission-review': 'Some publisher usage terms still need review.',
        'provenance-integrity': 'Some publisher details need verification.',
        'source-admission-integrity': 'Some publisher details need verification.'
      };
      const messages = new Set(regionGaps.map(g => notes[g.type || String(g.id || '').split(':')[0]] || 'See our coverage and methods for additional limitations.'));
      messages.forEach(message => gap.append(el('p',message)));
    }
    report.replaceChildren();
    if (state.storiesController) {
      report.append(el('p','Loading recent reports…'));
    } else if (!state.stories) {
      report.append(el('p','Reporting is unavailable right now. Visit a publisher directly below.'));
    } else {
      const items = state.stories.items.filter(item => {
        const id = item.sourceId;
        return selectedIds.has(id);
      }).filter(item => safeHref(item.sourceUrl)).slice(0,6);
      if (!items.length) report.append(el('p','No reports from the selected publishers appear in this sample. Try their websites below.'));
      for (const item of items) {
        const article = el('article',null,'coverage-report');
        article.append(link(item.headline || 'Open original report',item.sourceUrl,'coverage-report-link'));
        article.append(el('small',item.source + (item.published ? ' · Published ' + new Date(item.published).toLocaleDateString() : '')));
        report.append(article);
      }
    }
    status.textContent = count + (count === 1 ? ' publisher' : ' publishers') +
      (country ? ' based in ' + country : state.region === 'global' ? ' worldwide' : ' in the ' + labels[state.region] + ' selection');
  }
  async function updateStories() {
    // Only the newest selection can commit report data; canceled or delayed replies
    // cannot replace a reader's current country/region choice.
    const version = ++state.requestVersion;
    state.storiesController?.abort();
    const controller = new AbortController();
    state.storiesController = controller;
    state.stories = null;
    render();
    try {
      const data = await json('/api/news?region=' +
        encodeURIComponent(state.country ? 'global' : state.region) + '&limit=100&offset=0' + (state.country ? '&mode=diverse' : ''), controller.signal);
      if (version !== state.requestVersion || state.registryState !== 'ready') return;
      if (data.sourceFingerprint === state.sources.sourceFingerprint && Array.isArray(data.items)) {
        state.stories = data;
      }
      // A mismatched or unidentified feed snapshot cannot be joined to this source registry.
    } catch {
      // The explicit unavailable state survives network errors and aborts.
    } finally {
      if (version === state.requestVersion) {
        state.storiesController = null;
        render();
      }
    }
  }
  function select(region,country) {
    if (state.registryState !== 'ready') return;
    renderSelection(region,country);
    updateStories();
  }
  async function loadMap() {
    try {
      const response = await fetch('/assets/world-coverage.svg');
      if (!response.ok) throw new Error('map unavailable');
      const xml = new window.DOMParser().parseFromString(await response.text(),'image/svg+xml');
      const svg = xml.documentElement;
      if (svg.localName !== 'svg' || !svg.querySelector('path')) throw new Error('invalid map');
      const imported = document.importNode(svg,true);
      imported.setAttribute('aria-label','World map showing publisher origin countries, not news event locations');
      imported.setAttribute('role','group');
      map.replaceChildren(imported);
      map.addEventListener('click',e => {
        const path = e.target.closest('path[id].is-covered');
        if (path && map.contains(path)) select('global',path.id.toUpperCase());
      });
      map.addEventListener('keydown',e => {
        const path = e.target.closest('path[id].is-covered');
        if (path && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          select('global',path.id.toUpperCase());
        }
      });
    } catch {
      map.replaceChildren(el('p','Map artwork unavailable. Choose a region or country above.','coverage-empty'));
    }
    renderMap();
  }
  function showRegistryUnavailable() {
    state.registryState = 'error';
    ++state.requestVersion;
    state.storiesController?.abort();
    root.querySelectorAll('[data-coverage-region], #coverage-reset').forEach(b => { b.disabled = true; });
    status.textContent = 'Coverage registry unavailable. No coverage claims can be verified.';
    map.replaceChildren(el('p','Map data unavailable. Visit the Coverage & Evidence Observatory for source documentation.','coverage-empty'));
    list.replaceChildren(el('p','Publisher details unavailable.','coverage-empty'));
    report.replaceChildren();
    metrics.replaceChildren();
    gap.replaceChildren();
  }
  async function boot() {
    try {
      const [coverage,sources] = await Promise.all([json('/api/news/coverage'),json('/api/news/sources')]);
      if (!coverage?.sourceFingerprint || coverage.sourceFingerprint !== sources?.sourceFingerprint ||
          sources.validation?.valid !== true || !Array.isArray(sources.sources) ||
          !Array.isArray(coverage.regions) || !Array.isArray(coverage.gaps)) {
        throw new Error('inconsistent source registries');
      }
      state.coverage = coverage;
      state.sources = sources;
      state.registryState = 'ready';
      buildCountries();
      loadMap();
      updateStories();
    } catch {
      showRegistryUnavailable();
    }
  }
  // Keep the fixed shortcut clear of the interactive map and publisher links.
  const shortcut = document.getElementById('scrollToTop');
  if (shortcut && 'IntersectionObserver' in window) {
    const visibility = new window.IntersectionObserver(entries => {
      shortcut.classList.toggle('over-coverage', entries[entries.length - 1].isIntersecting);
    });
    visibility.observe(root);
  }
  boot();
})();
