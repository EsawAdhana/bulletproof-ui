// One full check: what changed, plain code checks, which pages render it,
// before/after screenshots, pixel diff, the judge, and the decision.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, extname, join, matchesGlob } from 'node:path';
import { chromium, type Browser } from 'playwright';
import { addedLines, fastChecks, isUiFile, removedText, type CodeFinding } from './checks.ts';
import { BAND, captureAgain, captureAll, type Shot } from './capture.ts';
import type { Config } from './config.ts';
import { buildCopy, startDevServer, type DevServer } from './devserver.ts';
import { loadLogin, type SavedLogin } from './auth.ts';
import { diffPair, newPageParts, type Part } from './pixeldiff.ts';
import { readTaste, runJudge, type JudgeFinding, type JudgePart } from './judge.ts';
import type { Repo } from './repo.ts';
import { pruneRuns } from './prune.ts';
import { writeReview } from './review.ts';
import { affectedRoutes, findSamples, type Route } from './routes.ts';
import { changedSince, materialize, sessionDiff } from './snapshot.ts';

export interface HardFailure {
  shot: string | null;
  problem: string;
  fix: string;
}

export interface ShotPair {
  id: string;
  route: string;
  /** The clicked-into state from the config, when this pair is of one. */
  state?: string;
  viewport: string;
  scheme: string;
  /** Screenshot bands, top to bottom. Empty when the page did not load. */
  before: string[];
  after: string[];
  /** Changed areas, each a before/after crop; empty when nothing changed. */
  parts: (Part & { id: string })[];
  changedPercent: number;
  /** How far content below the changes moved, in pixels. */
  shift: number;
  /** Why the page did not load before the change, when it is new (or was broken before); the judge sees all of it. */
  noBefore?: string;
}

export interface RunResult {
  id: string;
  runDir: string;
  startedAt: string;
  ms: number;
  /** partial: nothing wrong was found, but something is listed as not checked. */
  status: 'skipped' | 'pass' | 'partial' | 'block';
  request: string;
  changed: string[];
  uiFiles: string[];
  routes: Route[];
  notChecked: string[];
  codeFindings: CodeFinding[];
  hardFailures: HardFailure[];
  judge: { findings: JudgeFinding[]; reviewed: string[]; summary: string; error: string | null; costUsd: number | null; ms: number; calls: number } | null;
  shots: ShotPair[];
  reviewPath: string | null;
  timings: Record<string, number>;
}

export interface CheckInput {
  repo: Repo;
  cfg: Config;
  snapshot: string;
  /** Repo-relative paths the session edited. Only these go into the "after" copy. */
  files: string[];
  request: string;
  /** Keep the before/after copies for debugging. */
  keepCopies?: boolean;
  /** Round 2 and later: last round's problems and the agent's reply, for the judge. */
  previous?: { findings: string[]; agentReply: string } | null;
}

