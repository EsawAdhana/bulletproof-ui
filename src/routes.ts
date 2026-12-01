// Which pages render the changed files: follow imports backwards from each
// changed file until reaching a Next.js app-router page or layout. A static
// site lists its pages in the config instead.
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, extname, join, relative, sep } from 'node:path';
import { parseSync } from 'oxc-parser';
import { ResolverFactory } from 'oxc-resolver';
import type { Browser } from 'playwright';
import { stateFor, type SavedLogin } from './auth.ts';
import type { Config } from './config.ts';

const SOURCE_EXT = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.css', '.scss']);
const SKIP_DIRS = new Set(['node_modules', '.next', '.git', 'dist', 'build', 'out', 'coverage', '.turbo', '.vercel']);
const PAGE = /^page\.(tsx|jsx|ts|js)$/;
/** Files that wrap every page below their folder. */
const WRAPPER = /^(layout|template|loading|error|not-found)\.(tsx|jsx|ts|js)$/;
/** Changing these restyles the whole app. */
const GLOBAL = [/^tailwind\.config\./, /^postcss\.config\./];

export interface Route {
  /** Route as written in the file tree, e.g. /instructors/[slug] */
  pattern: string;
  /** URL path that is actually visited. Empty for a dynamic route until findSamples picks one. */
  url: string;
  /** For a dynamic route whose URL was taken from a link: the page that linked to it. */
  sampledFrom?: string;
  /** Import steps from the nearest changed file; 0 = the page itself changed. */
  distance: number;
}

export interface RouteResult {
  routes: Route[];
  notChecked: string[];
  /** Every page's route in the app, so a sampled URL is known to reach the right page. */
  all?: string[];
}

function walk(root: string, dir = root, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name) && !e.name.startsWith('.')) walk(root, join(dir, e.name), out);
    } else if (SOURCE_EXT.has(extname(e.name))) {
      out.push(join(dir, e.name));
    }
  }
  return out;
}

