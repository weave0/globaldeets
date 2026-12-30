/**
 * GlobalDeets — World Desk reader modules (GD-038)
 *
 * Renders GlobalDeets-native reader surfaces from the governed /api/news feed:
 *   - #desk-latest     homepage publisher-diverse recent reporting list
 *   - #timeline-items  timeline.html: stories grouped by publication day
 *   - #browse-regions  categories.html: browse by feed region and source
 *
 * Contract: the publisher link is always the primary action, routing region is never presented
 * as story location, ordering is newest-first (never "most important"), and every failure state
 * says what failed instead of implying that nothing is happening.
 */
(function () {
  'use strict';

  // Story membership arrives on the news item. This only checks that the server
  // sent a same-site story path. It does not decide which articles belong.

  const API_BASE = ['localhost', '127.0.0.1'].includes(location.hostname)
    ? 'https://globaldeets.com'
    : '';
  const TIMEOUT_MS = 12_000;
  const REGIONS = ['global', 'americas', 'europe', 'asia', 'middle-east', 'pacific', 'africa'];
  const REGION_LABELS = {
    global: 'All regions',
    americas: 'Americas',
    europe: 'Europe',
    asia: 'Asia',
    'middle-east': 'Middle East',
    pacific: 'Pacific',
    africa: 'Africa',
  };

  async function fetchJson(path) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const response = await fetch(`${API_BASE}${path}`, {
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
      const data = await response.json();
      const offlineCopy = response.headers.get('X-GlobalDeets-Offline-Copy');
      if (offlineCopy && data && typeof data === 'object') {
        Object.defineProperty(data, 'offlineCopyAt', { value: offlineCopy, enumerable: false });
      }
      return data;
    } finally {
      clearTimeout(timer);
    }
  }

  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (value == null || value === false) continue;
      if (key === 'className') node.className = value;
      else if (key === 'text') node.textContent = value;
      else node.setAttribute(key, value === true ? '' : String(value));
    }
    for (const child of children) {
      if (child == null || child === false) continue;
      node.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return node;
  }

  function safeUrl(value) {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
    } catch {
      return null;
    }
  }

  function relativeTime(iso) {
    const date = new Date(iso);
    const diff = Date.now() - date.getTime();
    if (!iso || Number.isNaN(diff)) return 'time not given';
    if (diff < 0) return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    if (diff < 3_600_000) return `${Math.max(1, Math.round(diff / 60_000))}m ago`;
    if (diff < 86_400_000) return `${Math.round(diff / 3_600_000)}h ago`;
    return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  }

  function humanize(value) {
    return String(value || '')
      .replace(/[-_]/g, ' ')
      .replace(/^\w/, letter => letter.toUpperCase());
  }

  function clockTime(date) {
    return date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  }

  /** One story row. The headline links to the publisher; nothing here is republished. */
  function storyItem(item, { timeStyle = 'relative' } = {}) {
    const href = safeUrl(item.sourceUrl);
    const source = item.source || 'Unnamed source';
    const headline = item.headline || 'Untitled story';
    const headlineNode = href
      ? el('a', { href, target: '_blank', rel: 'noopener noreferrer' }, headline)
      : el('span', {}, headline);

    const meta = el('p', { className: 'desk-story-meta' });
    meta.append(el('span', { className: 'desk-story-source' }, source));
    if (item.published) {
      const date = new Date(item.published);
      const label = timeStyle === 'clock' && !Number.isNaN(date.getTime())
        ? clockTime(date)
        : relativeTime(item.published);
      meta.append(el('time', { datetime: item.published }, label));
    }
    if (item.region && REGION_LABELS[item.region]) {
      const feedLabel = item.region === 'global' ? 'Global' : REGION_LABELS[item.region];
      meta.append(el('span', { className: 'desk-story-region' }, `Feed: ${feedLabel}`));
    }
    const publisherSection = item.publisherSection === 'opinion' ? 'Opinion' :
      item.publisherSection === 'promoted-stories' ? 'Promoted stories' : null;
    if (publisherSection) {
      meta.append(el('span', { className: 'desk-story-flag desk-publisher-section' }, 'Publisher section: ' + publisherSection));
    }
    if (item.translated) {
      meta.append(
        el(
          'span',
          { className: 'desk-story-flag' },
          `Machine-translated from ${String(item.originalLang || 'another language').toUpperCase()}`
        )
      );
    } else if (item.displayMode === 'headline-link') {
      meta.append(el('span', { className: 'desk-story-flag' }, 'Headline only'));
    }

    const originalHeadline =
      item.translated === true && typeof item.originalHeadline === 'string' && item.originalHeadline.trim()
        ? item.originalHeadline.trim()
        : '';
    const originalLangCode = /^[a-z]{2,3}$/i.test(item.originalLang || '') ? item.originalLang : '';
    const original = originalHeadline
      ? el(
          'p',
          { className: 'desk-original', dir: 'auto', ...(originalLangCode ? { lang: originalLangCode } : {}) },
          el('span', { className: 'visually-hidden' }, 'Original headline. '),
          originalHeadline
        )
      : null;

    const row = el(
      'li',
      { className: 'desk-story' },
      el('h4', { className: 'desk-story-headline' }, headlineNode),
      meta,
      original
    );
    if (href) {
      row.append(
        el(
          'a',
          { className: 'desk-story-read', href, target: '_blank', rel: 'noopener noreferrer' },
          `Read at ${source}`,
          el('span', { className: 'visually-hidden' }, ` (opens ${source} in a new tab)`)
        )
      );
    }
    const publisherRecordHref = /^[a-z0-9-]+$/.test(item.sourceId || '')
      ? 'source-network.html?source=' + encodeURIComponent(item.sourceId) : null;
    if (href && publisherRecordHref) {
      row.append(el('a', { className: 'desk-story-context', href: publisherRecordHref }, 'About this publisher'));
    }
    const storyHref = storyContextHref(item);
    if (href && storyHref) {
      row.append(
        el(
          'a',
          { className: 'desk-story-context', href: storyHref, 'data-story-key': item.story.storyKey },
          'Context & sources'
        )
      );
    }
    return row;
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
      /* A failed measurement must not affect the row. */
    }
    fetch('/api/intelligence/story-measurement', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body,
      keepalive: true,
    }).catch(() => {});
  }

  function failureNode(message, retry) {
    const node = el('div', { className: 'desk-state desk-state--error', role: 'alert' }, el('p', {}, message));
    if (retry) {
      const button = el('button', { type: 'button', className: 'desk-retry' }, 'Try again');
      button.addEventListener('click', retry);
      node.append(button);
    }
    return node;
  }

  function freshnessText(data, fetchedAt) {
    if (data?.offlineCopyAt) {
      const saved = new Date(data.offlineCopyAt);
      const when = Number.isNaN(saved.getTime()) ? 'earlier' : `at ${clockTime(saved)}`;
      return `You appear to be offline. Showing stories saved ${when}; they may be out of date.`;
    }
    return `Checked ${clockTime(fetchedAt)} · ${data?.total ?? 'unknown'} stories from our current sources`;
  }

  // GD-042: audit the actual, linkable selection. Never repeat a static source
  // registry number as "live" coverage. No additional requests, tracking or
  // publisher scoring are involved; the response is already governed.
  function renderRegionBreakdown(data, linked) {
    const summary = document.getElementById('desk-region-summary');
    const beyond = document.getElementById('desk-beyond');
    if (!summary || !beyond) return;
    document.querySelectorAll('.desk-region-count').forEach(node => node.remove());
    document.querySelectorAll('.desk-region-links a').forEach(link => link.removeAttribute('aria-description'));
    beyond.replaceChildren();
    beyond.hidden = true;
    if (!data || !linked.length) {
      summary.textContent = data ? 'No linked headlines to count in this selection.' : '';
      return;
    }

    // Never infer a regional gap from incomplete routing, or allocate global
    // feeds to every region. Count only the linked headlines audited below.
    const counts = new Map(REGIONS.map(key => [key, 0]));
    for (const item of linked) {
      if (!counts.has(item.region)) {
        summary.textContent = 'Some linked headlines lack a known feed region. Counts unavailable.';
        return;
      }
      counts.set(item.region, counts.get(item.region) + 1);
    }
    const regional = REGIONS.filter(key => key !== 'global');
    const missing = regional.filter(key => counts.get(key) === 0);
    const globalCount = counts.get('global');
    summary.textContent = (data.offlineCopyAt ? 'Saved copy · ' : '') +
      'Linked headlines in this selection · ' + (regional.length - missing.length) +
      ' of ' + regional.length + ' feed regions represented' +
      (globalCount ? ' · ' + globalCount + ' from global feeds' : '');

    for (const key of regional) {
      const link = document.querySelector('.desk-region-links a[href="news.html?region=' + key + '"]');
      if (!link) continue;
      const count = counts.get(key);
      link.append(el('span', {
        className: 'desk-region-count', 'data-empty': count === 0, 'aria-hidden': 'true',
      }, String(count)));
      link.setAttribute('aria-description', count + ' linked headline' +
        (count === 1 ? '' : 's') + ' in this selection');
    }

    const links = el('ul');
    for (const key of missing) {
      links.append(el('li', {}, el('a', {
        href: 'source-discovery.html?region=' + key + '&status=all',
      }, REGION_LABELS[key] + ' publishers →')));
    }
    if (!missing.length) {
      links.append(el('li', {}, el('a', {
        href: 'source-discovery.html?lang=unrepresented',
      }, 'Find more languages →')));
    }
    beyond.append(
      el('h4', {}, 'Beyond this selection'),
      el('p', { className: 'desk-caveat' }, missing.length
        ? 'These regions have no linked headlines in this selection. Explore publishers and languages in the directory.'
        : 'All six regions appear here. Discover publishers in more languages.'),
      links
    );
    beyond.hidden = false;
  }

  function renderSelectionAudit(data, items) {
    const metrics = {
      publishers: document.getElementById('desk-audit-publishers'),
      regions: document.getElementById('desk-audit-regions'),
      total: document.getElementById('desk-audit-total'),
      share: document.getElementById('desk-audit-share'),
    };
    const note = document.getElementById('desk-selection-note');
    if (!note) return;
    if (!data || !Array.isArray(items)) {
      renderRegionBreakdown(null, []);
      Object.values(metrics).forEach(node => { if (node) node.textContent = '—'; });
      note.textContent = 'Selection details are unavailable.';
      return;
    }

    const linked = items.filter(item => item && safeUrl(item.sourceUrl));
    renderRegionBreakdown(data, linked);
    const publishers = new Map();
    const regions = new Set();
    for (const item of linked) {
      const id = String(item.sourceId || item.source || '').trim();
      if (!id) continue;
      publishers.set(id, (publishers.get(id) || 0) + 1);
      if (REGION_LABELS[item.region]) regions.add(item.region);
    }
    const total = Number.isSafeInteger(data.total) && data.total >= 0 ? data.total : null;
    const largest = publishers.size && linked.length
      ? Math.round(100 * Math.max(...publishers.values()) / linked.length) + '%'
      : '—';
    const values = {
      publishers: String(publishers.size),
      regions: String(regions.size),
      total: total == null ? '—' : String(total),
      share: largest,
    };
    for (const [key, value] of Object.entries(values)) {
      if (metrics[key]) metrics[key].textContent = value;
    }

    const verified = data.selection?.mode === 'diverse' &&
      data.selection?.policyVersion === 'gd040-publisher-region-rotation-v1';
    const status = data.offlineCopyAt
      ? 'Offline saved copy: these figures may be outdated.'
      : verified
        ? 'This selection rotates among publishers and regions.'
        : 'We couldn’t confirm how these stories were selected.';
    note.textContent = status + ' Figures count the ' + linked.length +
      ' headlines with valid original-publisher links among the ' + items.length +
      ' shown, not all world events. Feed regions describe source routing, not event locations or impartiality.';
  }

  // ---------------------------------------------------------------------------
  // Homepage: Latest reporting
  // ---------------------------------------------------------------------------
  async function renderLatest(list) {
    const status = document.getElementById('desk-updated');
    if (list.hasAttribute('aria-busy')) return;
    const refresh = document.getElementById('desk-refresh');
    const keep = !!list.querySelector('.desk-story');
    const limit = Number(list.dataset.limit) || 8;
    refresh?.setAttribute('aria-disabled', 'true');
    list.setAttribute('aria-busy', 'true');
    if (!keep) renderSelectionAudit(null, null);
    if (status) status.textContent = keep ? 'Updating headlines…' : 'Loading latest reporting…';
    try {
      const data = await fetchJson(`/api/news?region=global&limit=${limit}&offset=0&mode=diverse`);
      const items = Array.isArray(data?.items) ? data.items : [];
      if (keep && (data?.offlineCopyAt || !items.some(item => safeUrl(item?.sourceUrl)))) {
        if (status) status.textContent = data?.offlineCopyAt
          ? 'Offline · Keeping the previous headlines. They may be out of date.'
          : 'No new selection available. Keeping the previous headlines.';
        return;
      }
      if (!items.length) {
        list.replaceChildren(
          el(
            'li',
            { className: 'desk-state' },
            'Our current sources have no recent stories. That reflects source coverage, not a quiet world.'
          )
        );
      } else {
        list.replaceChildren(...items.map(item => storyItem(item)));
      }
      if (status) status.textContent = freshnessText(data, new Date());
      renderSelectionAudit(data, items);
      document.body.dataset.deskLatest = 'ready';
    } catch (error) {
      console.warn('GlobalDeets latest reporting unavailable:', error);
      if (keep) {
        if (status) status.textContent = 'Couldn’t refresh. Keeping the previous headlines. Try again.';
        return;
      }
      list.replaceChildren(
        el(
          'li',
          {},
          failureNode(
            'Latest reporting could not be loaded right now. Publisher sites are unaffected.',
            () => renderLatest(list)
          )
        )
      );
      if (status) status.textContent = 'Latest reporting unavailable';
      renderSelectionAudit(null, null);
      document.body.dataset.deskLatest = 'error';
    } finally {
      list.removeAttribute('aria-busy');
      if (refresh) {
        refresh.removeAttribute('aria-disabled');
        refresh.hidden = !list.querySelector('.desk-story');
      }
    }
  }

  function renderDateline() {
    const node = document.getElementById('desk-date');
    if (!node) return;
    const now = new Date();
    // Both the machine-readable and visible date use the reader's local calendar date.
    node.setAttribute('datetime', dayKey(now));
    node.textContent = now.toLocaleDateString('en-US', {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      year: 'numeric',
    });
  }

  // ---------------------------------------------------------------------------
  // timeline.html: publication-time view
  // ---------------------------------------------------------------------------
  function dayKey(date) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }

  // Calendar arithmetic in the reader's local time zone. Subtracting 24h is wrong on the days
  // daylight-saving time starts or ends (23h / 25h local days).
  function previousLocalDay(date) {
    const copy = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    copy.setDate(copy.getDate() - 1);
    return copy;
  }

  function dayLabel(date) {
    const now = new Date();
    const today = dayKey(now);
    const yesterday = dayKey(previousLocalDay(now));
    const key = dayKey(date);
    if (key === today) return 'Today';
    if (key === yesterday) return 'Yesterday';
    return date.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
  }

  async function renderTimeline(container) {
    const status = document.getElementById('timeline-status');
    const region = new URLSearchParams(location.search).get('region');
    const selected = REGIONS.includes(region) ? region : 'global';
    container.setAttribute('aria-busy', 'true');
    try {
      const data = await fetchJson(`/api/news?region=${encodeURIComponent(selected)}&limit=100&offset=0`);
      // Ingestion may use retrieval time for sorting when a publisher supplied no date.
      const items = (Array.isArray(data?.items) ? data.items : []).filter(item =>
        item?.feedDated === true && typeof item.published === 'string' && Number.isFinite(Date.parse(item.published))
      );
      const undated = (data?.items?.length || 0) - items.length;
      items.sort((a, b) => new Date(b.published) - new Date(a.published));

      const fetched = new Date();
      const input = document.getElementById('timeline-search');
      function draw() {
        const query = input?.value.trim().toLowerCase() || '';
        const visible = items.filter(item => !query || [item.headline,item.source]
          .some(value => String(value || '').toLowerCase().includes(query)));
        const groups = new Map();
        for (const item of visible) {
          const date = new Date(item.published);
          if (Number.isNaN(date.getTime())) continue;
          const key = dayKey(date);
          if (!groups.has(key)) groups.set(key, { date, items: [] });
          groups.get(key).items.push(item);
        }

        if (!groups.size) {
          container.replaceChildren(
            el('p', { className: 'desk-state' }, query ? 'No loaded reports match. Clear your search to see all dated stories.' : 'No reports with publisher dates in this sample.')
          );
        } else {
          container.replaceChildren(
            ...[...groups.entries()].map(([key, group]) =>
              el(
                'section',
                { className: 'timeline-item', 'aria-labelledby': `day-${key}` },
                el('h2', { className: 'timeline-day', id: `day-${key}` }, dayLabel(group.date)),
                el(
                  'ol',
                  { className: 'desk-stories' },
                  ...group.items.map(item => storyItem(item, { timeStyle: 'clock' }))
                )
              )
            )
          );
        }
        if (status) {
          const notes = [REGION_LABELS[selected], visible.length + ' of ' + items.length + ' dated reports shown',
            freshnessText(data, fetched)];
          if (undated > 0) notes.push(`${undated} undated ${undated === 1 ? 'story' : 'stories'} left off`);
          status.textContent = notes.join(' · ');
        }
      }
      const clear = document.getElementById('timeline-clear');
      if (input && clear) {
        input.oninput = draw;
        clear.onclick = () => {
          input.value = '';
          draw();
          input.focus();
        };
      }
      draw();
      document.body.dataset.timeline = 'ready';
    } catch (error) {
      console.warn('GlobalDeets timeline unavailable:', error);
      container.replaceChildren(
        failureNode('The reporting timeline could not be loaded right now.', () => renderTimeline(container))
      );
      if (status) status.textContent = 'Timeline unavailable';
      document.body.dataset.timeline = 'error';
    } finally {
      container.removeAttribute('aria-busy');
    }
  }

  // ---------------------------------------------------------------------------
  // categories.html: browse by feed region and source
  // ---------------------------------------------------------------------------
  async function renderBrowse(container) {
    const sourceList = document.getElementById('browse-sources');
    const [coverage, sources] = await Promise.allSettled([
      fetchJson('/api/news/coverage'),
      fetchJson('/api/news/sources'),
    ]);

    const regionStats = new Map(
      (coverage.status === 'fulfilled' && Array.isArray(coverage.value?.regions)
        ? coverage.value.regions
        : []
      ).map(region => [region.region, region])
    );
    for (const card of container.querySelectorAll('[data-region]')) {
      const stats = regionStats.get(card.dataset.region);
      const count = card.querySelector('.browse-region-count');
      const total = card.dataset.region === 'global' ? coverage.value?.totalSources : stats?.sourceCount;
      if (count && Number.isFinite(total)) {
        count.textContent = total + (total === 1 ? ' source' : ' sources');
      }
    }

    if (!sourceList) return;
    if (sources.status !== 'fulfilled') {
      sourceList.replaceChildren(
        el('li', {}, failureNode('The source list could not be loaded right now.', () => renderBrowse(container)))
      );
      return;
    }
    const entries = (Array.isArray(sources.value?.sources) ? sources.value.sources : [])
      .filter(source => source?.name)
      .sort((a, b) => a.name.localeCompare(b.name));
    const displayName = (type,code) => {
      try { return new Intl.DisplayNames(['en'],{type}).of(code) || code; }
      catch { return code; }
    };
    sourceList.replaceChildren(
      ...entries.map(source => {
        const evidenceUrl = safeUrl(Array.isArray(source.evidenceUrls) ? source.evidenceUrls[0] : null);
        const languages = Array.isArray(source.sourceLanguages) ? source.sourceLanguages : [];
        const facts = [
          source.organizationName && source.organizationName !== source.name ? source.organizationName : null,
          source.primaryCountry ? `Publisher based in ${displayName('region',source.primaryCountry)}` : null,
          languages.length ? `Language: ${languages.map(lang => displayName('language',lang)).join(', ')}` : null,
          source.sourceClass ? humanize(source.sourceClass) : null,
        ].filter(Boolean);
        return el(
          'li',
          { className: 'browse-source' },
          el('span', { className: 'browse-source-name' }, source.name),
          facts.length ? el('span', { className: 'browse-source-facts' }, facts.join(' · ')) : null,
          evidenceUrl
            ? el(
                'a',
                { className: 'browse-source-about', href: evidenceUrl, target: '_blank', rel: 'noopener noreferrer' },
                `Publisher documentation for ${source.name}`,
                el('span', { className: 'visually-hidden' }, ' (publisher documentation, opens in a new tab)')
              )
            : null
        );
      })
    );
    const input = document.getElementById('publisher-search');
    const count = document.getElementById('publisher-results');
    // Older cached HTML can receive this script before the new controls arrive.
    document.body.dataset.browse = 'ready';
    if (!input || !count) return;
    const cards = Array.from(sourceList.children);
    function filterPublishers() {
      const query = input.value.trim().toLowerCase();
      let shown = 0;
      cards.forEach((card,i) => {
        const source = entries[i];
        const searchable = [card.querySelector('.browse-source-name').textContent,
          card.querySelector('.browse-source-facts')?.textContent,source.primaryCountry,
          ...(source.sourceLanguages || [])].join(' ').toLowerCase();
        card.hidden = !searchable.includes(query);
        if (!card.hidden) shown++;
      });
      count.textContent = shown ? shown + ' of ' + cards.length + ' publishers' : 'No matching publishers';
    }
    input.oninput = filterPublishers;
    document.getElementById('publisher-clear').onclick = () => {
      input.value = '';
      filterPublishers();
      input.focus();
    };
    document.getElementById('publisher-filters').hidden = false;
    filterPublishers();
  }

  function init() {
    document.addEventListener('click', event => {
      const target = event.target instanceof window.Element ? event.target : event.target?.parentElement;
      const link = target?.closest?.('a.desk-story-context');
      if (!link) return;
      recordStoryMeasurement('story-context-opened', link.getAttribute('data-story-key'));
    });
    renderDateline();
    const latest = document.getElementById('desk-latest');
    if (latest) {
      document.getElementById('desk-refresh')?.addEventListener('click', () => {
        renderDateline();
        renderLatest(latest);
      });
      renderLatest(latest);
    }
    const timeline = document.getElementById('timeline-items');
    if (timeline) {
      const region = document.getElementById('timeline-region');
      const selected = new URLSearchParams(location.search).get('region');
      if (region) {
        for (const key of REGIONS) region.append(el('option',{value:key},REGION_LABELS[key]));
        region.value = REGIONS.includes(selected) ? selected : 'global';
        document.getElementById('timeline-filters').hidden = false;
      }
      renderTimeline(timeline);
    }
    const browse = document.getElementById('browse-regions');
    if (browse) renderBrowse(browse);
  }

  window.GlobalDeetsDesk = { storyItem, REGION_LABELS };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
