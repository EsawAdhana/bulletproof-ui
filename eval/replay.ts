// Replays today's pixel diff and judge over the screenshots of past runs, so a
// change to either can be measured against what the judge said at the time.
//
//   node eval/replay.ts [--out eval/results/<name>] [--model sonnet] [--all] [--only <run id>] [--focus eval/results/<name>]
//
// --focus judges only the parts an earlier replay blocked on, to compare two prompts on
// the findings that were labeled, for a fraction of a full replay's cost.
//
// Reads eval/data/<project>/<run>/{run.json,before,after,session.diff} (copies of
// real runs, kept out of git) and writes one JSON file per run under --out.
// Without --all it replays only runs where the judge blocked at the time.
// Runs the developer's own `claude` CLI, so it uses their plan, not an API key.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import sharp from 'sharp';
import { BAND } from '../src/capture.ts';
import { judgeParts, type ShotPair } from '../src/check.ts';
import { Config } from '../src/config.ts';
import { runJudge, type JudgeFinding } from '../src/judge.ts';
import { diffPair, type Tall } from '../src/pixeldiff.ts';

const EVAL = dirname(fileURLToPath(import.meta.url));
const DATA = join(EVAL, 'data');

export interface Replay {
  project: string;
  run: string;
  request: string;
  /** Block findings the judge gave at the time. */
  old: JudgeFinding[];
  /** What today's pipeline says about the same screenshots. */
  new: JudgeFinding[];
  parts: number;
  judged: number;
  /** Judged part id to the identical parts it stood for (same crop in dark mode or on another page). */
  twins: Record<string, string[]>;
  reviewed: number;
  costUsd: number | null;
  error: string | null;
  ms: number;
}

/**
 * Older runs saved each page as one tall PNG; today's capture writes BAND-high
 * strips, and diffPair reads them that way. Cut the old ones the same way.
 */
async function tall(files: string[], dir: string, name: string): Promise<Tall> {
  const sizes = await Promise.all(files.map((f) => sharp(f, { limitInputPixels: false }).metadata()));
  const width = sizes[0]?.width ?? 0;
  const height = sizes.reduce((n, m) => n + (m.height ?? 0), 0);
  if (files.length > 1 || height <= BAND) return { bands: files, width, height };
  mkdirSync(dir, { recursive: true });
  const bands: string[] = [];
  for (let y = 0, k = 0; y < height; y += BAND, k++) {
    const file = join(dir, `${name}.${k}.png`);
    await sharp(files[0], { limitInputPixels: false }).extract({ left: 0, top: y, width, height: Math.min(BAND, height - y) }).png().toFile(file);
    bands.push(file);
  }
  return { bands, width, height };
}

/** The run's screenshot files, found in the copy rather than where the run first wrote them. */
function local(runDir: string, side: 'before' | 'after', paths: string | string[] | undefined): string[] {
  return ([] as string[]).concat(paths ?? []).map((p) => join(runDir, side, basename(p))).filter((p) => existsSync(p));
}

/** Part ids an earlier replay blocked on, per run; a finding on a screenshot id covers all its parts. */
export function focusParts(dir: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.json') && x.includes('--'))) {
    const r: Replay = JSON.parse(readFileSync(join(dir, f), 'utf8'));
    const ids = [...new Set(r.new.filter((x) => x.severity === 'block').map((x) => x.shot))];
    if (ids.length) out.set(`${r.project}/${r.run}`, ids);
  }
  return out;
}

