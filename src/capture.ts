// Screenshots each page at every viewport and color scheme in a hidden browser,
// and records the hard failures a user would hit: console errors, failed
// requests, and pages that scroll sideways.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright';
import { landedOnSignIn, signInPath, stateFor, type SavedLogin } from './auth.ts';
import { describeStep, stateSlug, type Config, type State } from './config.ts';
import type { Route } from './routes.ts';

export interface Shot {
  id: string;
  route: string;
  url: string;
  /** The clicked-into state from the config this shot is of, or absent for the page as it loads. */
  state?: string;
  viewport: string;
  scheme: 'light' | 'dark';
  /**
   * The page top to bottom as PNG bands of at most BAND pixels each (absolute paths),
   * or empty when the page could not be loaded. Bands, not one image: Chromium returns
   * blank pixels below about 40,000px in a single full-page screenshot.
   */
  bands: string[];
  /** Full page size in CSS pixels, as shot (height stops at maxShotHeight). */
  width: number;
  height: number;
  /** Set when the page is taller than maxShotHeight: everything below this was not shot. */
  cutAt: number | null;
  loadError: string | null;
  /** Set to where the page went when it sent the browser to the sign-in page instead. */
  signedOut: string | null;
  consoleErrors: string[];
  failedRequests: string[];
  /** How far the page scrolls sideways, in CSS pixels. 0 is correct. */
  overflowX: number;
}

