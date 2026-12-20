const { test, expect } = require('@playwright/test');

const coverageFixture = {
  totalSources: 21,
  totalRegions: 7,
  subnationalReporting: { sourceCount: 2 },
  admission: { reviewedSources: 21, unresolvedRights: 3 },
  gaps: [
    { severity: 'high', title: 'Language diversity', action: 'Expand governed source coverage' },
    { severity: 'medium', title: 'Local reporting depth', action: 'Add reviewed local sources' },
    { severity: 'medium', title: 'Primary evidence density', action: 'Expand institutional evidence' },
  ],
};

const sourcesFixture = {
  sources: [
    {
      sourceId: 'reuters',
      name: 'Reuters',
      sourceClass: 'news-agency',
      evidenceRole: 'reporting',
      reviewedScope: 'global',
      operator: 'Thomson Reuters',
    },
  ],
};

const admissionFixture = {
  sources: [
    {
      sourceId: 'reuters',
      rightsState: 'unknown',
      reviewedAt: '2026-09-01',
      currentUse: 'headline-link',
    },
  ],
  summary: { reviewedSources: 21, unresolvedRights: 3 },
};

const healthFixture = {
  sourceHealth: Array.from({ length: 21 }, (_, index) => ({
    sourceId: index === 0 ? 'reuters' : `source-${index}`,
    healthy: index !== 20,
  })),
  checkedAt: new Date().toISOString(),
};

const newsFixture = {
  total: 3,
  items: [
    {
      id: 'mobile-1',
      headline: 'Global leaders meet for climate talks',
      sourceUrl: 'https://example.com/story-1',
      source: 'Reuters',
      sourceId: 'reuters',
      region: 'global',
      published: new Date().toISOString(),
      displayMode: 'headline-link',
    },
    {
      id: 'mobile-2',
      headline: 'Regional infrastructure update',
      sourceUrl: 'https://example.com/story-2',
      source: 'Reuters',
      sourceId: 'reuters',
      region: 'americas',
      published: new Date().toISOString(),
      displayMode: 'headline-link',
    },
    {
      id: 'mobile-3',
      headline: 'Markets react to policy decision',
      sourceUrl: 'https://example.com/story-3',
      source: 'Reuters',
      sourceId: 'reuters',
      region: 'europe',
      published: new Date().toISOString(),
      displayMode: 'headline-link',
    },
  ],
};

async function fulfillNewsApi(route) {
  const url = new URL(route.request().url());
  let fixture = newsFixture;
  if (url.pathname === '/api/news/coverage') fixture = coverageFixture;
  if (url.pathname === '/api/news/sources') fixture = sourcesFixture;
  if (url.pathname === '/api/news/admission') fixture = admissionFixture;
  if (url.pathname === '/api/news/health') fixture = healthFixture;

  await route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(fixture),
  });
}

async function expectNoHorizontalOverflow(page) {
  const overflow = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
    bodyScrollWidth: document.body.scrollWidth,
  }));
  expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.viewport + 1);
  expect(overflow.bodyScrollWidth).toBeLessThanOrEqual(overflow.viewport + 1);
}

async function expectPracticalTouchTarget(locator, minimum = 44) {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  expect(box.width).toBeGreaterThanOrEqual(minimum);
  expect(box.height).toBeGreaterThanOrEqual(minimum);
}

test.beforeEach(async ({ page }) => {
  await page.route('**/api/news**', fulfillNewsApi);
});

test('mobile homepage fits, exposes governed metrics, and keeps navigation reachable', async ({ page }) => {
  await page.goto('/index.html');

  await expect(page.getByRole('heading', { name: /Explore the reporting landscape/i })).toBeVisible();
  await expect(page.locator('#desk-audit-publishers')).toHaveText('1');
  await expect(page.locator('#desk-audit-regions')).toHaveText('3');
  await expect(page.locator('#desk-audit-total')).toHaveText('3');
  await expect(page.locator('#desk-audit-share')).toHaveText('100%');
  await expect(page.locator('#desk-selection-note')).toContainText('not event locations or impartiality');
  await expect(page.getByRole('navigation', { name: 'Primary navigation' })).toBeVisible();
  await expect(page.locator('#coverage-explorer')).toBeVisible();
  await expect(page.locator('#globe-hero-container')).toHaveCount(0);
  await expectNoHorizontalOverflow(page);

  await expect(page.locator('.ecosystem-toggle')).toHaveCount(0);
  await expect(page.locator('#ecosystem-dropdown')).toHaveCount(0);
  await expect(page.locator('.gfd-ecosystem-nav')).toHaveCount(0);

  const firstNavButton = page.locator('header .primary-nav .nav-icon-btn').first();
  await expect(firstNavButton).toBeVisible();
  await expectPracticalTouchTarget(firstNavButton);
});

