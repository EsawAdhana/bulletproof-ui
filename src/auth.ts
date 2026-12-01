// Signed-in pages. `bulletproof-ui login` signs in once in a real browser window and
// saves the browser's cookies and storage in the state dir; every check loads them.
// A page that lands on the sign-in page is listed as not checked, never passed.
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type BrowserContext, type Page } from 'playwright';
import type { Config } from './config.ts';
import { buildCopy, startDevServer, type DevServer } from './devserver.ts';
import type { Repo } from './repo.ts';
import { materialize, takeSnapshot } from './snapshot.ts';

export type StorageState = Awaited<ReturnType<BrowserContext['storageState']>>;

export interface SavedLogin {
  /** Where the app sent a signed-out visitor, e.g. /sign-in. Empty when it did not redirect. */
  loginPath: string;
  savedAt: string;
  state: StorageState;
}

export const loginFile = (repo: Repo) => join(repo.stateDir, 'login.json');

export function loadLogin(repo: Repo): SavedLogin | null {
  const file = loginFile(repo);
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as SavedLogin;
  } catch {
    return null;
  }
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/**
 * The saved state pointed at one copy's server. The login was saved against another
 * port (or localhost instead of 127.0.0.1), so loopback cookies and storage move to
 * this server's host and origin. Cookies for other hosts (an auth provider) stay.
 */
export function stateFor(login: SavedLogin | null, baseUrl: string): StorageState | undefined {
  if (!login) return undefined;
  const base = new URL(baseUrl);
  const cookies = login.state.cookies.map((c) => (LOOPBACK.has(c.domain.replace(/^\./, '')) ? { ...c, domain: base.hostname } : c));
  const origins = new Map<string, StorageState['origins'][number]>();
  for (const o of login.state.origins) {
    const origin = LOOPBACK.has(new URL(o.origin).hostname) ? base.origin : o.origin;
    const had = origins.get(origin);
    origins.set(origin, { ...o, origin, localStorage: [...(had?.localStorage ?? []), ...o.localStorage] });
  }
  return { cookies, origins: [...origins.values()] };
}

/** The app's sign-in path: the config's, else the one seen when the login was saved. */
export function signInPath(cfg: Config, login: SavedLogin | null): string {
  return cfg.auth.loginPath || login?.loginPath || '';
}

const SIGN_IN_WORDS = /(^|[/._-])(log-?in|sign-?in|signin|auth)([/._-]|$)/i;

/** True when `path` is the page at `base` or below it, by whole segments (/auth is not /authors). */
export function onPath(path: string, base: string): boolean {
  if (base === '/') return path === '/';
  const b = base.replace(/\/$/, '');
  return path === b || path.startsWith(b + '/');
}

/** True when a visit to `requested` ended up on the sign-in page instead. */
export function landedOnSignIn(requested: string, landed: string, loginPath: string): boolean {
  const want = new URL(requested, 'http://x').pathname;
  const got = new URL(landed, 'http://x').pathname;
  if (got === want) return false;
  if (loginPath) return onPath(got, loginPath) && !onPath(want, loginPath);
  return SIGN_IN_WORDS.test(got) && !SIGN_IN_WORDS.test(want);
}

export interface LoginOptions {
  /** The developer's own running app, e.g. http://localhost:3000/account. Else a copy is started. */
  url?: string;
  /** A page that needs sign-in, visited on a copy. Default: the config's first page or sample route, else /. */
  path?: string;
  headless?: boolean;
  /** Signs in programmatically (tests). Without it, waits for the developer to close the window. */
  signIn?: (page: Page) => Promise<void>;
  say?: (line: string) => void;
}

/** Opens the app in a browser window, lets the developer sign in, and saves the session. */
export async function login(repo: Repo, cfg: Config, opts: LoginOptions = {}): Promise<SavedLogin> {
  const say = opts.say ?? (() => {});
  let server: DevServer | null = null;
  const copy = join(tmpdir(), 'bulletproof', `login-${Date.now().toString(36)}`);
  try {
    let url = opts.url;
    if (!url) {
      await materialize(repo, takeSnapshot(repo, 'login'), copy, cfg.copyIgnored);
      if (cfg.buildCommand.length) {
        const failed = await buildCopy(copy, cfg);
        if (failed) throw new Error(failed);
      }
      say('Starting the app...');
      server = await startDevServer(copy, cfg.devCommand, cfg.devReadyTimeoutMs);
      if (server.failed) throw new Error(`The app did not start. ${server.failed}`);
      url = server.url + (opts.path ?? cfg.pages[0] ?? Object.values(cfg.routes)[0] ?? '/');
    }
    const browser = await chromium.launch({ headless: opts.headless ?? false });
    try {
      const ctx = await browser.newContext({ viewport: null });
      const page = await ctx.newPage();
      await page.goto(url, { waitUntil: 'load' });
      // Where a signed-out visitor is sent is the sign-in page.
      const first = new URL(page.url());
      const loginPath = cfg.auth.loginPath || (first.pathname !== new URL(url).pathname ? first.pathname : '');
      let last = page.url();
      page.on('framenavigated', (f) => {
        if (f === page.mainFrame()) last = f.url();
      });
      if (opts.signIn) {
        await opts.signIn(page);
        last = page.url();
      } else {
        say('Sign in in the browser window that opened, then close the window.');
        await page.waitForEvent('close', { timeout: 15 * 60_000 });
      }
      if (loginPath && onPath(new URL(last).pathname, loginPath)) {
        throw new Error('The window was closed on the sign-in page, so no login was saved. Run login again and sign in before closing it.');
      }
      const saved: SavedLogin = { loginPath, savedAt: new Date().toISOString(), state: await ctx.storageState() };
      writeFileSync(loginFile(repo), JSON.stringify(saved, null, 2));
      chmodSync(loginFile(repo), 0o600);
      return saved;
    } finally {
      await browser.close();
    }
  } finally {
    await server?.stop();
    rmSync(copy, { recursive: true, force: true });
  }
}