export function shotId(route: string, viewport: string, scheme: string, state?: string): string {
  // /instructors/[slug] -> instructors-slug; a state adds @menu-open
  const slug = route === '/' ? 'home' : route.replace(/^\//, '').replace(/[[\]]/g, '').replace(/[^A-Za-z0-9]+/g, '-');
  return `${slug}${state ? `@${stateSlug(state)}` : ''}.${viewport}.${scheme}`;
}

/** The config's clicked-into states for a route at one viewport. */
export function statesFor(cfg: Config, route: string, viewport: string): State[] {
  return (cfg.states[route] ?? []).filter((s) => !s.viewports.length || s.viewports.includes(viewport));
}

// Hides the Next.js dev badge and toasts so they never show up as a difference.
const HIDE_DEV_UI = 'nextjs-portal, [data-nextjs-toast], #__next-build-watcher { display: none !important; }';

type Viewport = Config['viewports'][number];

/** Height of one screenshot band. Small enough to diff in memory, far below Chromium's limit. */
export const BAND = 4000;

function newContext(browser: Browser, vp: Viewport, scheme: 'light' | 'dark', baseUrl: string, login: SavedLogin | null): Promise<BrowserContext> {
  return browser.newContext({
    storageState: stateFor(login, baseUrl),
    viewport: { width: vp.width, height: vp.height },
    colorScheme: scheme,
    reducedMotion: 'reduce',
    deviceScaleFactor: 1,
    isMobile: vp.width < 600,
    hasTouch: vp.width < 600,
  });
}

/**
 * Pages go in order of closeness to the change, and each page is shot at every
 * viewport and scheme at once. If time runs out, the pages farthest from the
 * change are the ones left unchecked, not a whole viewport. A page's clicked-into
 * states come right after it, each in a fresh context so what one state clicked
 * (a dismissed banner saved in storage) never carries into the next page.
 */
export async function captureAll(
  browser: Browser,
  baseUrl: string,
  routes: Route[],
  cfg: Config,
  outDir: string,
  deadline: number,
  login: SavedLogin | null = null,
): Promise<Shot[]> {
  mkdirSync(outDir, { recursive: true });
  const combos = cfg.viewports.flatMap((vp) => cfg.schemes.map((scheme) => ({ vp, scheme })));
  const contexts = await Promise.all(combos.map((c) => newContext(browser, c.vp, c.scheme, baseUrl, login)));
  const shots: Shot[] = [];
  try {
    for (const r of routes) {
      const perCombo = await Promise.all(
        combos.map(async (c, i) => {
          const out = [await captureOne(contexts[i], baseUrl, r, c.vp.name, c.scheme, cfg, outDir, deadline, signInPath(cfg, login))];
          for (const st of statesFor(cfg, r.pattern, c.vp.name)) {
            const ctx = await newContext(browser, c.vp, c.scheme, baseUrl, login);
            try {
              out.push(await captureOne(ctx, baseUrl, r, c.vp.name, c.scheme, cfg, outDir, deadline, signInPath(cfg, login), st));
            } finally {
              await ctx.close();
            }
          }
          return out;
        }),
      );
      // Same order as before states existed: the page at every combo, then each state.
      const most = Math.max(...perCombo.map((x) => x.length));
      for (let k = 0; k < most; k++) for (const list of perCombo) if (list[k]) shots.push(list[k]);
    }
  } finally {
    await Promise.all(contexts.map((c) => c.close()));
  }
  return shots;
}

/** Shoots one page again in a fresh context, to tell a real failure from a flaky one. */
export async function captureAgain(browser: Browser, baseUrl: string, shot: Shot, cfg: Config, outDir: string, deadline: number, login: SavedLogin | null = null): Promise<Shot> {
  const vp = cfg.viewports.find((v) => v.name === shot.viewport)!;
  const ctx = await newContext(browser, vp, shot.scheme, baseUrl, login);
  try {
    mkdirSync(outDir, { recursive: true });
    const state = shot.state ? (cfg.states[shot.route] ?? []).find((s) => s.name === shot.state) : undefined;
    return await captureOne(ctx, baseUrl, { pattern: shot.route, url: shot.url, distance: 0 }, shot.viewport, shot.scheme, cfg, outDir, deadline, signInPath(cfg, login), state);
  } finally {
    await ctx.close();
  }
}

async function captureOne(
  ctx: BrowserContext,
  baseUrl: string,
  route: Route,
  viewport: string,
  scheme: 'light' | 'dark',
  cfg: Config,
  outDir: string,
  deadline: number,
  loginPath: string,
  state?: State,
): Promise<Shot> {
  const id = shotId(route.pattern, viewport, scheme, state?.name);
  const shot: Shot = { id, route: route.pattern, url: route.url, ...(state ? { state: state.name } : {}), viewport, scheme, bands: [], width: 0, height: 0, cutAt: null, loadError: null, signedOut: null, consoleErrors: [], failedRequests: [], overflowX: 0 };
  const left = deadline - Date.now();
  if (left < 5000) {
    shot.loadError = 'Ran out of time before this page.';
    return shot;
  }
  const page = await ctx.newPage();
  const origin = new URL(baseUrl).origin;
  page.on('console', (m) => {
    if (m.type() === 'error') shot.consoleErrors.push(normalize(m.text(), origin));
  });
  page.on('pageerror', (e) => shot.consoleErrors.push(normalize(String(e.message ?? e), origin)));
  page.on('requestfailed', (r) => {
    const why = r.failure()?.errorText ?? 'failed';
    if (!/ERR_ABORTED/.test(why)) shot.failedRequests.push(`${r.method()} ${normalize(r.url(), origin)} (${why})`);
  });
  page.on('response', (res) => {
    if (res.status() >= 400 && !res.url().includes('/__nextjs')) shot.failedRequests.push(`${res.request().method()} ${normalize(res.url(), origin)} (${res.status()})`);
  });
  try {
    if (scheme === 'dark' && cfg.darkSelector) await page.addInitScript(applyDarkSelector, cfg.darkSelector);
    for (const glob of state?.block ?? []) await page.route(glob, (r) => r.abort('failed'));
    await page.clock.setFixedTime(new Date(cfg.fixedTime));
    const res = await page.goto(baseUrl + route.url, { waitUntil: 'load', timeout: Math.min(90_000, left) });
    if (res && res.status() >= 400) shot.loadError = `Page returned HTTP ${res.status()}.`;
    await page.waitForLoadState('networkidle', { timeout: Math.min(10_000, Math.max(1000, deadline - Date.now())) }).catch(() => {});
    if (landedOnSignIn(route.url, page.url(), loginPath)) {
      shot.signedOut = new URL(page.url()).pathname;
      return shot;
    }
    await page.addStyleTag({ content: HIDE_DEV_UI });
    if (scheme === 'dark' && cfg.darkSelector) await page.evaluate(applyDarkSelector, cfg.darkSelector);
    await page.evaluate(() => document.fonts?.ready);
    await page.waitForTimeout(400);
    if (state) {
      const failed = await runSteps(page, state.steps, deadline);
      if (failed) {
        shot.loadError = failed;
        return shot;
      }
      await page.waitForLoadState('networkidle', { timeout: Math.min(5000, Math.max(1000, deadline - Date.now())) }).catch(() => {});
      await page.waitForTimeout(300);
    }
    // Compare with the device width, not window.innerWidth: a phone browser zooms out
    // to fit wide content, which grows innerWidth and hides the overflow.
    const deviceWidth = page.viewportSize()!.width;
    shot.overflowX = await page.evaluate((w) => Math.max(0, document.documentElement.scrollWidth - w), deviceWidth);
    await page.evaluate(pinFixedElements);
    const size = await page.evaluate(() => ({
      w: Math.max(document.documentElement.scrollWidth, document.body?.scrollWidth ?? 0),
      h: Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0),
    }));
    shot.width = Math.min(Math.max(size.w, deviceWidth), deviceWidth * 4);
    shot.height = Math.min(size.h, cfg.maxShotHeight);
    if (size.h > cfg.maxShotHeight) shot.cutAt = cfg.maxShotHeight;
    const mask = cfg.mask.map((s) => page.locator(s));
    for (let y = 0, i = 0; y < shot.height; y += BAND, i++) {
      const file = join(outDir, `${id}.${i}.png`);
      await page.screenshot({
        path: file,
        fullPage: true,
        clip: { x: 0, y, width: shot.width, height: Math.min(BAND, shot.height - y) },
        animations: 'disabled',
        caret: 'hide',
        mask,
      });
      shot.bands.push(file);
    }
  } catch (e: any) {
    shot.loadError = String(e?.message ?? e).split('\n')[0];
  } finally {
    await page.close();
  }
  return shot;
}