test('mobile news reader fits and keeps evidence controls usable', async ({ page }) => {
  await page.goto('/news.html');

  await expect(page.getByRole('heading', { name: /Latest reporting/i })).toBeVisible();
  await expect(page.locator('#news-grid .news-card')).toHaveCount(3);
  const order = page.locator('#news-order');
  await expectPracticalTouchTarget(order);
  await order.selectOption('mix');
  await expect(page.locator('#news-order-note')).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await page.locator('#news-search').fill('no-match-987654321');
  await expect(page.locator('.news-empty a')).toHaveAttribute('href', 'source-discovery.html?status=all');
  await page.locator('.news-empty button').click();
  await expect(page.locator('#news-grid .news-card')).toHaveCount(3);
  await order.selectOption('latest');
  // Coverage detail sits behind the "Sources & coverage" disclosure so stories come first.
  const disclosureToggle = page.locator('#news-sources-coverage summary');
  await expectPracticalTouchTarget(disclosureToggle);
  await disclosureToggle.click();
  await expect(page.locator('#news-coverage-context')).toBeVisible();
  await expect(page.locator('.news-source-context').first()).toBeAttached();
  await expectNoHorizontalOverflow(page);

  const tabs = page.locator('.region-tab');
  expect(await tabs.count()).toBeGreaterThan(1);
  await expect(tabs.first()).toBeVisible();
  await expectPracticalTouchTarget(tabs.first());

  const sourceContext = page.locator('.news-source-context').first();
  const sourceSummary = sourceContext.locator('summary');
  await expectPracticalTouchTarget(sourceSummary);
  await sourceSummary.click();
  await expect(sourceContext.locator('.news-source-context-body')).toBeVisible();

  const publisherLink = page.locator('.news-read-link').first();
  await expect(publisherLink).toBeVisible();
  await expectPracticalTouchTarget(publisherLink);

  await expectNoHorizontalOverflow(page);
});

test('World Desk shortcuts, compact reading and grouped navigation fit narrow screens', async ({ page }) => {
  await page.goto('/index.html');
  const list = page.locator('#desk-latest');
  const first = list.locator('.desk-story').first();
  await expect(first.locator('.desk-story-read')).toBeVisible();
  const height = await list.evaluate(node => node.offsetHeight);
  await page.getByLabel('Compact view').check();
  await expect(first.locator('.desk-story-read')).toBeHidden();
  await expect(first.locator('.desk-story-headline a')).toHaveAttribute('href', 'https://example.com/story-1');
  await expect(first.locator('.desk-story-source')).toHaveText('Reuters');
  await expect(first.locator('.desk-story-flag')).toHaveText('Headline only');
  await expect(first.locator('.desk-story-context')).toBeVisible();
  expect(await list.evaluate(node => node.offsetHeight)).toBeLessThan(height);
  await expectNoHorizontalOverflow(page);
  await page.getByLabel('Compact view').uncheck();
  await expect(first.locator('.desk-story-read')).toBeVisible();
  const shortcuts = page.getByRole('navigation', { name: 'World Desk shortcuts' });
  await expect(shortcuts.locator('a')).toHaveCount(4);
  for (const link of await shortcuts.locator('a').all()) await expectPracticalTouchTarget(link);
  const toggle = page.locator('.nav-more summary');
  await toggle.click();
  const menu = page.locator('.nav-more-menu');
  await expect(menu.locator('.nav-section-label')).toHaveCount(3);
  const directory = menu.locator('a[href="source-discovery.html"]');
  await expect(directory).toHaveCount(1);
  await directory.focus();
  await expectNoHorizontalOverflow(page);
  await page.keyboard.press('Escape');
  await expect(toggle).toBeFocused();
  await expect(menu).toBeHidden();
});
