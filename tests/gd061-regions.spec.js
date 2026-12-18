const { test, expect } = require('@playwright/test');

async function openDesk(page, regions, offline = false) {
  const items = regions.map((region, i) => ({
    headline: 'Report ' + i,
    source: 'Desk ' + i,
    sourceId: 'desk-' + i,
    region: region === 'invalid-link' ? 'africa' : region,
    sourceUrl: region === 'invalid-link' ? 'file:///example' : 'https://example.org/' + i,
  }));
  await page.route('**/api/news**', route => {
    const url = new URL(route.request().url());
    if (url.searchParams.get('mode') !== 'diverse') return route.fulfill({ json: {} });
    if (regions.includes('outage')) return route.fulfill({ status: 503 });
    return route.fulfill({
      headers: offline ? {
        'Access-Control-Expose-Headers': 'X-GlobalDeets-Offline-Copy',
        'X-GlobalDeets-Offline-Copy': new Date().toISOString(),
      } : {},
      json: { items, total: 240 },
    });
  });
  await page.goto('/index.html');
  await expect(page.locator('body')).toHaveAttribute('data-desk-latest', /ready|error/);
}

test('regional counts describe only linked selections and route to the directory', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await openDesk(page, ['global', 'asia', 'asia', 'europe', 'invalid-link'], true);
  const summary = page.locator('#desk-region-summary');
  await expect(summary).toContainText('Saved copy');
  await expect(summary).toContainText('2 of 6');
  await expect(summary).toContainText('1 from global feeds');
  await expect(page.locator('.desk-region-links a[href$="=asia"] .desk-region-count')).toHaveText('2');
  await expect(page.locator('#desk-beyond a')).toHaveCount(4);
  await expect(page.locator('#desk-beyond a[href*="region=africa"]'))
    .toHaveAttribute('href', 'source-discovery.html?region=africa&status=all');
  await expect(page.locator('#desk-beyond a[href*="region=asia"]')).toHaveCount(0);
  expect(await page.locator('#desk-beyond').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
});

test('all six regions offer language discovery', async ({ page }) => {
  await openDesk(page, ['americas', 'europe', 'asia', 'africa', 'pacific', 'middle-east']);
  await expect(page.locator('#desk-region-summary')).toContainText('6 of 6');
  await expect(page.locator('#desk-beyond a')).toHaveAttribute('href', 'source-discovery.html?lang=unrepresented');
});

for (const regions of [[], ['outage'], ['asia', 'unknown'], ['invalid-link']]) {
  test('avoid misleading gaps for ' + (regions.join(',') || 'empty selection'), async ({ page }) => {
    await openDesk(page, regions);
    await expect(page.locator('.desk-region-count')).toHaveCount(0);
    await expect(page.locator('#desk-beyond')).toBeHidden();
    await expect(page.locator('.desk-region-links a')).toHaveCount(6);
  });
}
