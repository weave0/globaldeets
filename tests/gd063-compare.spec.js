const { test, expect } = require('@playwright/test');

test.beforeEach(async ({ page }) => {
  const sources = ['Maple', 'Cedar', 'Elm', 'Ash', 'Invalid'].map(name => ({
    sourceId: name.toLowerCase(), name, ownershipOperator: name + ' Media',
  }));
  const items = sources.map(({ sourceId, name }, i) => ({
    sourceId, source: name, headline: name + ' report', region: 'asia',
    sourceUrl: i === 4 ? 'javascript:void(0)' : 'https://example.com/' + (i === 1 ? 0 : i),
    published: '2026-12-01T11:00:00Z',
    story: i < 2 ? { storyKey: 'sample', href: '/story/sample/' } : undefined,
    translated: i === 0, originalHeadline: i === 0 ? '原文 <img>' : undefined,
  }));
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    return route.fulfill({ json: path === '/api/news/sources' ? { sources } :
      path === '/api/news' ? { items, total: items.length } : {} });
  });
  await page.goto('/news.html');
  await expect(page.locator('.compare-add')).toHaveCount(4);
});

test('retains selections across search and checks exact URLs and reviewed story records', async ({ page }) => {
  const pick = page.locator('.compare-add');
  await pick.first().click();
  await page.locator('#news-search').fill('Cedar');
  await pick.first().click();
  await page.locator('#compare-open').click();
  const dialog = page.locator('#compare-dialog');
  await expect(dialog).toContainText('share a reviewed story record');
  await expect(dialog).toContainText('identical article URL');
  await expect(dialog.locator('h3').first()).toHaveText('原文 <img>');
  await expect(dialog.locator('img')).toHaveCount(0);
  await expect(dialog).toContainText('Machine translation');
  await expect(dialog).toContainText('Cedar Media');
  await page.keyboard.press('Escape');
  await expect(page.locator('#compare-open')).toBeFocused();
  await page.locator('#news-search').fill('');
  await pick.nth(2).click();
  await expect(pick.nth(3)).toBeDisabled();
  await page.locator('#compare-open').click();
  await expect(dialog).toContainText('common event has not been verified');
  await page.getByRole('button', { name: 'Remove Elm report' }).click();
  await expect(dialog.locator('section')).toHaveCount(2);
  await dialog.getByText('Close', { exact: true }).click();
  await page.locator('#compare-clear').click();
  await expect(page.locator('#compare-bar')).toBeHidden();
  await expect(pick.nth(3)).toBeEnabled();
});

test('narrow comparison fits and never stores a reading history', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  const pick = page.locator('.compare-add');
  await pick.first().click();
  await page.locator('#compare-open').click();
  await expect(page.locator('#compare-evidence')).toContainText('Choose another report');
  await page.keyboard.press('Escape');
  await pick.nth(2).click();
  await page.locator('#compare-open').click();
  const dialog = page.locator('#compare-dialog');
  await expect(dialog.locator('section')).toHaveCount(2);
  expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  await page.reload();
  await expect(page.locator('#compare-bar')).toBeHidden();
  await expect(page.locator('.compare-add[aria-pressed="true"]')).toHaveCount(0);
});

test('only exact live distribution pairs get a shared evidence note', async ({ page }) => {
  const origin = { sourceId: 'ap', url: 'https://apnews.com/article/test-origin' };
  const republication = { sourceId: 'guardian', url: 'https://www.theguardian.com/test-copy' };
  const sourceFingerprint = 'test-fingerprint';
  const records = [{
    id: 'test-pair', status: 'active', relation: 'wire-attributed-version',
    title: 'Reviewed pair', evidenceSummary: 'Attribution checked in both reports.',
    publishedOn: '2026-01-01', reviewedAt: '2026-01-03', origin, republication,
  }];
  const items = [origin, republication, { ...origin, url: origin.url + '?other=1' }]
    .map(({ sourceId, url }) => ({ source: sourceId, sourceId, sourceUrl: url, headline: 'Similar headline' }));
  await page.route('**/api/news**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/news/syndication') return route.fulfill({ json: {
      schemaVersion: 1, scope: 'reviewed-article-pairs-only', validation: { valid: true },
      sourceFingerprint, records,
    } });
    return route.fulfill({ json: path === '/api/news' ? { sourceFingerprint, items, total: 3 } : {} });
  });
  await page.reload();
  await expect(page.locator('#news-grid .news-distribution-context')).toHaveCount(2);
  const pick = page.locator('.compare-add');
  await pick.nth(1).click();
  await pick.nth(2).click();
  await page.locator('#compare-open').click();
  const evidence = page.locator('#compare-evidence');
  await expect(evidence).not.toContainText('distribution relationship');
  await page.keyboard.press('Escape');
  await pick.first().click();
  await page.locator('#compare-open').click();
  await expect(evidence).toContainText('distribution relationship');
  await page.evaluate(() => window.dispatchEvent(new window.Event('offline')));
  await expect(evidence).not.toContainText('distribution relationship');
  await expect(page.locator('#compare-dialog .news-distribution-context')).toHaveCount(0);
});
