/**
 * GlobalDeets — shared primary navigation behavior (GD-038)
 * The "More" menu is a native <details> disclosure, so it works without JavaScript. This adds the
 * expected dismissal behavior: Escape closes it and returns focus to its toggle, and a click or
 * focus move outside closes it.
 */
(function () {
  'use strict';

  // Enhance the existing links in place so each page keeps its current-page
  // marker, native disclosure and no-script navigation.
  function groupLinks(menu) {
    const list = menu.querySelector('.nav-more-menu');
    if (!list || list.dataset.grouped) return;
    const groups = [
      ['Reporting', ['timeline.html', 'globe.html', 'worldmap.html']],
      ['Sources & evidence', ['source-discovery.html', 'source-network.html', 'knowledge.html', '/observatory/coverage/']],
      ['GlobalDeets', []],
    ];
    const rows = Array.from(list.children);
    const href = row => row.querySelector('a')?.getAttribute('href');
    const shared = [
      ['source-discovery.html', 'Explore publishers & languages'],
      ['source-network.html', 'Who is behind the news?'],
      ['donate.html', 'Support GlobalDeets'],
    ];
    for (const [path, label] of shared) {
      if (rows.some(row => href(row) === path)) continue;
      const row = document.createElement('li');
      const link = document.createElement('a');
      link.href = path;
      link.textContent = label;
      row.append(link);
      rows.push(row);
    }
    const buckets = groups.map(() => []);
    for (const row of rows) {
      const index = groups.findIndex(([, links]) => links.includes(href(row)));
      buckets[index < 0 ? groups.length - 1 : index].push(row);
    }
    const fragment = document.createDocumentFragment();
    buckets.forEach((bucket, index) => {
      if (!bucket.length) return;
      const title = document.createElement('li');
      title.className = 'nav-section-label';
      title.setAttribute('role', 'presentation');
      title.textContent = groups[index][0];
      fragment.append(title, ...bucket);
    });
    list.replaceChildren(fragment);
    list.dataset.grouped = 'true';
  }

  function init() {
    const menus = document.querySelectorAll('details.nav-more');
    menus.forEach(menu => {
      groupLinks(menu);
      const toggle = menu.querySelector('summary');
      menu.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || !menu.open) return;
        menu.open = false;
        toggle?.focus();
      });
      menu.addEventListener('focusout', event => {
        if (menu.open && event.relatedTarget && !menu.contains(event.relatedTarget)) menu.open = false;
      });
    });
    document.addEventListener('click', event => {
      menus.forEach(menu => {
        if (menu.open && !menu.contains(event.target)) menu.open = false;
      });
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
