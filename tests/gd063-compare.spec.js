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
