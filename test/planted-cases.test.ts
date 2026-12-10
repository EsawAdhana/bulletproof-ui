import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { apply, BASE, CASES, type Edit } from '../eval/planted-cases.ts';
import { REAL_BASE, REAL_CASES } from '../eval/planted-realistic.ts';

const FIXTURE = join(import.meta.dirname, '..', 'fixtures', 'next-app');
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** The fixture app's source with a set's base added, without node_modules. */
function base(edits: Edit[] = BASE): string {
  const dir = mkdtempSync(join(tmpdir(), 'bp-planted-test-'));
  dirs.push(dir);
  cpSync(FIXTURE, dir, { recursive: true, filter: (src) => !/[/\\](node_modules|\.next)([/\\]|$)/.test(src) });
  apply(dir, edits);
  return dir;
}

describe('planted-bug cases', () => {
  it('has unique ids, a planted bug on every bug case, and both kinds', () => {
    expect(new Set(CASES.map((c) => c.id)).size).toBe(CASES.length);
    for (const c of CASES) expect(Boolean(c.bug), c.id).toBe(c.kind === 'bug');
    expect(CASES.filter((c) => c.kind === 'bug').length).toBeGreaterThanOrEqual(15);
    expect(CASES.filter((c) => c.kind === 'clean').length).toBeGreaterThanOrEqual(15);
  });

  it.each(CASES.map((c) => [c.id, c] as const))('%s applies to the base app and changes it', (_id, c) => {
    const dir = base();
    const files = [...new Set(c.edits.map((e) => e.file))];
    const before = files.map((f) => readFileSync(join(dir, f), 'utf8'));
    apply(dir, c.edits);
    const after = files.map((f) => readFileSync(join(dir, f), 'utf8'));
    expect(after).not.toEqual(before);
  });

  it('refuses an edit whose text is missing or appears more than once', () => {
    const dir = base();
    expect(() => apply(dir, [{ file: 'app/page.tsx', find: 'not in the file', replace: '' }])).toThrow(/found it 0 times/);
    expect(() => apply(dir, [{ file: 'app/course/page.tsx', find: 'className', replace: '' }])).toThrow(/found it \d+ times/);
  });
});

describe('realistic planted-bug cases', () => {
  it('pairs every bug with a clean twin that has the same request and proof', () => {
    expect(new Set(REAL_CASES.map((c) => c.id)).size).toBe(REAL_CASES.length);
    const bugs = REAL_CASES.filter((c) => c.kind === 'bug');
    expect(bugs.length).toBeGreaterThanOrEqual(30);
    expect(REAL_CASES.length).toBe(2 * bugs.length);
    for (const b of bugs) {
      const twin = REAL_CASES.find((c) => c.id === b.twin);
      expect(twin?.kind, b.id).toBe('clean');
      expect(twin?.twin, b.id).toBe(b.id);
      expect(twin?.request, b.id).toBe(b.request);
      expect(twin?.proof, b.id).toEqual(b.proof);
      expect(b.bug && b.tier && b.proof, b.id).toBeTruthy();
      expect(twin?.edits, b.id).not.toEqual(b.edits);
    }
  });

  it('builds the planner over the fixture app without dropping its files', () => {
    const dir = base(REAL_BASE);
    for (const f of ['app/page.tsx', 'app/about/page.tsx', 'components/ui/button.tsx', 'app/course/page.tsx', 'app/search/page.tsx', 'app/plan/page.tsx', 'lib/courses.ts']) {
      expect(readFileSync(join(dir, f), 'utf8').length, f).toBeGreaterThan(0);
    }
  });

  it.each(REAL_CASES.map((c) => [c.id, c] as const))('%s applies to the planner and changes it', (_id, c) => {
    const dir = base(REAL_BASE);
    const files = [...new Set(c.edits.map((e) => e.file))];
    const before = files.map((f) => readFileSync(join(dir, f), 'utf8'));
    apply(dir, c.edits);
    const after = files.map((f) => readFileSync(join(dir, f), 'utf8'));
    expect(after).not.toEqual(before);
  });
});
