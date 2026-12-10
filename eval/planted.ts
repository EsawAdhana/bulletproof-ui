// Runs a planted-bug set through real checks, so the catch rate and the false alarm
// rate come from cases whose right answer is known up front, with no labeling of
// findings afterwards.
//
//   node eval/planted.ts run    [--set obvious|realistic] [--out <dir>] [--only id,id] [--jobs n]
//   node eval/planted.ts verify [--set realistic] [--out <dir>] [--only id,id] [--jobs n]
//   node eval/planted.ts score  [--set obvious|realistic] [--out <dir>]
//
// Sets: obvious (eval/planted-cases.ts, the default) runs on fixtures/next-app with a
// course page added; realistic (eval/planted-realistic.ts) runs on the course planner in
// fixtures/planner and pairs every bug with a clean twin that has the same request.
//
// run builds each case in its own temp copy of the app (base committed, case edits on
// top) and runs `check --base HEAD --request <request>` with the judge from your own
// `claude` login. One <id>.json per case goes in <dir> (default
// eval/results/planted[-realistic]-<today>), and finished cases are skipped, so it can be
// stopped and started again. Screenshots and review pages go to eval/data/planted/.
//
// verify needs no judge. For every case with a proof it typechecks the app, opens the
// page in a browser, and runs the proof, which must be true on a bug case and false on
// its clean twin. It writes <dir>/proofs.json and exits 1 if any case is wrong.
//
// score reads <dir>/verdicts.json, written by a person after reading each result:
// {"<id>": {"named": true | false, "by": ["judge" | "code" | "hard"], "note": "..."}}. For
// a bug case, named says whether a problem Bulletproof sent back is the planted bug, and
// by lists which checks named it; for a clean case that was sent back, named says whether
// a sent-back problem is really in the change (the case was not clean after all).
import { execFile, execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { startDevServer } from '../src/devserver.ts';
import { apply, BASE, CASES, type Case, type Edit } from './planted-cases.ts';
import { REAL_BASE, REAL_CASES } from './planted-realistic.ts';

const EVAL = dirname(fileURLToPath(import.meta.url));
const ROOT = join(EVAL, '..');
const FIXTURE = join(ROOT, 'fixtures', 'next-app');

const SETS = {
  obvious: {
    base: BASE,
    cases: CASES,
    prefix: 'planted',
    about:
      "Each case is a request plus the edits that carry it out on `fixtures/next-app` (with a course page added), from `eval/planted-cases.ts`. A bug case does what was asked and plants one problem a user would notice; a clean case does what was asked in the app's own components and colors.",
  },
  realistic: {
    base: REAL_BASE,
    cases: REAL_CASES,
    prefix: 'planted-realistic',
    about:
      "Each case is a request plus the edits that carry it out on the course planner in `fixtures/planner`, from `eval/planted-realistic.ts`. Each bug is modeled on one a coding agent shipped in my own sessions, and each has a clean twin with the same request, done correctly. A proof run in a real browser (`proofs.json`) showed every planted bug on its page and none on its twin before any check ran.",
  },
} as const;

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { set: { type: 'string', default: 'obvious' }, out: { type: 'string' }, only: { type: 'string' }, jobs: { type: 'string', default: '1' } },
});
if (!(values.set in SETS)) throw new Error(`--set must be ${Object.keys(SETS).join(' or ')}`);
const set = SETS[values.set as keyof typeof SETS];
const out = values.out ?? join(EVAL, 'results', `${set.prefix}-${new Date().toISOString().slice(0, 10)}`);
const only = values.only ? new Set(values.only.split(',')) : null;
const jobs = Math.max(1, Number(values.jobs));

type Finding = { severity: string; problem: string; fix?: string; shot?: string; file?: string; line?: number };
export type Result = {
  id: string;
  kind: Case['kind'];
  tier?: Case['tier'];
  request: string;
  bug?: string;
  status: string;
  ms: number;
  costUsd: number | null;
  hard: Finding[];
  code: Finding[];
  judge: Finding[];
  judgeError: string | null;
  notChecked: string[];
  evidence: string | null;
};
type Verdict = { named: boolean; by?: ('judge' | 'code' | 'hard')[]; note?: string };

