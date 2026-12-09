import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { apply, BASE, CASES } from '../eval/planted-cases.ts';

const FIXTURE = join(import.meta.dirname, '..', 'fixtures', 'next-app');
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** The fixture app's source with BASE added, without node_modules. */
function base(): string {
  const dir = mkdtempSync(join(tmpdir(), 'bp-planted-test-'));
  dirs.push(dir);
  cpSync(FIXTURE, dir, { recursive: true, filter: (src) => !/[/\\](node_modules|\.next)([/\\]|$)/.test(src) });
  apply(dir, BASE);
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