/** Runs a state's steps; says which step failed and why, or null when all ran. */
async function runSteps(page: Page, steps: State['steps'], deadline: number): Promise<string | null> {
  for (const [i, s] of steps.entries()) {
    const left = deadline - Date.now();
    const timeout = Math.max(1000, Math.min(5000, left));
    try {
      if ('click' in s) await page.locator(s.click).first().click({ timeout });
      else if ('hover' in s) await page.locator(s.hover).first().hover({ timeout });
      else if ('fill' in s) await page.locator(s.fill).first().fill(s.value, { timeout });
      else if ('press' in s) await page.keyboard.press(s.press);
      else if ('waitFor' in s) await page.locator(s.waitFor).first().waitFor({ state: 'visible', timeout });
      else await page.waitForTimeout(s.wait);
    } catch (e: any) {
      // Cut short by the check's own deadline: that says nothing about the page.
      if (left < 5000) return `Ran out of time at step ${i + 1} (${describeStep(s)}).`;
      const msg = String(e?.message ?? e).split('\n')[0];
      const why = /Timeout \d+ms exceeded/.test(msg) ? `nothing visible on the page matched it within ${Math.round(timeout / 1000)}s` : msg;
      return `step ${i + 1} (${describeStep(s)}) failed: ${why}`;
    }
  }
  return null;
}

/**
 * Chromium draws fixed elements wherever the viewport is when it shoots past it, so a
 * bottom bar or help button lands mid-page over content, at a spot that depends on how
 * far the page scrolled itself. Pin each into the page instead: ones that sit in the top
 * half of the screen where they are on the first screen, ones in the bottom half at the
 * very bottom of the page, where a user sees them once scrolled to the end. Sticky
 * elements stay where they sit in the flow. Runs in the page; must not use outer scope.
 */
