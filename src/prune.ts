// Screenshots add up: the CS145 guide's runs folder reached 15 GB in a week. Old runs
// keep their run.json and review page (small, and the history the judge is measured
// on); only their images go. Copies of the app left behind by a crashed check go too.
import { existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';

const IMAGE = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const STALE_COPY_MS = 2 * 60 * 60_000;

/** Deletes the images of every run but the newest `keep`, and app copies older than two hours. */
export function pruneRuns(runsDir: string, keep: number): { prunedRuns: number } {
  let prunedRuns = 0;
  if (existsSync(runsDir)) {
    // Run ids start with an ISO timestamp, so names sort by age.
    const runs = readdirSync(runsDir).filter((d) => statSync(join(runsDir, d)).isDirectory()).sort();
    for (const run of runs.slice(0, Math.max(0, runs.length - Math.max(0, keep)))) {
      if (removeImages(join(runsDir, run))) prunedRuns++;
    }
  }
  const copies = join(tmpdir(), 'bulletproof');
  if (existsSync(copies)) {
    for (const d of readdirSync(copies)) {
      const p = join(copies, d);
      try {
        if (Date.now() - statSync(p).mtimeMs > STALE_COPY_MS) rmSync(p, { recursive: true, force: true });
      } catch {}
    }
  }
  return { prunedRuns };
}

function removeImages(dir: string): boolean {
  let removed = false;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (removeImages(p)) removed = true;
      if (!readdirSync(p).length) rmSync(p, { recursive: true, force: true });
    } else if (IMAGE.has(extname(e.name).toLowerCase())) {
      rmSync(p, { force: true });
      removed = true;
    }
  }
  return removed;
}
