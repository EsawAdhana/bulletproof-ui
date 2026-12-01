// Per-repo settings. Read from bulletproof.config.json at the repo root if the
// team commits one, else from the repo's private state dir (written by init).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { Repo } from './repo.ts';

const Viewport = z.object({ name: z.string(), width: z.number(), height: z.number() });

/** One action on the page, with a Playwright selector (CSS, text=..., role=...). */
const Step = z.union([
  z.strictObject({ click: z.string() }),
  z.strictObject({ hover: z.string() }),
  z.strictObject({ fill: z.string(), value: z.string() }),
  z.strictObject({ press: z.string() }),
  z.strictObject({ waitFor: z.string() }),
  z.strictObject({ wait: z.number().min(0).max(10_000) }),
]);
export type Step = z.infer<typeof Step>;

const State = z.strictObject({
  /** Shown in messages and in the screenshot id, e.g. "menu open". */
  name: z.string().min(1),
  /** Run in order after the page loads. */
  steps: z.array(Step).default([]),
  /** URL globs whose requests fail, for an error state, e.g. ["**\/api/courses*"]. */
  block: z.array(z.string()).default([]),
  /** Viewport names to shoot it at, e.g. ["phone"] for a menu only phones have. Empty is every viewport. */
  viewports: z.array(z.string()).default([]),
});
export type State = z.infer<typeof State>;

export const Config = z.object({
  /** {port} is replaced with a free port. Run from the copy's root. */
  devCommand: z.array(z.string()).default(['node_modules/.bin/next', 'dev', '-p', '{port}', '-H', '127.0.0.1']),
  appDirs: z.array(z.string()).default(['src/app', 'app']),
  /** Where the app's own primitives live (Button, Input...). Auto-detected when empty. */
  componentsDir: z.string().default(''),
  /** Files allowed to define raw colors and sizes. */
  themeFiles: z.array(z.string()).default(['**/globals.css', 'tailwind.config.*', '**/theme.*']),
  uiExtensions: z.array(z.string()).default(['.tsx', '.jsx', '.css', '.scss']),
  uiExclude: z.array(z.string()).default(['**/*.test.*', '**/*.spec.*', 'e2e/**', 'tests/**', 'test/**', '**/__tests__/**']),
  /**
   * Sample URL for each dynamic route, e.g. {"/[code]": "/CS106A"}. A dynamic route without
   * one is checked at the first link to it on a page the check visits; with no link anywhere
   * it is listed as not checked.
   */
  routes: z.record(z.string(), z.string()).default({}),
  /**
   * For a static site: URL paths to check whenever any UI file changes, e.g. ["/index.html"].
   * Used instead of following imports to Next.js pages. Also makes .html and .js UI files
   * unless uiExtensions is set.
   */
  pages: z.array(z.string()).default([]),
  /**
   * Files that change what the pages look like without being UI code themselves, e.g. a
   * static site's page sources and build script (["build/**"]). A change to one triggers
   * the screenshots; the plain code checks still only read UI files.
   */
  watch: z.array(z.string()).default([]),
  /** Run in each copy before its server starts, e.g. ["node", "build/build.mjs"] for a site built from sources. */
  buildCommand: z.array(z.string()).default([]),
  /**
   * How the app turns on dark mode when it ignores the browser's setting: a CSS selector
   * for the root element, e.g. '[data-theme="dark"]' or '.dark'. Empty uses only the
   * browser's prefers-color-scheme.
   */
  darkSelector: z.string().default(''),
  /**
   * Ignored files copied into the before/after copies (copy-on-write where the OS allows):
   * a name or glob matches top-level entries, a path with a slash is one folder, e.g. "build/node_modules".
   */
  copyIgnored: z.array(z.string()).default(['node_modules', '.env*']),
  maxRoutes: z.number().default(6),
  viewports: z.array(Viewport).default([
    { name: 'phone', width: 390, height: 844 },
    { name: 'desktop', width: 1280, height: 800 },
  ]),
  schemes: z.array(z.enum(['light', 'dark'])).default(['light', 'dark']),
  /**
   * Signed-in pages. `bulletproof-ui login` saves a session that every check loads. loginPath
   * is where the app sends a signed-out visitor (found by login when empty); a page that
   * lands there is listed as not checked.
   */
  auth: z.object({ loginPath: z.string().default('') }).prefault({}),
  /**
   * Clicked-into states per page, keyed by route as written in the app directory (or a
   * static site's page), e.g. {"/": [{"name": "menu open", "steps": [{"click": "#menu"}]}]}.
   * Each state is shot as its own page whenever that page is checked. A state that cannot
   * be reached after the change blocks; one that cannot be reached at all is not checked.
   */
  states: z.record(z.string(), z.array(State)).default({}),
  /** CSS selectors for live data that changes between loads; painted over in both shots. */
  mask: z.array(z.string()).default([]),
  fixedTime: z.string().default('2026-11-05T17:00:00-08:00'),
  /** Pages are shot top to bottom in bands up to this height; anything lower is listed as not checked. */
  maxShotHeight: z.number().default(30_000),
  maxRounds: z.number().default(3),
  /**
   * After a pass, send the agent one short message saying what was checked, so its final
   * reply says "checked" instead of "unverified". Costs the agent one extra short turn.
   */
  tellAgentOnPass: z.boolean().default(true),
  /** Runs whose screenshots are kept. Older runs keep run.json and review.html; their images are deleted. */
  keepRuns: z.number().default(20),
  /** Whole check, start to decision. Anything not reached in time is listed as not checked. */
  timeoutMs: z.number().default(5 * 60_000),
  devReadyTimeoutMs: z.number().default(120_000),
  judge: z
    .object({
      enabled: z.boolean().default(true),
      /** Command plus leading args; Bulletproof appends its own flags. Tests swap in a fake. */
      command: z.array(z.string()).default(['claude']),
      model: z.string().default('sonnet'),
      timeoutMs: z.number().default(180_000),
      /** Changed parts per judge call. Calls run in parallel, so every part is judged. */
      batchSize: z.number().default(8),
      parallel: z.number().default(4),
      /** Changed parts judged per check, across all calls. Parts over it are listed as not checked. */
      maxParts: z.number().default(64),
    })
    .prefault({}),
});
export type Config = z.infer<typeof Config>;

