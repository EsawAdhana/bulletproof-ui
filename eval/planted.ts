// Runs the planted-bug set (eval/planted-cases.ts) through real checks, so the catch
// rate and the false alarm rate come from cases whose right answer is known up front,
// with no labeling afterwards.
//
//   node eval/planted.ts run [--out <dir>] [--only id,id]   one real check per case
//   node eval/planted.ts score [--out <dir>]                 writes <dir>/RESULTS.md
//
// run builds each case in its own temp copy of fixtures/next-app (with BASE added and
// committed), applies the case's edits, and runs `check --base HEAD --request <request>`
// with the judge from your own `claude` login. One <id>.json per case goes in <dir>
// (default eval/results/planted-<today>), and finished cases are skipped, so it can be
// stopped and started again. Screenshots and review pages go to eval/data/planted/.
//
// score reads <dir>/verdicts.json, written by a person after reading each result:
// {"<id>": {"named": true | false, "note": "..."}}. For a bug case, named says whether a
// problem Bulletproof sent back is the planted bug; for a clean case that was sent back,
// it says whether a sent-back problem is really in the change (the case was not clean).
import { spawnSync, execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { apply, BASE, CASES, type Case } from './planted-cases.ts';

const EVAL = dirname(fileURLToPath(import.meta.url));
const ROOT = join(EVAL, '..');
const FIXTURE = join(ROOT, 'fixtures', 'next-app');

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { out: { type: 'string' }, only: { type: 'string' } },
});
const out = values.out ?? join(EVAL, 'results', `planted-${new Date().toISOString().slice(0, 10)}`);
const only = values.only ? new Set(values.only.split(',')) : null;

type Finding = { severity: string; problem: string; fix?: string; shot?: string; file?: string; line?: number };
export type Result = {
  id: string;
  kind: Case['kind'];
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

if (positionals[0] === 'run') run();
else if (positionals[0] === 'score') score();
else {
  console.error('usage: node eval/planted.ts run|score [--out <dir>] [--only id,id]');
  process.exit(2);
}

function makeApp(dir: string, c: Case) {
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
  apply(dir, BASE);
  const git = (...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=planted', '-c', 'user.email=planted@localhost', ...args], { stdio: 'ignore' });
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'Base');
  apply(dir, c.edits);
}

function run() {
  if (!existsSync(join(FIXTURE, 'node_modules'))) throw new Error(`Run npm install in ${FIXTURE} first.`);
  mkdirSync(out, { recursive: true });
  const todo = CASES.filter((c) => (!only || only.has(c.id)) && !existsSync(join(out, `${c.id}.json`)));
  console.log(`${todo.length} case(s) to run, results in ${out}`);
  for (const [i, c] of todo.entries()) {
    const dir = join(tmpdir(), 'bp-planted', c.id);
    makeApp(dir, c);
    const started = Date.now();
    const p = spawnSync(process.execPath, [join(ROOT, 'src', 'cli.ts'), 'check', '--repo', dir, '--base', 'HEAD', '--request', c.request, '--json'], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      timeout: 8 * 60_000,
    });
    let r: any;
    try {
      r = JSON.parse(p.stdout);
    } catch {
      console.log(`${i + 1}/${todo.length} ${c.id}: no result (exit ${p.status}). ${p.stderr.slice(-400)}`);
      continue;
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
    console.log(`${i + 1}/${todo.length} ${c.id}: ${result.status} in ${Math.round(result.ms / 1000)}s, ${blocks} problem(s), $${(result.costUsd ?? 0).toFixed(3)}`);
  }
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
  const verdicts: Record<string, { named: boolean; note?: string }> = existsSync(join(out, 'verdicts.json')) ? JSON.parse(readFileSync(join(out, 'verdicts.json'), 'utf8')) : {};
  const results = CASES.map((c) => (existsSync(join(out, `${c.id}.json`)) ? (JSON.parse(readFileSync(join(out, `${c.id}.json`), 'utf8')) as Result) : null)).filter((r): r is Result => r !== null);
  const bugs = results.filter((r) => r.kind === 'bug');
  const clean = results.filter((r) => r.kind === 'clean');
  const missingVerdict = results.filter((r) => r.status === 'block' && !verdicts[r.id]);
  for (const r of missingVerdict) console.log(`No verdict yet for ${r.id} (${r.kind}):\n  ${sentBack(r).join('\n  ')}`);

  const caught = bugs.filter((r) => r.status === 'block' && verdicts[r.id]?.named);
  const flagged = clean.filter((r) => r.status === 'block' && !verdicts[r.id]?.named);
  const ms = results.map((r) => r.ms).sort((a, b) => a - b);
  const median = ms.length ? ms[Math.floor((ms.length - 1) / 2)] : 0;
  const cost = results.reduce((n, r) => n + (r.costUsd ?? 0), 0);
  const pct = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}%` : 'n/a');
  const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');
  const shown = (r: Result) => sentBack(r).map(cell).join('<br>') || 'nothing';

  const lines = [
    `# Planted-bug eval, ${basename(out).replace('planted-', '')}`,
    '',
    'Each case is a request plus the edits that carry it out on `fixtures/next-app` (with a course page added), from `eval/planted-cases.ts`. A bug case does what was asked and plants one problem a user would notice; a clean case does what was asked in the app\'s own components and colors. Each case got one real check with the judge on Sonnet. A bug counts as caught only when the check sent the change back and one of the problems it gave is the planted bug, as read by a person (`verdicts.json`).',
    '',
    `- Caught ${caught.length} of ${bugs.length} planted bugs (${pct(caught.length, bugs.length)}; goal 80%).`,
    `- Sent back ${flagged.length} of ${clean.length} clean changes (${pct(flagged.length, clean.length)}; goal at most 10%).`,
    `- Median check time ${Math.round(median / 1000)}s; judge cost $${cost.toFixed(2)} for ${results.length} checks.`,
    '',
    '## Planted bugs',
    '',
    '| Case | Request | Planted bug | Result | What the check sent back |',
    '|---|---|---|---|---|',
    ...bugs.map((r) => `| ${r.id} | ${cell(r.request)} | ${cell(r.bug ?? '')} | ${r.status !== 'block' ? `missed (${r.status})` : verdicts[r.id]?.named ? 'caught' : verdicts[r.id] ? 'sent back, but not for the planted bug' : 'not scored'}${verdicts[r.id]?.note ? `: ${cell(verdicts[r.id].note!)}` : ''} | ${shown(r)} |`),
    '',
    '## Clean changes',
    '',
    '| Case | Request | Result | What the check sent back |',
    '|---|---|---|---|',
    ...clean.map((r) => `| ${r.id} | ${cell(r.request)} | ${r.status !== 'block' ? r.status : verdicts[r.id]?.named ? 'sent back for a real problem in the change' : 'false alarm'}${verdicts[r.id]?.note ? `: ${cell(verdicts[r.id].note!)}` : ''} | ${shown(r)} |`),
    '',
  ];
  writeFileSync(join(out, 'RESULTS.md'), lines.join('\n'));
  console.log(lines.slice(4, 8).join('\n'));
}