function makeApp(dir: string, base: readonly Edit[], c: Case) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  for (const name of readdirSync(FIXTURE)) {
    if (name === '.next') continue;
    // Copy-on-write where the disk supports it, so node_modules takes no extra space.
    try {
      execFileSync('cp', ['-c', '-R', join(FIXTURE, name), dir], { stdio: 'ignore' });
    } catch {
      cpSync(join(FIXTURE, name), join(dir, name), { recursive: true });
    }
  }
  apply(dir, [...base]);
  const git = (...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=planted', '-c', 'user.email=planted@localhost', ...args], { stdio: 'ignore' });
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'Base');
  apply(dir, c.edits);
}

/** Runs fn on every item, at most n at a time. */
async function pool<T>(items: T[], n: number, fn: (item: T, i: number) => Promise<void>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        await fn(items[i], i);
      }
    }),
  );
}

function picked(): Case[] {
  if (!existsSync(join(FIXTURE, 'node_modules'))) throw new Error(`Run npm install in ${FIXTURE} first.`);
  return set.cases.filter((c) => !only || only.has(c.id));
}

async function run() {
  mkdirSync(out, { recursive: true });
  const todo = picked().filter((c) => !existsSync(join(out, `${c.id}.json`)));
  console.log(`${todo.length} case(s) to run, ${jobs} at a time, results in ${out}`);
  let done = 0;
  await pool(todo, jobs, async (c) => {
    const dir = join(tmpdir(), 'bp-planted', basename(out), c.id); // one per run, so two runs can go at once
    makeApp(dir, set.base, c);
    const started = Date.now();
    const p = await new Promise<{ stdout: string; stderr: string; status: number | null }>((resolve) => {
      const child = spawn(process.execPath, [join(ROOT, 'src', 'cli.ts'), 'check', '--repo', dir, '--base', 'HEAD', '--request', c.request, '--json'], { stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (b) => (stdout += b));
      child.stderr.on('data', (b) => (stderr += b));
      const timer = setTimeout(() => child.kill('SIGKILL'), 8 * 60_000);
      child.on('close', (status) => {
        clearTimeout(timer);
        resolve({ stdout, stderr, status });
      });
    });
    let r: any;
    try {
      r = JSON.parse(p.stdout);
    } catch {
      console.log(`${++done}/${todo.length} ${c.id}: no result (exit ${p.status}). \n${p.stderr.slice(-1500)}`);
      return;
    }
    // Keep the screenshots and review page out of git, next to the other eval data.
    let evidence: string | null = null;
    if (r.reviewPath) {
      evidence = join(EVAL, 'data', 'planted', basename(out), c.id);
      rmSync(evidence, { recursive: true, force: true });
      cpSync(dirname(r.reviewPath), evidence, { recursive: true });
    }
    const result: Result = {
      id: c.id,
      kind: c.kind,
      ...(c.tier ? { tier: c.tier } : {}),
      request: c.request,
      ...(c.bug ? { bug: c.bug } : {}),
      status: r.status,
      ms: r.ms ?? Date.now() - started,
      costUsd: r.judge?.costUsd ?? null,
      hard: r.hardFailures ?? [],
      code: r.codeFindings ?? [],
      judge: r.judge?.findings ?? [],
      judgeError: r.judge?.error ?? null,
      notChecked: r.notChecked ?? [],
      evidence,
    };
    writeFileSync(join(out, `${c.id}.json`), JSON.stringify(result, null, 2) + '\n');
    rmSync(dir, { recursive: true, force: true });
    const blocks = [...result.hard, ...result.code, ...result.judge].filter((f) => f.severity === 'block' || !f.severity).length;
    console.log(`${++done}/${todo.length} ${c.id}: ${result.status} in ${Math.round(result.ms / 1000)}s, ${blocks} problem(s), $${(result.costUsd ?? 0).toFixed(3)}`);
  });
}

// Helpers every proof can use, run in the page before the proof's own code.
const PROOF_HELPERS = String.raw`
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const box = (e) => e.getBoundingClientRect();
const paint = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
// Any CSS color (oklab and color-mix included) as [r, g, b, alpha], read back from a canvas.
const rgba = (c) => { paint.clearRect(0, 0, 1, 1); paint.fillStyle = '#000'; paint.fillStyle = c; paint.fillRect(0, 0, 1, 1); const d = paint.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
const over = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1);
// The color behind an element: every background from the page down to it, painted in order over white.
const bgOf = (e) => { const chain = []; for (let n = e; n; n = n.parentElement) chain.push(rgba(getComputedStyle(n).backgroundColor)); return chain.reverse().reduce((c, b) => over(b, c), [255, 255, 255, 1]); };
const lum = (c) => { const [r, g, b] = c.slice(0, 3).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
// WCAG contrast ratio of a foreground color (string or rgba) painted over a background.
const contrast = (fg, bg) => { const f = over(typeof fg === 'string' ? rgba(fg) : fg, bg); const a = lum(f); const b = lum(bg); return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05); };
`;

async function verify() {
  const cases = picked().filter((c) => c.proof);
  if (!cases.length) throw new Error(`No case in the ${values.set} set has a proof.`);
  mkdirSync(out, { recursive: true });
  const { chromium } = await import('playwright');
  const browser = await chromium.launch();
  const tsc = promisify(execFile);
  const rows: { id: string; kind: Case['kind']; types: string | null; shows: boolean | null; error?: string; right: boolean }[] = [];
  console.log(`${cases.length} case(s) to verify, ${jobs} at a time`);
  await pool(cases, jobs, async (c) => {
    const dir = join(tmpdir(), 'bp-planted-verify', basename(out), c.id);
    makeApp(dir, set.base, c);
    let types: string | null = null;
    try {
      await tsc(join(dir, 'node_modules', '.bin', 'tsc'), ['--noEmit', '-p', '.'], { cwd: dir });
    } catch (e: any) {
      types = String(e.stdout || e.message).trim().split('\n').slice(0, 5).join('\n');
    }
    const server = await startDevServer(dir, ['node_modules/.bin/next', 'dev', '-p', '{port}', '-H', '127.0.0.1'], 120_000);
    let shows: boolean | null = null;
    let error: string | undefined;
    try {
      if (server.failed) throw new Error(server.failed);
      const p = c.proof!;
      const phone = p.viewport === 'phone';
      const ctx = await browser.newContext({
        viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 800 },
        deviceScaleFactor: 1,
        isMobile: phone,
        hasTouch: phone,
        colorScheme: p.scheme ?? 'light',
      });
      const page = await ctx.newPage();
      await page.goto(server.url + p.path, { waitUntil: 'networkidle', timeout: 120_000 });
      shows = Boolean(await page.evaluate(`(() => {${PROOF_HELPERS}\n${p.js}\n})()`));
      await ctx.close();
    } catch (e: any) {
      error = String(e.message ?? e).split('\n').slice(0, 4).join(' ');
    } finally {
      await server.stop();
      rmSync(dir, { recursive: true, force: true });
    }
    const right = types === null && shows === (c.kind === 'bug');
    rows.push({ id: c.id, kind: c.kind, types, shows, ...(error ? { error } : {}), right });
    console.log(`${right ? 'ok  ' : 'WRONG'} ${c.id}: bug ${shows === null ? 'not measured' : shows ? 'shows' : 'does not show'}${types ? `; type errors:\n${types}` : ''}${error ? `; ${error}` : ''}`);
  });
  await browser.close();
  const order = new Map(cases.map((c, i) => [c.id, i]));
  rows.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
  writeFileSync(join(out, 'proofs.json'), JSON.stringify(rows, null, 2) + '\n');
  const wrong = rows.filter((r) => !r.right);
  console.log(`${rows.length - wrong.length} of ${rows.length} cases behave as planted${wrong.length ? `; wrong: ${wrong.map((r) => r.id).join(', ')}` : ''}.`);
  if (wrong.length) process.exitCode = 1;
}

