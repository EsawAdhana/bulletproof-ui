import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { pruneRuns } from '../src/prune.ts';

const made: string[] = [];
afterAll(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));

function runsDir(names: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'bp-prune-'));
  made.push(dir);
  for (const n of names) {
    mkdirSync(join(dir, n, 'after'), { recursive: true });
    mkdirSync(join(dir, n, 'diff'), { recursive: true });
    writeFileSync(join(dir, n, 'run.json'), '{}');
    writeFileSync(join(dir, n, 'review.html'), '<p>');
    writeFileSync(join(dir, n, 'session.diff'), '');
    writeFileSync(join(dir, n, 'after', 'home.phone.light.0.png'), 'x');
    writeFileSync(join(dir, n, 'diff', 'home.phone.light.0.side.png'), 'x');
  }
  return dir;
}

describe('pruneRuns', () => {
  it('deletes only the images of runs older than the newest few', () => {
    const names = ['2026-11-01T10-00-00-000Z-aaaa', '2026-11-02T10-00-00-000Z-bbbb', '2026-11-03T10-00-00-000Z-cccc'];
    const dir = runsDir(names);
    expect(pruneRuns(dir, 1)).toEqual({ prunedRuns: 2 });
    for (const n of names.slice(0, 2)) {
      expect(readdirSync(join(dir, n)).sort()).toEqual(['review.html', 'run.json', 'session.diff']);
    }
    expect(existsSync(join(dir, names[2], 'after', 'home.phone.light.0.png'))).toBe(true);
  });

  it('does nothing when there are no more runs than it keeps, and twice is the same as once', () => {
    const dir = runsDir(['2026-11-01T10-00-00-000Z-aaaa']);
    expect(pruneRuns(dir, 5)).toEqual({ prunedRuns: 0 });
    expect(pruneRuns(dir, 0)).toEqual({ prunedRuns: 1 });
    expect(pruneRuns(dir, 0)).toEqual({ prunedRuns: 0 });
    expect(readdirSync(join(dir, '2026-11-01T10-00-00-000Z-aaaa')).sort()).toEqual(['review.html', 'run.json', 'session.diff']);
  });

  it('copes with a missing runs folder', () => {
    expect(pruneRuns(join(tmpdir(), 'bp-prune-does-not-exist'), 3)).toEqual({ prunedRuns: 0 });
  });
});
