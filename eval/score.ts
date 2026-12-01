// Scores the judge on past runs: what it blocked at the time ("old") against what
// today's pipeline says about the same screenshots ("new"), with each finding
// labeled real or false by someone who did not know which judge wrote it.
//
//   node eval/score.ts prep  [--dir eval/results/<name>]   writes labeling.json (blind) and key.json
//   node eval/score.ts score [--dir ...] [--labels file]   writes RESULTS.md from labels.json
//   node eval/score.ts compare --dir <focused replay> --base <labeled replay>
//     for each part the labeled replay blocked on, whether the focused replay still blocks it
//
// labels.json maps a finding id to {"label": "real" | "false" | "unsure", "why": "..."}.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createHash } from 'node:crypto';
import type { Replay } from './replay.ts';

const EVAL = join(fileURLToPath(import.meta.url), '..');
type Label = { label: 'real' | 'false' | 'unsure'; why: string };
type Source = 'old' | 'new';

/** A part id (home.phone.light#2) or a finding's shot to its screenshot id. */
const shotOf = (id: string) => id.replace(/#\d+$/, '');

function load(dir: string): Replay[] {
  return readdirSync(dir).filter((f) => f.endsWith('.json') && f.includes('--')).sort().map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')));
}

interface Item {
  id: string;
  project: string;
  run: string;
  shot: string;
  problem: string;
  fix: string;
  sources: Source[];
  /** Screenshots this finding covers: its own, plus identical ones the new judge saw once. */
  covers: string[];
}

function items(replays: Replay[]): Item[] {
  const out = new Map<string, Item>();
  for (const r of replays) {
    const add = (f: { shot: string; problem: string; fix: string }, source: Source) => {
      const shot = shotOf(f.shot);
      const id = createHash('sha1').update(`${r.project}/${r.run}/${shot}/${f.problem}`).digest('hex').slice(0, 10);
      const twins = source === 'new' ? (r.twins?.[f.shot] ?? []).map(shotOf) : [];
      const it = out.get(id) ?? { id, project: r.project, run: r.run, shot, problem: f.problem, fix: f.fix, sources: [], covers: [shot] };
      if (!it.sources.includes(source)) it.sources.push(source);
      for (const t of twins) if (!it.covers.includes(t)) it.covers.push(t);
      out.set(id, it);
    };
    for (const f of r.old) add(f, 'old');
    for (const f of r.new.filter((x) => x.severity === 'block')) add(f, 'new');
  }
  return [...out.values()];
}

function prep(dir: string): void {
  const replays = load(dir);
  const all = items(replays);
  const byShot = new Map<string, Item[]>();
  for (const it of all) {
    const k = `${it.project}/${it.run}/${it.shot}`;
    byShot.set(k, [...(byShot.get(k) ?? []), it]);
  }
  const entries = [...byShot.entries()].map(([key, list]) => {
    const [project, run, shot] = key.split('/');
    const r = replays.find((x) => x.project === project && x.run === run)!;
    const oldSide = join(EVAL, 'data', project, run, 'diff', `${shot}.side.png`);
    const newDiff = join(dir, project, run, 'diff');
    const crops = existsSync(newDiff) ? readdirSync(newDiff).filter((f) => f.startsWith(`${shot}.`) && f.endsWith('.side.png')).map((f) => join(newDiff, f)) : [];
    return {
      key,
      request: r.request.slice(-2000),
      diff: join(EVAL, 'data', project, run, 'session.diff'),
      wholePage: existsSync(oldSide) ? oldSide : null,
      changedParts: crops,
      // Sorted by id, so neither judge's findings come first.
      findings: list.sort((a, b) => a.id.localeCompare(b.id)).map((it) => ({ id: it.id, problem: it.problem, fix: it.fix })),
    };
  });
  writeFileSync(join(dir, 'labeling.json'), JSON.stringify(entries, null, 2));
  writeFileSync(join(dir, 'key.json'), JSON.stringify(all, null, 2));
  process.stdout.write(`${entries.length} screenshot(s), ${all.length} finding(s) to label: ${join(dir, 'labeling.json')}\n`);
}

function score(dir: string, labelsFile: string): void {
  const replays = load(dir);
  const all = items(replays);
  const labels: Record<string, Label> = JSON.parse(readFileSync(labelsFile, 'utf8'));
  const missing = all.filter((it) => !labels[it.id]);
  const pct = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}%` : 'n/a');

  const lines: string[] = [];
  const findingRow = (src: Source) => {
    const mine = all.filter((it) => it.sources.includes(src) && labels[it.id]);
    const real = mine.filter((it) => labels[it.id].label === 'real').length;
    const fals = mine.filter((it) => labels[it.id].label === 'false').length;
    const uns = mine.length - real - fals;
    return { n: mine.length, real, fals, uns, precision: pct(real, real + fals) };
  };
  // A screenshot has a real problem if any finding on it, from either judge, was labeled real.
  const realShots = new Set<string>();
  for (const it of all) if (labels[it.id]?.label === 'real') realShots.add(`${it.project}/${it.run}/${it.shot}`);
  const flagged = (src: Source) => {
    const s = new Set<string>();
    for (const it of all) if (it.sources.includes(src)) for (const c of it.covers) s.add(`${it.project}/${it.run}/${c}`);
    return s;
  };
  const caught = (src: Source) => [...realShots].filter((k) => flagged(src).has(k)).length;
  // Screenshots the new judge was shown (or saw as an identical twin). The rest were over
  // judge.maxParts, which a real check lists as not checked: partial, not a pass.
  const shown = new Set<string>();
  for (const r of replays) for (const [id, same] of Object.entries(r.twins ?? {})) for (const x of [id, ...same]) shown.add(`${r.project}/${r.run}/${shotOf(x)}`);
  const missedNew = [...realShots].filter((k) => !flagged('new').has(k));
  const unseen = missedNew.filter((k) => !shown.has(k)).length;
  const overLimit = replays.filter((r) => r.judged >= 64).length;

  const o = findingRow('old');
  const n = findingRow('new');
  lines.push(
    '# Judge accuracy on past blocked runs',
    '',
    `${replays.length} runs from two real projects where the judge blocked at the time. "Old" is what it said then; "new" is today's pixel diff and judge on the same screenshots. Each finding was labeled without knowing which judge wrote it.`,
    '',
    '| | Old judge | New judge |',
    '|---|---|---|',
    `| Block findings | ${o.n} | ${n.n} |`,
    `| Real / false / unsure | ${o.real} / ${o.fals} / ${o.uns} | ${n.real} / ${n.fals} / ${n.uns} |`,
    `| Precision (real of real + false) | ${o.precision} | ${n.precision} |`,
    `| Screenshots with a real problem it caught (of ${realShots.size}) | ${caught('old')} (${pct(caught('old'), realShots.size)}) | ${caught('new')} (${pct(caught('new'), realShots.size)}) |`,
    '',
    `The new judge missed ${missedNew.length} screenshot(s) with a real problem; ${unseen} of them it was never shown, because the run had more changed areas than judge.maxParts (64). A real check lists those as not checked and says "partial", so they are not passes. ${overLimit} of ${replays.length} runs went over the limit.`,
    '',
    `Judge cost for the replay: $${replays.reduce((s, r) => s + (r.costUsd ?? 0), 0).toFixed(2)} as the CLI reports it, ${replays.filter((r) => r.error).length} run(s) with a judge error.`,
    '',
  );
  if (missing.length) lines.push(`${missing.length} finding(s) have no label and are left out.`, '');
  lines.push('## Every finding', '', '| Run | Screenshot | Said by | Label | Problem | Why |', '|---|---|---|---|---|---|');
  for (const it of all) {
    const l = labels[it.id];
    const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');
    lines.push(`| ${it.project} ${it.run.slice(0, 16)} | ${it.shot} | ${it.sources.join('+')} | ${l?.label ?? '-'} | ${cell(it.problem)} | ${cell(l?.why ?? '')} |`);
  }
  writeFileSync(join(dir, 'RESULTS.md'), lines.join('\n') + '\n');
  process.stdout.write(lines.slice(0, 12).join('\n') + '\n');
}

