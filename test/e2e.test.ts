// End to end on the fixture Next.js app: real dev servers, real browser, fake judge.
// Slow (about 20s per case), so these run one at a time.
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { runCheck, type RunResult } from '../src/check.ts';
import { loadConfig, type Config } from '../src/config.ts';
import { findRepo } from '../src/repo.ts';
import { takeSnapshot } from '../src/snapshot.ts';
import { edit, makeFixtureRepo, makeRepo, ROOT, write } from './helpers.ts';

const FAKE_JUDGE = ['node', join(ROOT, 'test', 'fake-judge.mjs')];
const made: string[] = [];
afterAll(() => made.forEach((r) => rmSync(r, { recursive: true, force: true })), 120_000);

async function scenario(change: (root: string) => void, opts: { files?: string[]; judge?: string; cfg?: Partial<Config> } = {}): Promise<RunResult> {
  const root = makeFixtureRepo();
  made.push(root);
  const repo = findRepo(root)!;
  const snapshot = takeSnapshot(repo, 'e2e');
  change(root);
  process.env.FAKE_JUDGE = opts.judge ?? 'pass';
  const cfg = loadConfig(repo, { judge: { enabled: true, command: FAKE_JUDGE, model: 'x', timeoutMs: 30_000 }, viewports: [{ name: 'phone', width: 390, height: 844 }], ...opts.cfg });
  return runCheck({ repo, cfg, snapshot, files: opts.files ?? ['components/course-card.tsx'], request: 'test' });
}

const CARD = 'components/course-card.tsx';
const UNITS = '<p className="mt-1 text-sm text-muted">{units} units</p>';

describe('end to end', () => {
  it('passes a clean change once the judge has looked at every changed screenshot', async () => {
    const r = await scenario((root) => edit(root, CARD, UNITS, `${UNITS}\n      <p className="mt-1 text-sm text-muted">Letter grade</p>`));
    expect(r.status).toBe('pass');
    expect(r.shots.filter((s) => s.side)).toHaveLength(2);
    expect(r.judge?.reviewed).toHaveLength(2);
    expect(r.notChecked).toEqual([]);
  }, 180_000);

  it('blocks on what the judge is confident about', async () => {
    const r = await scenario((root) => edit(root, CARD, UNITS, `${UNITS}\n      <p className="mt-1 text-sm text-muted">Letter grade</p>`), { judge: 'block' });
    expect(r.status).toBe('block');
    expect(r.judge?.findings[0].severity).toBe('block');
  }, 180_000);

  it('blocks a page that now scrolls sideways on a phone', async () => {
    const r = await scenario((root) => edit(root, CARD, UNITS, `${UNITS}\n      <p className="whitespace-nowrap text-sm">${'Prerequisites: CS 106B, CS 107, Math 51 '.repeat(4)}</p>`));
    expect(r.status).toBe('block');
    expect(r.hardFailures.some((f) => f.problem.includes('scrolls sideways'))).toBe(true);
  }, 180_000);

  it('blocks a new error thrown in the browser', async () => {
    const r = await scenario(
      (root) => {
        write(root, { 'components/boom.tsx': "'use client';\nimport { useEffect } from 'react';\nexport function Boom() {\n  useEffect(() => {\n    throw new Error('boom from the new widget');\n  }, []);\n  return null;\n}\n" });
        edit(root, CARD, "import { Button } from '@/components/ui/button';", "import { Button } from '@/components/ui/button';\nimport { Boom } from '@/components/boom';");
        edit(root, CARD, UNITS, `${UNITS}\n      <Boom />`);
      },
      { files: [CARD, 'components/boom.tsx'] },
    );
    expect(r.status).toBe('block');
    expect(r.hardFailures.map((f) => f.problem).join('\n')).toContain('boom from the new widget');
  }, 180_000);

  it('does not block on a request that fails once and then works (live data is flaky)', async () => {
    const flaky = 'app/api/seats/route.ts';
    const widget = 'components/seats.tsx';
    const r = await scenario(
      (root) => {
        // Fails on the first call the server sees, then succeeds, like Stanford Root's evaluations API did once.
        write(root, {
          [flaky]: "let calls = 0;\nexport async function GET() {\n  calls++;\n  return calls === 1 ? new Response('busy', { status: 500 }) : Response.json({ seats: 12 });\n}\n",
          [widget]: "'use client';\nimport { useEffect, useState } from 'react';\nexport function Seats() {\n  const [n, setN] = useState<number | null>(null);\n  useEffect(() => {\n    fetch('/api/seats').then((r) => (r.ok ? r.json() : null)).then((d) => setN(d?.seats ?? null));\n  }, []);\n  return <p className=\"mt-1 text-sm text-muted\">{n === null ? 'Seats loading' : `${n} seats left`}</p>;\n}\n",
        });
        edit(root, CARD, "import { Button } from '@/components/ui/button';", "import { Button } from '@/components/ui/button';\nimport { Seats } from '@/components/seats';");
        edit(root, CARD, UNITS, `${UNITS}\n      <Seats />`);
      },
      { files: [CARD, flaky, widget], cfg: { schemes: ['light'] } },
    );
    expect(r.hardFailures).toEqual([]);
  }, 180_000);

  it("ignores another window's edits: they are neither checked nor blamed", async () => {
    const r = await scenario((root) => {
      edit(root, CARD, UNITS, `${UNITS}\n      <p className="mt-1 text-sm text-muted">Letter grade</p>`);
      edit(root, 'app/about/page.tsx', 'text-2xl', 'text-[31px]');
    });
    expect(r.codeFindings).toEqual([]);
    expect(r.changed).toEqual([CARD]);
    expect(r.status).toBe('pass');
  }, 180_000);

  it('never passes a screenshot the judge did not open', async () => {
    const r = await scenario((root) => edit(root, CARD, UNITS, `${UNITS}\n      <p className="mt-1 text-sm text-muted">Letter grade</p>`), { judge: 'skip' });
    expect(r.notChecked.filter((n) => n.includes('judge did not open'))).toHaveLength(2);
  }, 180_000);

  it('lists everything as not checked when the judge crashes', async () => {
    const r = await scenario((root) => edit(root, CARD, UNITS, `${UNITS}\n      <p className="mt-1 text-sm text-muted">Letter grade</p>`), { judge: 'crash' });
    expect(r.judge?.error).toMatch(/Judge failed/);
    expect(r.notChecked.filter((n) => n.includes('judge failed'))).toHaveLength(2);
  }, 180_000);

  it('says nothing was checked when the dev server cannot start at all', async () => {
    const r = await scenario((root) => edit(root, CARD, UNITS, `${UNITS}\n      <p>x</p>`), { cfg: { devCommand: ['node', '-e', 'process.exit(1)'], devReadyTimeoutMs: 10_000 } });
    expect(r.shots).toEqual([]);
    expect(r.notChecked.join('\n')).toMatch(/did not start even before this change/);
  }, 180_000);

  it('blocks when the change itself stops the app from rendering', async () => {
    const r = await scenario((root) => writeFileSync(join(root, CARD), 'export function CourseCard( {\n'));
    expect(r.status).toBe('block');
    expect(r.hardFailures.length).toBeGreaterThan(0);
  }, 180_000);
});

