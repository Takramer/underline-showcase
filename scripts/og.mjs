// Regenerates public/og.png from scripts/og.html.
//
//   npx --yes -p @playwright/test node scripts/og.mjs
//
// Playwright is deliberately NOT a devDependency: this runs about twice a year,
// and adding it would make every CI run install a browser toolchain to build a
// site that never opens one. npx fetches it for the one run.
//
// Exists so the social card is a build artefact with a source, not a binary
// someone has to redraw by hand when the copy changes.
import { chromium } from '@playwright/test'

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } })
await page.goto(new URL('./og.html', import.meta.url).href, { waitUntil: 'networkidle' })
await page.waitForTimeout(1000) // webfonts settle before the shot
await page.screenshot({ path: new URL('../public/og.png', import.meta.url).pathname })
await browser.close()
console.log('wrote public/og.png')
