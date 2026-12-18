const { test, expect } = require('@playwright/test');

test('publisher mix rotates matching headlines and restores chronological order', async ({ page }) => {
  const items = ['A1', 'A2', 'B1', 'C1', 'B2'].map((headline, index) => ({
    headline,
    sourceId: headline[0].toLowerCase(),
    source: headline[0],
    sourceUrl: 'https://example.org/' + headline,
    region: 'asia',
    published: new Date(Date.UTC(2026, 0, 1, 12, 0, 50 - index)).toISOString(),
  }));
  await page.route('**/api/**', route => route.fulfill({
    json: new URL(route.request().url()).pathname === '/api/news'
      ? { items, total: items.length } : {},
  }));
  await page.goto('/news.html?region=asia');
  const headlines = page.locator('#news-grid .news-headline');
  const order = page.locator('#news-order');
  await expect(headlines).toHaveText(['A1', 'A2', 'B1', 'C1', 'B2']);
  await order.selectOption('mix');
  await expect(headlines).toHaveText(['A1', 'B1', 'C1', 'A2', 'B2']);
  await expect(page.locator('#news-status')).toContainText('3 identified sources');
  await page.reload();
  await expect(order).toHaveValue('mix');
  await page.locator('#news-search').fill('2');
  await expect(headlines).toHaveText(['A2', 'B2']);
  await expect(page.locator('#news-status')).toContainText('2 identified sources');
  await page.locator('#news-search').fill('');
  await order.selectOption('latest');
  await expect(headlines).toHaveText(['A1', 'A2', 'B1', 'C1', 'B2']);
  expect(new URL(page.url()).search).toBe('?region=asia');
});