// A plain HTML site: no app directory, pages listed in the config, served by a few lines of node.
const SERVE = `const p = process.argv[1];
require('http').createServer((req, res) => {
  const f = require('path').join(process.cwd(), decodeURIComponent(req.url.split('?')[0]));
  require('fs').readFile(f, (e, body) => {
    res.writeHead(e ? 404 : 200, { 'content-type': f.endsWith('.js') ? 'text/javascript' : 'text/html' });
    res.end(body);
  });
}).listen(p, '127.0.0.1', () => console.log('Local: http://127.0.0.1:' + p));`;
const PAGE = (title: string) => `<!doctype html><meta name="viewport" content="width=device-width"><h1>${title}</h1><p id="note">Read me.</p><script src="site.js"></script>\n`;

async function staticScenario(change: (root: string) => void, files: string[]): Promise<RunResult> {
  const root = makeRepo({ 'index.html': PAGE('Home'), 'about.html': PAGE('About'), 'site.js': "document.getElementById('note').textContent = 'Read me.';\n" });
  made.push(root);
  const repo = findRepo(root)!;
  const snapshot = takeSnapshot(repo, 'e2e-static');
  change(root);
  process.env.FAKE_JUDGE = 'pass';
  const cfg = loadConfig(repo, {
    pages: ['/index.html', '/about.html'],
    devCommand: ['node', '-e', SERVE, '{port}'],
    judge: { enabled: true, command: FAKE_JUDGE, model: 'x', timeoutMs: 30_000 },
    viewports: [{ name: 'phone', width: 390, height: 844 }],
    schemes: ['light'],
  });
  return runCheck({ repo, cfg, snapshot, files, request: 'test' });
}

describe('end to end on a static site', () => {
  it('checks every listed page after a shared script changes', async () => {
    const r = await staticScenario((root) => writeFileSync(join(root, 'site.js'), "document.getElementById('note').textContent = 'Read me first.';\n"), ['site.js']);
    expect(r.uiFiles).toEqual(['site.js']);
    expect(r.routes.map((x) => x.url)).toEqual(['/index.html', '/about.html']);
    expect(r.shots.filter((s) => s.side)).toHaveLength(2);
    expect(r.notChecked).toEqual([]);
    expect(r.status).toBe('pass');
  }, 60_000);

  it('blocks a page that now scrolls sideways on a phone', async () => {
    const r = await staticScenario((root) => edit(root, 'about.html', '<p id="note">', '<div style="width: 900px">Wide</div><p id="note">'), ['about.html']);
    expect(r.status).toBe('block');
    expect(r.routes[0].url).toBe('/about.html');
    expect(r.hardFailures.map((f) => f.problem)).toEqual([expect.stringMatching(/^\/about\.html \(phone, light\) now scrolls sideways by \d+px\.$/)]);
  }, 60_000);
});
