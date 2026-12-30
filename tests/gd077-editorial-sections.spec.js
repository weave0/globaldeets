const { expect, test } = require('@playwright/test');

const published = new Date().toISOString();
const items = [
  { id: 'opinion', source: 'Premium Times', sourceId: 'premium-times', headline: 'Opinion & context', sourceUrl: 'https://www.premiumtimesng.com/opinion/one.html', publisherSection: 'opinion' },
  { id: 'promoted', source: 'Premium Times', sourceId: 'premium-times', headline: 'Publisher-promoted item', sourceUrl: 'https://www.premiumtimesng.com/promoted/two.html', publisherSection: 'promoted-stories' },
  { id: 'other', source: 'Premium Times', sourceId: 'premium-times', headline: '<script>literal headline</script>', sourceUrl: 'https://www.premiumtimesng.com/news/three.html', publisherSection: '<script>untrusted label</script>' },
].map(item => ({ ...item, region: 'africa', lang: 'en', originalLang: 'en', published, feedDated: true, displayMode: 'headline-link', summary: null }));

test.beforeEach(async ({ page }) => {
  await page.route('**/api/news**', async route => {
    const pathname = new URL(route.request().url()).pathname;
    const body = pathname === '/api/news' ? { cached: false, total: items.length, items } : {};
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
});

test('News shows publisher section labels without rendering unknown or injected labels', async ({ page }) => {
  await page.goto('/news.html');
  const cards = page.locator('#news-grid .news-card');
  await expect(cards).toHaveCount(3);
  await expect(cards.filter({ hasText: 'Opinion & context' }).locator('.news-publisher-section')).toHaveText('Publisher section: Opinion');
  await expect(cards.filter({ hasText: 'Publisher-promoted item' }).locator('.news-publisher-section')).toHaveText('Publisher section: Promoted stories');
  const other = cards.filter({ hasText: '<script>literal headline</script>' });
  await expect(other.getByRole('heading')).toHaveText('<script>literal headline</script>');
  await expect(other.locator('.news-publisher-section')).toHaveCount(0);
  await expect(other.locator('script')).toHaveCount(0);
});

test('World Desk and Timeline preserve known labels without inventing a section for other items', async ({ page }) => {
  for (const path of ['/index.html', '/timeline.html']) {
    await page.goto(path);
    await expect(page.locator('.desk-publisher-section').filter({ hasText: 'Publisher section: Opinion' }).first()).toBeVisible();
    await expect(page.locator('.desk-publisher-section').filter({ hasText: 'Publisher section: Promoted stories' }).first()).toBeVisible();
    await expect(page.getByText('untrusted label', { exact: false })).toHaveCount(0);
  }
});
