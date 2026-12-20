const { test, expect } = require('@playwright/test');

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  const sources = ['Mango', 'Maple', 'Lime'].map(name => ({ sourceId: name.toLowerCase(), name }));
  const items = sources.map(({ sourceId, name }, i) => ({
    sourceId, source: name, headline: name + ' report',
    region: ['asia', 'europe', 'africa'][i], sourceUrl: 'https://example.org/' + sourceId,
  }));
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    return route.fulfill({ json: path === '/api/news/sources' ? { sources } :
      path === '/api/news' ? { items, total: items.length } : {} });
  });
});

test('preferences combine, survive reload, stay out of normal feed and can be erased', async ({ page }) => {
  await page.goto('/news.html#my-desk');
  const cards = page.locator('.news-headline');
  await page.getByLabel('Asia', { exact: true }).check();
  await page.getByLabel('Maple', { exact: true }).check();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.locator('#my-toggle').click();
  await expect(cards).toHaveText(['Mango report', 'Maple report']);
  await page.reload();
  await expect(cards).toHaveCount(2);
  await page.locator('#news-search').fill('Lime');
  await page.getByRole('button', { name: 'Turn off My World Desk' }).click();
  await expect(cards).toHaveText(['Lime report']);
  await page.reload();
  await expect(cards).toHaveCount(3);
  await page.locator('#my-desk summary').click();
  await expect(page.getByLabel('Maple', { exact: true })).toBeChecked();
  await page.locator('#my-reset').click();
  await page.reload();
  await expect(page.locator('#my-toggle')).toBeDisabled();
});

test('blocked storage still supports temporary choices', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', { get() { throw new Error('blocked'); } });
  });
  await page.goto('/news.html#my-desk');
  await page.getByLabel('Africa', { exact: true }).check();
  await expect(page.locator('#my-storage')).toContainText('this page only');
  await page.locator('#my-toggle').click();
  await expect(page.locator('.news-headline')).toHaveText(['Lime report']);
});

test('short phone keeps both closed controls on one line and expands preferences across the reader', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await page.goto('/news.html');
  const personal = page.locator('#my-desk summary');
  const coverage = page.locator('#news-sources-coverage summary');
  await expect(personal).toBeVisible();
  const left = await personal.boundingBox();
  const right = await coverage.boundingBox();
  expect(left.y).toBeCloseTo(right.y, 0);
  expect(left.height).toBeGreaterThanOrEqual(44);
  expect(right.height).toBeGreaterThanOrEqual(44);
  await personal.click();
  expect((await personal.boundingBox()).width).toBeGreaterThan(left.width * 1.8);
});