export async function runCheck(input: CheckInput): Promise<RunResult> {
  const { repo, cfg, snapshot } = input;
  const started = Date.now();
  const deadline = started + cfg.timeoutMs;
  const timings: Record<string, number> = {};
  const lap = (name: string, since: number) => (timings[name] = Date.now() - since);

  const id = new Date(started).toISOString().replace(/[:.]/g, '-') + '-' + Math.random().toString(36).slice(2, 6);
  const runDir = join(repo.stateDir, 'runs', id);
  pruneRuns(join(repo.stateDir, 'runs'), cfg.keepRuns - 1);
  mkdirSync(runDir, { recursive: true });

  const changed = changedSince(repo, snapshot, input.files);
  const uiFiles = changed.filter((f) => isUiFile(f, cfg) || cfg.watch.some((g) => matchesGlob(f, g)) || /^(tailwind|postcss)\.config\./.test(basename(f)));
  const result: RunResult = {
    id, runDir, startedAt: new Date(started).toISOString(), ms: 0, status: 'skipped', request: input.request,
    changed, uiFiles, routes: [], notChecked: [], codeFindings: [], hardFailures: [], judge: null, shots: [], reviewPath: null, timings,
  };
  if (!uiFiles.length) return finish(result, started);

  let t = Date.now();
  const diff = sessionDiff(repo, snapshot, changed);
  writeFileSync(join(runDir, 'session.diff'), diff);
  result.codeFindings = fastChecks(addedLines(diff), repo.root, cfg, removedText(diff));
  lap('codeChecks', t);

  const copies = join(tmpdir(), 'bulletproof', id);
  const beforeDir = join(copies, 'before');
  const afterDir = join(copies, 'after');
  const servers: DevServer[] = [];
  let browser: Browser | null = null;
  try {
    t = Date.now();
    await Promise.all([materialize(repo, snapshot, beforeDir, cfg.copyIgnored), materialize(repo, snapshot, afterDir, cfg.copyIgnored, changed)]);
    lap('copies', t);

    if (cfg.buildCommand.length) {
      t = Date.now();
      const [b, a] = await Promise.all([buildCopy(beforeDir, cfg), buildCopy(afterDir, cfg)]);
      lap('build', t);
      if (a && !b) {
        result.hardFailures.push({ shot: null, problem: `The build fails after this change. ${a}`, fix: 'Fix the error so the build succeeds.' });
        return await done();
      }
      if (b) {
        result.notChecked.push(`Every page: the build failed even before this change, so nothing could be compared. ${b}`);
        return await done();
      }
    }

    t = Date.now();
    const found = affectedRoutes(afterDir, uiFiles, cfg);
    result.routes = found.routes;
    result.notChecked.push(...found.notChecked);
    lap('routes', t);
    if (!found.routes.length) return await done();

    t = Date.now();
    const [before, after] = await Promise.all([
      startDevServer(beforeDir, cfg.devCommand, cfg.devReadyTimeoutMs),
      startDevServer(afterDir, cfg.devCommand, cfg.devReadyTimeoutMs),
    ]);
    servers.push(before, after);
    lap('devServers', t);
    if (after.failed && !before.failed) {
      result.hardFailures.push({ shot: null, problem: `The app no longer starts after this change. ${after.failed}`, fix: 'Fix the error so the dev server starts.' });
      return await done();
    }
    if (before.failed) {
      result.notChecked.push(`Every page: the app did not start even before this change, so nothing could be compared. ${before.failed}`);
      return await done();
    }

    t = Date.now();
    browser = await chromium.launch({ headless: true });
    const login = loadLogin(repo);
    if (found.routes.some((r) => !r.url)) {
      const s = await findSamples(browser, [before.url, after.url], found.routes, deadline, login, found.all);
      found.routes = s.routes;
      result.routes = s.routes;
      result.notChecked.push(...s.notChecked);
      lap('samples', t);
      if (!found.routes.length) return await done();
      t = Date.now();
    }
    const [bShots, aShots] = await Promise.all([
      captureAll(browser, before.url, found.routes, cfg, join(runDir, 'before'), deadline, login),
      captureAll(browser, after.url, found.routes, cfg, join(runDir, 'after'), deadline, login),
    ]);
    lap('screenshots', t);
    t = Date.now();
    await confirmFailures(browser, before.url, after.url, bShots, aShots, cfg, runDir, deadline, login);
    lap('recheck', t);
    await Promise.all(servers.map((s) => s.stop()));

    t = Date.now();
    const pairs = await comparePairs(bShots, aShots, runDir, result);
    result.shots = pairs;
    lap('pixelDiff', t);

    const { distinct, withTwins } = judgeParts(pairs);
    const toJudge = distinct.slice(0, cfg.judge.maxParts);
    for (const id of withTwins(distinct.slice(cfg.judge.maxParts).map((p) => p.id))) {
      result.notChecked.push(`${id}: changed, but over the limit of ${cfg.judge.maxParts} changed parts per check (judge.maxParts).`);
    }

    if (cfg.judge.enabled && (toJudge.length || result.codeFindings.some((f) => f.severity === 'warn'))) {
      t = Date.now();
      const j = await runJudge(
        {
          request: input.request,
          diff,
          codeFindings: result.codeFindings.filter((f) => f.severity === 'block'),
          parts: toJudge,
          components: listComponents(repo.root, cfg),
          themeFiles: cfg.themeFiles,
          taste: readTaste(repo.stateDir, repo.root),
          previous: input.previous ?? null,
        },
        cfg,
        runDir,
      );
      lap('judge', t);
      const calls = Math.max(1, Math.ceil(toJudge.length / cfg.judge.batchSize));
      result.judge = { findings: j.output?.findings ?? [], reviewed: withTwins(j.output?.reviewed ?? []), summary: j.output?.summary ?? '', error: j.error, costUsd: j.costUsd, ms: j.ms, calls };
      for (const f of j.failed) for (const id of withTwins(f.ids)) result.notChecked.push(`${id}: changed, but the judge failed (${f.error}).`);
    } else if (toJudge.length) {
      for (const id of withTwins(toJudge.map((p) => p.id))) result.notChecked.push(`${id}: changed, and the judge is turned off.`);
    }
    return await done();
  } finally {
    await Promise.all(servers.map((s) => s.stop()));
    await browser?.close().catch(() => {});
    if (!input.keepCopies) rmSync(copies, { recursive: true, force: true });
  }

  async function done(): Promise<RunResult> {
    const blocking =
      result.hardFailures.length > 0 ||
      result.codeFindings.some((f) => f.severity === 'block') ||
      (result.judge?.findings.some((f) => f.severity === 'block') ?? false);
    result.status = blocking ? 'block' : result.notChecked.length ? 'partial' : 'pass';
    return finish(result, started);
  }
}