function importsOf(file: string): string[] {
  const src = readFileSync(file, 'utf8');
  if (/\.s?css$/.test(file)) {
    return [...src.matchAll(/@import\s+(?:url\()?['"]([^'"]+)['"]/g)].map((m) => m[1]);
  }
  try {
    const { module } = parseSync(file, src);
    const reqs = module.staticImports.map((i) => i.moduleRequest.value);
    for (const e of module.staticExports) for (const en of e.entries) if (en.moduleRequest) reqs.push(en.moduleRequest.value);
    for (const d of module.dynamicImports) {
      const lit = src.slice(d.moduleRequest.start, d.moduleRequest.end);
      const m = /^['"`]([^'"`$]+)['"`]$/.exec(lit);
      if (m) reqs.push(m[1]);
    }
    return reqs;
  } catch {
    return [];
  }
}

export function routePattern(appDir: string, pageFile: string): string {
  const segs = relative(appDir, dirname(pageFile))
    .split(sep)
    .filter((s) => s && !/^\(.*\)$/.test(s) && !s.startsWith('@'));
  return '/' + segs.join('/');
}

/**
 * A static site's scripts and styles are linked from HTML, not imported, so
 * there is no graph to follow: every listed page is checked. Pages whose own
 * file changed go first, so they are never the ones left over the limit.
 */
function listedPages(changedRel: string[], cfg: Config): RouteResult {
  const ownFile = (url: string) => url.split(/[?#]/)[0].replace(/^\//, '').replace(/(^|\/)$/, '$1index.html');
  const candidates = cfg.pages
    .map((url): Route => ({ pattern: url, url, distance: changedRel.includes(ownFile(url)) ? 0 : 1 }))
    .sort((a, b) => a.distance - b.distance);
  const routes = candidates.slice(0, cfg.maxRoutes);
  const notChecked = candidates.slice(cfg.maxRoutes).map((r) => `${r.pattern}: over the limit of ${cfg.maxRoutes} pages per check.`);
  return { routes, notChecked };
}

export function affectedRoutes(rootIn: string, changedRel: string[], cfg: Config): RouteResult {
  if (cfg.pages.length) return listedPages(changedRel, cfg);
  // The resolver returns real paths (macOS temp dirs live behind the /var -> /private/var link).
  const root = realpathSync(rootIn);
  const appDir = cfg.appDirs.map((d) => join(root, d)).find((d) => existsSync(d));
  if (!appDir) return { routes: [], notChecked: ['No Next.js app directory found, so no pages were checked.'] };

  const files = walk(root);
  const tsconfig = join(root, 'tsconfig.json');
  const resolver = new ResolverFactory({
    tsconfig: existsSync(tsconfig) ? { configFile: tsconfig, references: 'auto' } : undefined,
    extensions: ['.tsx', '.ts', '.jsx', '.js', '.mjs', '.json', '.css', '.scss'],
    conditionNames: ['import', 'default'],
  });

  const importers = new Map<string, Set<string>>();
  for (const f of files) {
    for (const req of importsOf(f)) {
      const r = resolver.sync(dirname(f), req);
      const target = r.path;
      if (!target || !target.startsWith(root + sep) || target.includes(`${sep}node_modules${sep}`)) continue;
      if (!importers.has(target)) importers.set(target, new Set());
      importers.get(target)!.add(f);
    }
  }

  const pages = files.filter((f) => f.startsWith(appDir + sep) && PAGE.test(basename(f)));
  const changed = changedRel.map((f) => join(root, f));
  const dist = new Map<string, number>();
  const queue: string[] = [];
  for (const c of changed) {
    dist.set(c, 0);
    queue.push(c);
  }
  while (queue.length) {
    const f = queue.shift()!;
    for (const imp of importers.get(f) ?? []) {
      if (!dist.has(imp)) {
        dist.set(imp, dist.get(f)! + 1);
        queue.push(imp);
      }
    }
  }

  const reached = new Map<string, number>(); // page -> distance
  const reach = (page: string, d: number) => reached.set(page, Math.min(d, reached.get(page) ?? Infinity));
  const global = changedRel.some((f) => GLOBAL.some((g) => g.test(basename(f))));
  for (const page of pages) {
    if (global) reach(page, 1);
    if (dist.has(page)) reach(page, dist.get(page)!);
  }
  // A layout (or a file it imports) reaches every page under the layout's folder.
  for (const [file, d] of dist) {
    if (file.startsWith(appDir + sep) && WRAPPER.test(basename(file))) {
      for (const page of pages) if (page.startsWith(dirname(file) + sep)) reach(page, d + 1);
    }
  }

  const all = pages.map((p) => routePattern(appDir, p));
  const notChecked: string[] = [];
  const candidates: Route[] = [];
  for (const [page, distance] of [...reached].sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]))) {
    const pattern = routePattern(appDir, page);
    if (pattern.includes('[')) {
      // No sample in the config: findSamples looks for a link to one once the app is running.
      candidates.push({ pattern, url: cfg.routes[pattern] ?? '', distance });
    } else {
      candidates.push({ pattern, url: pattern, distance });
    }
  }
  const routes = candidates.slice(0, cfg.maxRoutes);
  for (const r of candidates.slice(cfg.maxRoutes)) notChecked.push(`${r.pattern}: over the limit of ${cfg.maxRoutes} pages per check.`);

  if (!reached.size && changedRel.length) {
    notChecked.push(`No page renders ${changedRel.join(', ')}, so there was nothing to screenshot.`);
  }
  return { routes, notChecked, all };
}

/** A route pattern as a regex over URL paths: [x] is one segment, [...x] one or more, [[...x]] any number. */
export function patternRegex(pattern: string): RegExp {
  let re = '';
  for (const seg of pattern.split('/').filter(Boolean)) {
    if (/^\[\[\.\.\.[^\]]+\]\]$/.test(seg)) re += '(?:/[^?#]*)?';
    else if (/^\[\.\.\.[^\]]+\]$/.test(seg)) re += '/[^?#]+';
    else if (/^\[[^\]]+\]$/.test(seg)) re += '/[^/?#]+';
    else re += '/' + seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}/?$`);
}

/** How loosely a segment matches: a fixed name, then [x], then [...x], then [[...x]]. */
function looseness(seg: string): number {
  if (/^\[\[\.\.\./.test(seg)) return 3;
  if (/^\[\.\.\./.test(seg)) return 2;
  return seg.startsWith('[') ? 1 : 0;
}

/**
 * True when `pattern` is the page Next.js serves `url` with: it matches, and no other
 * route that matches is more specific (/courses/new wins over /courses/[code]).
 */
export function ownsUrl(pattern: string, url: string, all: string[]): boolean {
  if (!patternRegex(pattern).test(url)) return false;
  const rank = (p: string) => p.split('/').filter(Boolean).map(looseness);
  const mine = rank(pattern);
  for (const other of all) {
    if (other === pattern || !patternRegex(other).test(url)) continue;
    const theirs = rank(other);
    for (let i = 0; i < Math.max(mine.length, theirs.length); i++) {
      const a = mine[i] ?? -1;
      const b = theirs[i] ?? -1;
      if (a === b) continue;
      if (b < a && b >= 0) return false;
      break;
    }
  }
  return true;
}

/** The static part of a pattern before its first dynamic segment: /courses for /courses/[code]/reviews. */
/** Pages a sample search visits one link away from the usual ones, per dynamic route and copy. */
const HOPS = 4;

function staticParent(pattern: string): string {
  const segs = pattern.split('/').filter(Boolean);
  const k = segs.findIndex((s) => s.startsWith('['));
  return '/' + segs.slice(0, k < 0 ? segs.length : k).join('/');
}

/**
 * Picks a URL for each dynamic route that has no sample in the config: the first link
 * to it on the pages this check visits anyway, then on its parent path and the home
 * page, then on one page those link to for each kind of route (a detail page is often
 * linked only from another detail page, like a course page linking to its instructors).
 * The before copy is tried first, since a page must exist before to be compared.
 * A route with no link to it anywhere is listed as not checked.
 */
export async function findSamples(browser: Browser, bases: string[], routes: Route[], deadline: number, login: SavedLogin | null = null, all: string[] = []): Promise<RouteResult> {
  if (routes.every((r) => r.url)) return { routes, notChecked: [] };
  const contexts = new Map<string, Awaited<ReturnType<Browser['newContext']>>>();
  const contextFor = async (base: string) => {
    if (!contexts.has(base)) contexts.set(base, await browser.newContext({ storageState: stateFor(login, base) }));
    return contexts.get(base)!;
  };
  const seen = new Map<string, string[]>();
  let outOfTime = false;
  const linksOn = async (base: string, path: string): Promise<string[]> => {
    const key = base + path;
    if (seen.has(key)) return seen.get(key)!;
    let paths: string[] = [];
    if (deadline - Date.now() <= 15_000) outOfTime = true;
    else {
      const page = await (await contextFor(base)).newPage();
      try {
        await page.goto(key, { waitUntil: 'load', timeout: Math.min(60_000, deadline - Date.now() - 10_000) });
        await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
        const origin = new URL(base).origin;
        const hrefs = await page.evaluate(() => [...document.querySelectorAll('a[href]')].map((a) => (a as HTMLAnchorElement).href));
        paths = hrefs.filter((h) => h.startsWith(origin + '/')).map((h) => new URL(h).pathname);
      } catch {
        paths = [];
      } finally {
        await page.close();
      }
    }
    seen.set(key, paths);
    return paths;
  };
  const out: Route[] = [];
  const notChecked: string[] = [];
  try {
    for (const r of routes) {
      if (r.url) {
        out.push(r);
        continue;
      }
      const owns = (p: string) => ownsUrl(r.pattern, p, all);
      const where = [...new Set([...routes.filter((x) => x.url && !x.url.includes('[')).map((x) => x.url), staticParent(r.pattern), '/'])].slice(0, 6);
      let hit: Route | null = null;
      for (const base of bases) {
        for (const from of where) {
          const url = (await linksOn(base, from)).find(owns);
          if (url) {
            hit = { ...r, url, sampledFrom: from };
            break;
          }
        }
        if (hit) break;
      }
      // Only links one of the app's pages serves: not API routes, files, or a sign-out that would end the saved login.
      for (const base of hit ? [] : bases) {
        const kinds = new Set<string>();
        for (const from of where) {
          for (const next of await linksOn(base, from)) {
            if (hit || outOfTime || kinds.size >= HOPS) break;
            const kind = all.find((p) => ownsUrl(p, next, all));
            if (!kind || where.includes(next) || kinds.has(kind) || /(log|sign)-?out/i.test(next)) continue;
            kinds.add(kind);
            const url = (await linksOn(base, next)).find(owns);
            if (url) hit = { ...r, url, sampledFrom: next };
          }
        }
        if (hit) break;
      }
      if (hit) out.push(hit);
      else if (outOfTime) notChecked.push(`${r.pattern}: dynamic route with no sample URL, and the check ran out of time before finding a link to one (add one under "routes" in the config).`);
      else notChecked.push(`${r.pattern}: dynamic route with no sample URL, and no page this check visited links to one (add one under "routes" in the config).`);
    }
  } finally {
    await Promise.all([...contexts.values()].map((c) => c.close()));
  }
  return { routes: out, notChecked };
}
