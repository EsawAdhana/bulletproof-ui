// Renders the report's review page figures from the Dec 1 rehearsal, whose runs are kept in the
// demo app's .git/bulletproof/runs/ on this Mac. Run: node docs/demo/shoot-figures.mjs
//
// The architecture figure comes from architecture.mmd through the Mermaid CLI:
//   npx -p @mermaid-js/mermaid-cli@11 mmdc -i docs/demo/architecture.mmd -o docs/demo/architecture.png -s 2 -w 1600 -b white
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const RUNS = join(homedir(), 'Projects/Classes/CS146S/expo-demo/.git/bulletproof/runs');

const browser = await chromium.launch();
try {
  // Each review page is cut off just above a heading, so the figure shows the verdict and what
  // the developer reads first.
  for (const [run, name, stopAt] of [
    ['2026-12-02T06-00-43-151Z-3ndg', 'final-round1-review.png', 'Questions for you'],
    ['2026-12-02T06-03-57-395Z-jqqd', 'final-pass-review.png', "Judge's summary"],
  ]) {
    const file = join(RUNS, run, 'review.html');
    if (!existsSync(file)) {
      console.log(`skipped ${name}: ${file} is not on this machine`);
      continue;
    }
    const p = await browser.newPage({ viewport: { width: 1000, height: 800 }, deviceScaleFactor: 2, colorScheme: 'light' });
    await p.goto(pathToFileURL(file).href);
    const bottom = await p.evaluate((text) => {
      const h = [...document.querySelectorAll('h2, h3')].find((e) => e.textContent.startsWith(text));
      if (!h) throw new Error(`no heading starts with "${text}"`);
      return h.getBoundingClientRect().top + window.scrollY - 12;
    }, stopAt);
    await p.screenshot({ path: join(HERE, name), clip: { x: 0, y: 0, width: 1000, height: bottom }, fullPage: true });
    console.log(`wrote ${name}`);
  }
} finally {
  await browser.close();
}