function finish(result: RunResult, started: number): RunResult {
  result.ms = Date.now() - started;
  if (result.status !== 'skipped') result.reviewPath = writeReview(result);
  writeFileSync(join(result.runDir, 'run.json'), JSON.stringify(result, null, 2));
  return result;
}


/**
 * One judge part per changed crop, with plain-words notes. The same crop on several
 * pages or in both color schemes (a header edit, an app with no dark mode) is judged
 * once, and its twins count as seen when it is.
 */
export function judgeParts(pairs: ShotPair[]): { distinct: JudgePart[]; withTwins: (ids: string[]) => string[] } {
  const allParts: JudgePart[] = pairs.flatMap((p) =>
    p.parts.map((part) => ({
      id: part.id,
      route: p.state ? `${p.route}, "${p.state}" state` : p.route,
      viewport: p.viewport,
      scheme: p.scheme,
      before: part.before,
      after: part.after,
      note: [
        p.noBefore
          ? `This ${p.state ? 'state could not be reached' : 'page did not load'} before this change (${p.noBefore}), so it is all new: BEFORE is blank. Judge AFTER on its own.`
          : part.kind === 'added' ? 'New content (the dashed line on BEFORE marks where it went in).' : part.kind === 'removed' ? 'Content removed (the dashed line on AFTER marks where it was).' : '',
        p.shift ? `Content below the changes on this page moved ${p.shift > 0 ? 'down' : 'up'} ${Math.abs(p.shift)}px and is otherwise identical.` : '',
      ]
        .filter(Boolean)
        .join(' '),
    })),
  );
  const twins = new Map<string, string[]>();
  const byContent = new Map<string, string>();
  const distinct: JudgePart[] = [];
  for (const p of allParts) {
    const key = createHash('sha1').update(readFileSync(p.before)).update('\0').update(readFileSync(p.after)).digest('hex');
    const first = byContent.get(key);
    if (first) twins.get(first)!.push(p.id);
    else {
      byContent.set(key, p.id);
      twins.set(p.id, []);
      distinct.push(p);
    }
  }
  for (const p of distinct) {
    const same = twins.get(p.id)!;
    if (same.length) p.note = [p.note, `It looks exactly the same on ${same.join(', ')}.`].filter(Boolean).join(' ');
  }
  return { distinct, withTwins: (ids) => ids.flatMap((id) => [id, ...(twins.get(id) ?? [])]) };
}