export function configPaths(repo: Repo): string[] {
  return [join(repo.root, 'bulletproof.config.json'), join(repo.stateDir, 'config.json')];
}

export function loadConfig(repo: Repo, overrides: Partial<Config> = {}): Config {
  const file = configPaths(repo).find((p) => existsSync(p));
  const raw = file ? JSON.parse(readFileSync(file, 'utf8')) : {};
  const given = { ...raw, ...overrides };
  const cfg = Config.parse(given);
  if (cfg.darkSelector && !/^(\.[\w-]+|\[[\w-]+(=["']?[^"'\]]*["']?)?\])$/.test(cfg.darkSelector)) {
    throw new Error(`darkSelector must be a class like ".dark" or an attribute like '[data-theme="dark"]', not ${JSON.stringify(cfg.darkSelector)}.`);
  }
  for (const [route, states] of Object.entries(cfg.states)) {
    const seen = new Set<string>();
    for (const st of states) {
      const where = `The "${st.name}" state of ${route}`;
      if (!st.steps.length && !st.block.length) throw new Error(`${where} has no steps and blocks nothing, so it is the same as the page. Add steps or remove it.`);
      if (seen.has(stateSlug(st.name))) throw new Error(`${route} has two states named "${st.name}". Give each state its own name.`);
      seen.add(stateSlug(st.name));
      const unknown = st.viewports.filter((v) => !cfg.viewports.some((x) => x.name === v));
      if (unknown.length) throw new Error(`${where} lists viewport ${unknown.map((v) => JSON.stringify(v)).join(', ')}, which is not in viewports (${cfg.viewports.map((v) => v.name).join(', ')}).`);
    }
  }
  // A static site's pages are plain HTML and scripts.
  if (cfg.pages.length && !given.uiExtensions) cfg.uiExtensions = [...cfg.uiExtensions, '.html', '.js'];
  if (!cfg.componentsDir) {
    cfg.componentsDir = ['src/components/ui', 'components/ui', 'src/ui'].find((d) => existsSync(join(repo.root, d))) ?? '';
  }
  return cfg;
}

/** "Menu open" -> menu-open, for screenshot ids and file names. */
export function stateSlug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'state';
}

/** A step in plain words, for messages: click "#menu". */
export function describeStep(s: Step): string {
  if ('click' in s) return `click ${JSON.stringify(s.click)}`;
  if ('hover' in s) return `hover ${JSON.stringify(s.hover)}`;
  if ('fill' in s) return `fill ${JSON.stringify(s.fill)} with ${JSON.stringify(s.value)}`;
  if ('press' in s) return `press ${s.press}`;
  if ('waitFor' in s) return `wait for ${JSON.stringify(s.waitFor)}`;
  return `wait ${s.wait}ms`;
}
