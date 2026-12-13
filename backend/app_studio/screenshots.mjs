import { chromium } from 'playwright';
import { mkdir } from 'node:fs/promises';
const browser = await chromium.launch({
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
});
try {
  await mkdir('listing/screenshots', { recursive: true });
  for (const [label, width, height, scale] of [
    ['iphone', 440, 956, 3],
    ['android', 360, 640, 3],
    ['ipad', 1032, 1376, 2],
  ]) {
    const page = await browser.newPage({
      viewport: { width, height },
      deviceScaleFactor: scale,
      isMobile: true,
      hasTouch: true,
    });
    await page.route(/^https?:/, (route) => route.abort());
    await page.goto(new URL('./demo/index.html', import.meta.url).href);
    await page.locator('h1').waitFor({ timeout: 5000 });
    const nav = page.locator('nav button');
    for (let i = 0; i < Math.min(await nav.count(), 5); i++) {
      await nav.nth(i).click();
      await page.screenshot({ path: 'listing/screenshots/' + label + '-' + (i + 1) + '.png' });
    }
    await page.close();
  }
} finally {
  await browser.close();
}