export function pinFixedElements(): void {
  scrollTo(0, 0);
  const vh = innerHeight;
  const doc = document.documentElement;
  const pageHeight = Math.max(doc.scrollHeight, document.body?.scrollHeight ?? 0);
  const set = (el: HTMLElement, props: Record<string, string>) => {
    for (const [k, v] of Object.entries(props)) el.style.setProperty(k, v, 'important');
  };
  // A fixed element inside a transformed (or filtered, or contained) ancestor scrolls with
  // the page already: that ancestor, not the viewport, is what it is fixed to.
  const trapped = (el: Element) => {
    for (let a = el.parentElement; a && a !== doc; a = a.parentElement) {
      const cs = getComputedStyle(a);
      if (cs.transform !== 'none' || cs.filter !== 'none' || cs.perspective !== 'none' || /paint|layout|strict|content/.test(cs.contain) || /transform|filter/.test(cs.willChange)) return true;
    }
    return false;
  };
  const all = [...document.querySelectorAll<HTMLElement>('body *')];
  const fixed = all.filter((el) => getComputedStyle(el).position === 'fixed' && !trapped(el));
  const sticky = all.filter((el) => getComputedStyle(el).position === 'sticky');
  const shift = new Map<Element, number>();
  // A closed drawer parked beside the screen would widen the page once pinned.
  const onScreen = fixed.filter((el) => {
    const r = el.getBoundingClientRect();
    return r.right > 0 && r.left < innerWidth;
  });
  const plan = onScreen.map((el) => {
    const r = el.getBoundingClientRect();
    // Nested fixed elements move with the outermost one.
    let outer: Element | null = null;
    for (let a = el.parentElement; a; a = a.parentElement) if (fixed.includes(a as HTMLElement)) outer = a;
    const dy = outer ? (shift.get(outer) ?? 0) : r.top + r.height / 2 > vh / 2 ? Math.max(0, pageHeight - vh) : 0;
    shift.set(el, dy);
    return { el, top: r.top + dy, left: r.left, w: el.offsetWidth, h: el.offsetHeight, shown: r.width > 0 && r.height > 0 };
  });
  for (const el of sticky) set(el, { position: 'relative', top: 'auto', bottom: 'auto', left: 'auto', right: 'auto' });
  for (const p of plan) {
    if (!p.shown) continue;
    set(p.el, { position: 'absolute', top: '0px', left: '0px', right: 'auto', bottom: 'auto', margin: '0px', width: `${p.w}px`, height: `${p.h}px`, 'box-sizing': 'border-box' });
    const m = p.el.getBoundingClientRect();
    set(p.el, { top: `${p.top - m.top}px`, left: `${p.left - m.left}px` });
  }
}

/**
 * Turns on an app's own dark mode: '.dark' adds a class to <html>, '[data-theme="dark"]'
 * sets an attribute. Runs before the page's own scripts (when <html> may not exist
 * yet) and again after load, in case the app's script set its own default.
 */
export function applyDarkSelector(selector: string): void {
  const set = (root: Element) => {
    const cls = /^\.([\w-]+)$/.exec(selector);
    if (cls) return root.classList.add(cls[1]);
    const attr = /^\[([\w-]+)(?:=["']?([^"'\]]*)["']?)?\]$/.exec(selector);
    if (attr) root.setAttribute(attr[1], attr[2] ?? '');
  };
  if (document.documentElement) return set(document.documentElement);
  const watch = new MutationObserver(() => {
    if (!document.documentElement) return;
    set(document.documentElement);
    watch.disconnect();
  });
  watch.observe(document, { childList: true });
}

/** Strips the per-copy port so the same error in both copies compares equal. */
function normalize(text: string, origin: string): string {
  return text.replaceAll(origin, '').replace(/127\.0\.0\.1:\d+/g, 'localhost').slice(0, 500);
}