/**
 * Parts the labeled replay blocked on, grouped as real (any real finding on the part) or
 * false (every finding on it false), and how many the focused replay still blocks.
 */
function compare(dir: string, base: string, labelsFile: string): void {
  const labels: Record<string, Label> = JSON.parse(readFileSync(labelsFile, 'utf8'));
  const after = new Map(load(dir).map((r) => [`${r.project}/${r.run}`, r]));
  const rows: { part: string; label: string; still: boolean; now: string }[] = [];
  for (const r of load(base)) {
    const focused = after.get(`${r.project}/${r.run}`);
    if (!focused) continue;
    const byPart = new Map<string, string[]>();
    for (const f of r.new.filter((x) => x.severity === 'block')) {
      const id = createHash('sha1').update(`${r.project}/${r.run}/${shotOf(f.shot)}/${f.problem}`).digest('hex').slice(0, 10);
      const l = labels[id]?.label;
      if (l) byPart.set(f.shot, [...(byPart.get(f.shot) ?? []), l]);
    }
    for (const [part, ls] of byPart) {
      const label = ls.includes('real') ? 'real' : ls.every((l) => l === 'false') ? 'false' : 'unsure';
      const same = (s: string) => s === part || shotOf(s) === part || s === shotOf(part);
      const hits = focused.new.filter((f) => same(f.shot));
      rows.push({ part: `${r.project} ${r.run.slice(0, 16)} ${part}`, label, still: hits.some((f) => f.severity === 'block'), now: hits.map((f) => f.severity).join('+') || 'none' });
    }
  }
  const count = (label: string) => {
    const mine = rows.filter((x) => x.label === label);
    return `${mine.filter((x) => x.still).length} of ${mine.length}`;
  };
  const cost = [...after.values()].reduce((n, r) => n + (r.costUsd ?? 0), 0);
  const lines = [`Still blocked: real ${count('real')}, false ${count('false')}, unsure ${count('unsure')}. Judge cost $${cost.toFixed(2)} as the CLI reports it.`, ''];
  for (const x of rows) lines.push(`${x.label.padEnd(6)} ${x.still ? 'block  ' : 'cleared'} (${x.now})  ${x.part}`);
  process.stdout.write(lines.join('\n') + '\n');
}

const [cmd, ...rest] = process.argv.slice(2);
const { values } = parseArgs({ args: rest, options: { dir: { type: 'string' }, labels: { type: 'string' }, base: { type: 'string' } } });
const dir = resolve(values.dir ?? join(EVAL, 'results', readdirSync(join(EVAL, 'results')).sort().pop()!));
if (cmd === 'prep') prep(dir);
else if (cmd === 'score') score(dir, values.labels ?? join(dir, 'labels.json'));
else if (cmd === 'compare' && values.base) compare(dir, resolve(values.base), values.labels ?? join(resolve(values.base), 'labels.json'));
else process.stdout.write('Usage: node eval/score.ts prep|score [--dir eval/results/<name>] [--labels file], or compare --dir <focused> --base <labeled>\n');