async function comparePairs(bShots: Shot[], aShots: Shot[], runDir: string, result: RunResult): Promise<ShotPair[]> {
  const byId = new Map(bShots.map((s) => [s.id, s]));
  const pairs: ShotPair[] = [];
  mkdirSync(join(runDir, 'diff'), { recursive: true });
  const toDiff: [ShotPair, Shot | null, Shot][] = [];
  for (const a of aShots) {
    const b = byId.get(a.id)!;
    const pair: ShotPair = { id: a.id, route: a.route, ...(a.state ? { state: a.state } : {}), viewport: a.viewport, scheme: a.scheme, before: b.bands, after: a.bands, parts: [], changedPercent: 0, shift: 0 };
    pairs.push(pair);
    const where = a.state ? `the "${a.state}" state of ${a.url} (${a.viewport}, ${a.scheme})` : `${a.url} (${a.viewport}, ${a.scheme})`;

    const signedOut = a.signedOut ?? b.signedOut;
    if (signedOut) {
      result.notChecked.push(`${a.id}: sent to the sign-in page (${signedOut}), so it was not checked. Run "bulletproof-ui login" to sign in, or again if the saved login expired.`);
      continue;
    }
    // Running out of time in either copy is the check's limit, not the change's fault.
    const late = [a.loadError, b.loadError].find((e) => /^Ran out of time/.test(e ?? ''));
    if (late) {
      result.notChecked.push(`${a.id}: ${late.replace(/\.$/, '')}, so it was not checked (the whole check is limited to timeoutMs).`);
      continue;
    }
    if (a.loadError && b.loadError) {
      result.notChecked.push(
        a.state
          ? `${a.id}: the "${a.state}" state could not be reached before or after the change (${a.loadError}). Fix its steps under "states" in the config.`
          : `${a.id}: the page did not load before or after the change (${a.loadError}).`,
      );
      continue;
    }
    if (a.loadError) {
      result.hardFailures.push(
        a.state
          ? { shot: a.id, problem: `The "${a.state}" state of ${a.url} (${a.viewport}, ${a.scheme}) can no longer be reached: ${a.loadError}`, fix: 'Bring back what that step uses. If the change removes it on purpose, tell the developer the "states" entry in the Bulletproof config needs updating.' }
          : { shot: a.id, problem: `${where} stopped loading: ${a.loadError}`, fix: 'Fix the error so the page loads again.' },
      );
      continue;
    }
    // Nothing to compare with (a page new in this change, or broken before it):
    // everything on the after page is new, and the judge looks at all of it.
    if (b.loadError) pair.noBefore = b.loadError;
    const fresh = !!b.loadError;
    const newErrors = a.consoleErrors.filter((e) => fresh || !b.consoleErrors.includes(e));
    for (const e of unique(newErrors).slice(0, 3)) {
      result.hardFailures.push({ shot: a.id, problem: `New console error on ${where}: ${e}`, fix: 'Fix the error this change introduced.' });
    }
    const newFailed = a.failedRequests.filter((r) => fresh || !b.failedRequests.includes(r));
    for (const r of unique(newFailed).slice(0, 3)) {
      result.hardFailures.push({ shot: a.id, problem: `New failed request on ${where}: ${r}`, fix: 'Make the request succeed or stop making it.' });
    }
    if (a.overflowX > 1 && (fresh || b.overflowX <= 1)) {
      result.hardFailures.push({ shot: a.id, problem: `${where} now scrolls sideways by ${a.overflowX}px.`, fix: 'Make the new content fit the screen width (wrap, shrink, or scroll inside its own box).' });
    }
    const cut = a.cutAt ?? (fresh ? null : b.cutAt);
    if (cut != null) result.notChecked.push(`${a.id}: the page is taller than ${cut}px and everything below that was not shot (raise maxShotHeight to check it).`);
    if (fresh && a.bands.length) toDiff.push([pair, null, a]);
    else if (a.bands.length && b.bands.length) toDiff.push([pair, b, a]);
  }
  // A few pairs at a time: each one holds a band of both screenshots in memory.
  for (let i = 0; i < toDiff.length; i += 3) {
    await Promise.all(
      toDiff.slice(i, i + 3).map(async ([pair, b, a]) => {
        const d = b ? await diffPair(b, a, join(runDir, 'diff', a.id), BAND) : await newPageParts(a, join(runDir, 'diff', a.id), BAND);
        pair.parts = d.parts.map((p, k) => ({ ...p, id: d.parts.length > 1 ? `${a.id}#${k + 1}` : a.id }));
        pair.changedPercent = d.ratio * 100;
        pair.shift = d.shift;
        if (d.overflow) {
          result.notChecked.push(`${a.id}: ${d.overflow.count} more changed area(s) from ${d.overflow.fromRow}px down were not shown to the judge, because too much of this page changed.`);
        }
      }),
    );
  }
  return pairs;
}