export async function replay(project: string, run: string, out: string, cfg: Config, focus?: string[]): Promise<Replay> {
  const runDir = join(DATA, project, run);
  const old = JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8'));
  const work = join(out, project, run);
  mkdirSync(join(work, 'diff'), { recursive: true });
  const pairs: ShotPair[] = [];
  for (const s of old.shots ?? []) {
    const before = local(runDir, 'before', s.before);
    const after = local(runDir, 'after', s.after);
    if (!before.length || !after.length) continue;
    const d = await diffPair(await tall(before, join(work, 'before'), s.id), await tall(after, join(work, 'after'), s.id), join(work, 'diff', s.id), BAND);
    pairs.push({
      id: s.id, route: s.route, viewport: s.viewport, scheme: s.scheme, before, after, changedPercent: d.ratio * 100, shift: d.shift,
      parts: d.parts.map((p, k) => ({ ...p, id: d.parts.length > 1 ? `${s.id}#${k + 1}` : s.id })),
    });
  }
  const { distinct, withTwins } = judgeParts(pairs);
  const wanted = (id: string) => !focus || focus.some((f) => id === f || id.startsWith(`${f}#`));
  const toJudge = distinct.filter((p) => wanted(p.id)).slice(0, cfg.judge.maxParts);
  const diff = existsSync(join(runDir, 'session.diff')) ? readFileSync(join(runDir, 'session.diff'), 'utf8') : '';
  const started = Date.now();
  const j = toJudge.length
    ? await runJudge(
        { request: old.request ?? '', diff, codeFindings: (old.codeFindings ?? []).filter((f: any) => f.severity === 'block'), parts: toJudge, components: [], themeFiles: [], taste: '', previous: null },
        cfg,
        work,
      )
    : null;
  return {
    project, run, request: old.request ?? '',
    old: (old.judge?.findings ?? []).filter((f: JudgeFinding) => f.severity === 'block'),
    new: j?.output?.findings ?? [],
    parts: pairs.reduce((n, p) => n + p.parts.length, 0),
    judged: toJudge.length,
    twins: Object.fromEntries(toJudge.map((p) => [p.id, withTwins([p.id]).slice(1)])),
    reviewed: withTwins(j?.output?.reviewed ?? []).length,
    costUsd: j?.costUsd ?? null,
    error: j?.error ?? null,
    ms: Date.now() - started,
  };
}

export function blockedRuns(all: boolean): { project: string; run: string }[] {
  const list: { project: string; run: string }[] = [];
  for (const project of readdirSync(DATA).filter((d) => !d.startsWith('.')).sort()) {
    for (const run of readdirSync(join(DATA, project)).sort()) {
      const file = join(DATA, project, run, 'run.json');
      if (!existsSync(file) || !existsSync(join(DATA, project, run, 'after'))) continue;
      const r = JSON.parse(readFileSync(file, 'utf8'));
      if (all ? r.judge : r.judge?.findings?.some((f: JudgeFinding) => f.severity === 'block')) list.push({ project, run });
    }
  }
  return list;
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { out: { type: 'string' }, model: { type: 'string', default: 'sonnet' }, all: { type: 'boolean', default: false }, only: { type: 'string' }, focus: { type: 'string' } } });
  const focus = values.focus ? focusParts(resolve(values.focus)) : null;
  const out = resolve(values.out ?? join(EVAL, 'results', new Date().toISOString().slice(0, 10)));
  const cfg = Config.parse({ judge: { model: values.model } });
  const runs = blockedRuns(values.all!).filter((r) => (!values.only || r.run === values.only) && (!focus || focus.has(`${r.project}/${r.run}`)));
  process.stdout.write(`Replaying ${runs.length} run(s) into ${out}\n`);
  for (const [i, { project, run }] of runs.entries()) {
    const file = join(out, `${project}--${run}.json`);
    // Resumable: a finished run is not judged again.
    if (existsSync(file)) continue;
    const r = await replay(project, run, out, cfg, focus?.get(`${project}/${run}`));
    writeFileSync(file, JSON.stringify(r, null, 2));
    process.stdout.write(`${i + 1}/${runs.length} ${project} ${run}: ${r.old.length} old, ${r.new.filter((f) => f.severity === 'block').length} new block finding(s), ${r.judged} part(s), ${r.error ?? 'ok'}\n`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
