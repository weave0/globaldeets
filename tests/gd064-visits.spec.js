const { test, expect } = require('@playwright/test');

const key = 'globaldeets.visits.v1';
const report = (sourceId, region, published) => ({
  feedDated: sourceId !== 'fallback', sourceId, source: sourceId.toUpperCase(), region, published,
  sourceUrl: 'https://example.org/' + sourceId, headline: sourceId + ' headline',
});
const baseline = () => ({
  global: { at: Date.now() - 3600000, ids: ['old'], counts: {
    global: 0, asia: 1, europe: 0, africa: 0, americas: 0, pacific: 0, 'middle-east': 0,
  } },
});
async function mock(page, mode = 'online') {
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url());
    if (url.pathname !== '/api/news') return route.fulfill({ json: {} });
    if (mode === 'failure') return route.fulfill({ status: 503 });
    const recent = new Date(Date.now() - 120000).toISOString();
    const items = mode === 'empty' ? [] : url.searchParams.get('offset') !== '0'
      ? [report('late', 'europe', recent)]
      : [report('fresh', 'africa', recent), report('old', 'asia', '2021-02-01T00:00:00Z'),
        report('future', 'asia', '2099-01-01T00:00:00Z'), report('fallback', 'global', recent)];
    return route.fulfill({ json: { items, total: 5, offlineCopyAt: mode === 'offline' ? recent : null } });
  });
}
async function seed(page) {
  await page.addInitScript(({ key, visits }) => {
    localStorage.setItem(key, JSON.stringify(visits));
    localStorage.setItem('globaldeets.desk.v1', JSON.stringify(['region:africa']));
  }, { key, visits: baseline() });
}

test('opt-in saves only aggregates and erase removes the visit record', async ({ page }) => {
  await mock(page);
  await page.goto('/news.html#catch-up');
  await expect(page.locator('.news-card')).toHaveCount(4);
  expect(await page.evaluate(k => localStorage.getItem(k), key)).toBeNull();
  await page.locator('#visit-switch').click();
  await expect(page.locator('#visit-note')).toContainText('Starting point saved');
  const data = await page.evaluate(k => JSON.parse(localStorage.getItem(k)), key);
  expect(Object.keys(data.global).sort()).toEqual(['at', 'counts', 'ids']);
  expect(data.global.counts.asia).toBe(2);
  await page.reload();
  await expect(page.locator('#visit-count')).toContainText('0 newer');
  await page.locator('#visit-switch').click();
  expect(await page.evaluate(k => localStorage.getItem(k), key)).toBeNull();
});

test('newer loaded stories, preferences and first-page changes stay distinct on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await mock(page);
  await seed(page);
  await page.goto('/news.html#catch-up');
  await expect(page.locator('#visit-count')).toHaveText('1 newer of 4 loaded · 1 match My World Desk');
  await expect(page.locator('#visit-publishers')).toContainText('FRESH');
  await expect(page.locator('#visit-regions')).toContainText('Africa0 → 1');
  expect(await page.locator('#visit-dialog').evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  await page.locator('#visit-filter').click();
  await expect(page.locator('.news-headline')).toHaveText(['fresh headline']);
  await page.locator('#load-more-btn').click();
  await expect(page.locator('.news-card')).toHaveCount(2);
  await page.locator('#visit-open').click();
  await expect(page.locator('#visit-count')).toContainText('2 newer of 5');
  await expect(page.locator('#visit-publishers')).not.toContainText('LATE');
  await page.keyboard.press('Escape');
  await page.locator('#news-search').fill('old headline');
  await page.getByRole('button', { name: 'Remove time filter' }).click();
  await expect(page.locator('.news-headline')).toHaveText(['old headline']);
  await page.locator('.region-tab[data-region="asia"]').click();
  await expect(page.locator('.news-card')).toHaveCount(4);
  await page.locator('#visit-open').click();
  await expect(page.locator('#visit-note')).toContainText('Starting point saved for Asia');
});

for (const mode of ['offline', 'empty', 'failure']) {
  test(mode + ' does not advance the comparison', async ({ page }) => {
    await mock(page, mode);
    await seed(page);
    await page.goto('/news.html#catch-up');
    await expect(page.locator('#news-grid')).not.toHaveAttribute('aria-busy', 'true');
    await expect(page.locator('#visit-report')).toBeHidden();
    expect(await page.evaluate(k => JSON.parse(localStorage.getItem(k)).global.ids, key)).toEqual(['old']);
  });
}