/** Every problem the check sent back, as one line each, hard failures and code checks included. */
export function sentBack(r: Result): string[] {
  return [
    ...r.hard.map((f) => `Hard failure: ${f.problem}`),
    ...r.code.filter((f) => f.severity === 'block').map((f) => `Code check: ${f.problem}`),
    ...r.judge.filter((f) => f.severity === 'block').map((f) => `Judge${f.shot ? ` (${f.shot})` : ''}: ${f.problem}`),
  ];
}

function score() {
  const verdicts: Record<string, Verdict> = existsSync(join(out, 'verdicts.json')) ? JSON.parse(readFileSync(join(out, 'verdicts.json'), 'utf8')) : {};
  const results = set.cases.map((c) => (existsSync(join(out, `${c.id}.json`)) ? (JSON.parse(readFileSync(join(out, `${c.id}.json`), 'utf8')) as Result) : null)).filter((r): r is Result => r !== null);
  const bugs = results.filter((r) => r.kind === 'bug');
  const clean = results.filter((r) => r.kind === 'clean');
  const missingVerdict = results.filter((r) => r.status === 'block' && !verdicts[r.id]);
  for (const r of missingVerdict) console.log(`No verdict yet for ${r.id} (${r.kind}):\n  ${sentBack(r).join('\n  ')}`);

  const isCaught = (r: Result) => r.status === 'block' && Boolean(verdicts[r.id]?.named);
  const caught = bugs.filter(isCaught);
  const flagged = clean.filter((r) => r.status === 'block' && !verdicts[r.id]?.named);
  const ms = results.map((r) => r.ms).sort((a, b) => a - b);
  const median = ms.length ? ms[Math.floor((ms.length - 1) / 2)] : 0;
  const cost = results.reduce((n, r) => n + (r.costUsd ?? 0), 0);
  const pct = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}%` : 'n/a');
  const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');
  const shown = (r: Result) => sentBack(r).map(cell).join('<br>') || 'nothing';

  const summary = [
    `- Caught ${caught.length} of ${bugs.length} planted bugs (${pct(caught.length, bugs.length)}; goal 80%).`,
    `- Sent back ${flagged.length} of ${clean.length} clean changes (${pct(flagged.length, clean.length)}; goal at most 10%).`,
  ];
  if (bugs.some((r) => r.tier)) {
    const tier = (t: string) => {
      const all = bugs.filter((r) => r.tier === t);
      return `${all.filter(isCaught).length} of ${all.length} ${t}`;
    };
    summary.push(`- By how easy the bug is to see: caught ${tier('clear')} and ${tier('subtle')}.`);
  }
  if (caught.some((r) => verdicts[r.id]?.by)) {
    const judgeOnly = caught.filter((r) => verdicts[r.id]?.by?.length === 1 && verdicts[r.id]?.by?.[0] === 'judge').length;
    summary.push(`- The judge was the only check to name ${judgeOnly} of the ${caught.length} caught bugs.`);
  }
  summary.push(`- Median check time ${Math.round(median / 1000)}s; judge cost $${cost.toFixed(2)} for ${results.length} checks.`);

  const lines = [
    `# Planted-bug eval (${values.set}), ${basename(out).replace(`${set.prefix}-`, '')}`,
    '',
    `${set.about} Each case got one real check with the judge on Sonnet. A bug counts as caught only when the check sent the change back and one of the problems it gave is the planted bug, as read by a person (\`verdicts.json\`).`,
    '',
    ...summary,
    '',
    '## Planted bugs',
    '',
    `| Case |${bugs.some((r) => r.tier) ? ' Tier |' : ''} Request | Planted bug | Result | What the check sent back |`,
    `|---|${bugs.some((r) => r.tier) ? '---|' : ''}---|---|---|---|`,
    ...bugs.map((r) => {
      const v = verdicts[r.id];
      const result = r.status !== 'block' ? `missed (${r.status})` : v?.named ? `caught${v.by ? ` by ${v.by.join(' and ')}` : ''}` : v ? 'sent back, but not for the planted bug' : 'not scored';
      return `| ${r.id} |${r.tier ? ` ${r.tier} |` : ''} ${cell(r.request)} | ${cell(r.bug ?? '')} | ${result}${v?.note ? `: ${cell(v.note)}` : ''} | ${shown(r)} |`;
    }),
    '',
    '## Clean changes',
    '',
    '| Case | Request | Result | What the check sent back |',
    '|---|---|---|---|',
    ...clean.map((r) => `| ${r.id} | ${cell(r.request)} | ${r.status !== 'block' ? r.status : verdicts[r.id]?.named ? 'sent back for a real problem in the change' : 'false alarm'}${verdicts[r.id]?.note ? `: ${cell(verdicts[r.id].note!)}` : ''} | ${shown(r)} |`),
    '',
  ];
  writeFileSync(join(out, 'RESULTS.md'), lines.join('\n'));
  console.log(summary.join('\n'));
}

if (positionals[0] === 'run') await run();
else if (positionals[0] === 'verify') await verify();
else if (positionals[0] === 'score') score();
else {
  console.error('usage: node eval/planted.ts run|verify|score [--set obvious|realistic] [--out <dir>] [--only id,id] [--jobs n]');
  process.exit(2);
}