/**
 * Live data makes single page loads flaky (Stanford Root's evaluations API
 * returned a 500 once during a change that never touched it). A failure only
 * counts if it happens again on a second load of the after page and on neither
 * load of the before page. Pages that could not be reloaded in time keep their
 * first result, so a real failure is never dropped for lack of time.
 */
async function confirmFailures(
  browser: Browser,
  beforeUrl: string,
  afterUrl: string,
  bShots: Shot[],
  aShots: Shot[],
  cfg: Config,
  runDir: string,
  deadline: number,
  login: SavedLogin | null,
): Promise<void> {
  const byId = new Map(bShots.map((s) => [s.id, s]));
  const suspects = aShots.filter((a) => {
    const b = byId.get(a.id)!;
    return (a.loadError && !b.loadError) || a.consoleErrors.some((e) => !b.consoleErrors.includes(e)) || a.failedRequests.some((r) => !b.failedRequests.includes(r));
  });
  const recheck = async (a: Shot) => {
    const b = byId.get(a.id)!;
    const [a2, b2] = await Promise.all([
      captureAgain(browser, afterUrl, a, cfg, join(runDir, 'recheck', 'after'), deadline, login),
      captureAgain(browser, beforeUrl, b, cfg, join(runDir, 'recheck', 'before'), deadline, login),
    ]);
    if (/Ran out of time/.test(a2.loadError ?? '') || /Ran out of time/.test(b2.loadError ?? '')) return;
    if (a.loadError && !a2.loadError) Object.assign(a, { ...a2, consoleErrors: a.consoleErrors, failedRequests: a.failedRequests, loadError: null });
    a.consoleErrors = a.consoleErrors.filter((e) => a2.consoleErrors.includes(e));
    a.failedRequests = a.failedRequests.filter((r) => a2.failedRequests.includes(r));
    b.consoleErrors = unique([...b.consoleErrors, ...b2.consoleErrors]);
    b.failedRequests = unique([...b.failedRequests, ...b2.failedRequests]);
  };
  // A few at a time: each recheck loads two pages.
  for (let i = 0; i < suspects.length; i += 4) await Promise.all(suspects.slice(i, i + 4).map(recheck));
}

function unique<T>(xs: T[]): T[] {
  return [...new Set(xs)];
}

function listComponents(root: string, cfg: Config): string[] {
  if (!cfg.componentsDir) return [];
  const dir = join(root, cfg.componentsDir);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => /\.(tsx|jsx)$/.test(f))
    .map((f) => `${cfg.componentsDir}/${basename(f, extname(f))}`);
}
