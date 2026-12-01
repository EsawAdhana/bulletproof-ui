// End to end on the fixture Next.js app: real dev servers, real browser, fake judge.
// Slow (about 20s per case), so these run one at a time.
import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { runCheck, type RunResult } from '../src/check.ts';
import { loadConfig, type Config } from '../src/config.ts';
import { findRepo } from '../src/repo.ts';
import { takeSnapshot } from '../src/snapshot.ts';
import { handleHook } from '../src/hooks.ts';
import { handleCursorHook } from '../src/cursor.ts';
import { loginFile, login } from '../src/auth.ts';
import { loadSession } from '../src/session.ts';
import sharp from 'sharp';
import { edit, makeFixtureRepo, makeRepo, ROOT, sh, write } from './helpers.ts';

const FAKE_JUDGE = ['node', join(ROOT, 'test', 'fake-judge.mjs')];
const JUDGE = { enabled: true, command: FAKE_JUDGE, model: 'x', timeoutMs: 30_000, batchSize: 8, parallel: 4, maxParts: 64 };
const made: string[] = [];
afterAll(() => made.forEach((r) => rmSync(r, { recursive: true, force: true })), 120_000);

async function scenario(change: (root: string) => void, opts: { files?: string[]; judge?: string; cfg?: Partial<Config> } = {}): Promise<RunResult> {
  const root = makeFixtureRepo();
  made.push(root);
  const repo = findRepo(root)!;
  const snapshot = takeSnapshot(repo, 'e2e');
  change(root);
  process.env.FAKE_JUDGE = opts.judge ?? 'pass';
  const cfg = loadConfig(repo, { judge: JUDGE, viewports: [{ name: 'phone', width: 390, height: 844 }], ...opts.cfg });
  return runCheck({ repo, cfg, snapshot, files: opts.files ?? ['components/course-card.tsx'], request: 'test' });
}

const CARD = 'components/course-card.tsx';
const UNITS = '<p className="mt-1 text-sm text-muted">{units} units</p>';

describe('end to end', () => {
  it('passes a clean change once the judge has looked at every changed screenshot', async () => {
    const r = await scenario((root) => edit(root, CARD, UNITS, `${UNITS}\n      <p className="mt-1 text-sm text-muted">Letter grade</p>`));
    expect(r.status).toBe('pass');
    expect(r.shots.filter((s) => s.parts.length)).toHaveLength(2);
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

  it('lists everything as not checked when the judge crashes', async () => {
    const r = await scenario((root) => edit(root, CARD, UNITS, `${UNITS}\n      <p className="mt-1 text-sm text-muted">Letter grade</p>`), { judge: 'crash' });
    expect(r.judge?.error).toMatch(/Judge failed/);
    expect(r.notChecked.filter((n) => n.includes('judge failed'))).toHaveLength(2);
    expect(r.status).toBe('partial');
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
const SITE = { 'index.html': PAGE('Home'), 'about.html': PAGE('About'), 'site.js': "document.getElementById('note').textContent = 'Read me.';\n" };
/** A long page: one line of text per entry, 25px tall unless given. */
const LONG = (lines: string[], lineHeight = '25px') =>
  `<!doctype html><meta name="viewport" content="width=device-width"><style>p{font:16px sans-serif;margin:0;line-height:${lineHeight}}</style>${lines.map((l) => `<p>${l}</p>`).join('')}\n`;
const lines = (n: number) => Array.from({ length: n }, (_, i) => `Line ${i + 1} of the long page`);

function staticConfig(cfg: Partial<Config> = {}): Partial<Config> {
  return { pages: ['/index.html', '/about.html'], devCommand: ['node', '-e', SERVE, '{port}'], judge: JUDGE, viewports: [{ name: 'phone', width: 390, height: 844 }], schemes: ['light'], ...cfg };
}

async function staticScenario(
  change: (root: string) => void,
  files: string[],
  opts: { site?: Record<string, string>; cfg?: Partial<Config>; judge?: string } = {},
): Promise<RunResult> {
  const root = makeRepo(opts.site ?? SITE);
  made.push(root);
  const repo = findRepo(root)!;
  const snapshot = takeSnapshot(repo, 'e2e-static');
  change(root);
  process.env.FAKE_JUDGE = opts.judge ?? 'pass';
  const cfg = loadConfig(repo, staticConfig(opts.cfg));
  return runCheck({ repo, cfg, snapshot, files, request: 'test' });
}

describe('end to end on a static site', () => {
  it('checks every listed page after a shared script changes', async () => {
    const r = await staticScenario((root) => writeFileSync(join(root, 'site.js'), "document.getElementById('note').textContent = 'Read me first.';\n"), ['site.js']);
    expect(r.uiFiles).toEqual(['site.js']);
    expect(r.routes.map((x) => x.url)).toEqual(['/index.html', '/about.html']);
    expect(r.shots.filter((s) => s.parts.length)).toHaveLength(2);
    expect(r.notChecked).toEqual([]);
    expect(r.status).toBe('pass');
  }, 60_000);

  it('blocks a page that now scrolls sideways on a phone', async () => {
    const r = await staticScenario((root) => edit(root, 'about.html', '<p id="note">', '<div style="width: 900px">Wide</div><p id="note">'), ['about.html']);
    expect(r.status).toBe('block');
    expect(r.routes[0].url).toBe('/about.html');
    expect(r.hardFailures.map((f) => f.problem)).toEqual([expect.stringMatching(/^\/about\.html \(phone, light\) now scrolls sideways by \d+px\.$/)]);
  }, 60_000);

  it('finds a change at the very bottom of a 50,000px page', async () => {
    const r = await staticScenario((root) => edit(root, 'long.html', 'Line 2000 of', 'Line 2000 (edited) of'), ['long.html'], {
      site: { 'long.html': LONG(lines(2000)) },
      cfg: { pages: ['/long.html'], maxShotHeight: 60_000 },
    });
    expect(r.notChecked).toEqual([]);
    expect(r.shots[0].after.length).toBeGreaterThan(10);
    expect(r.shots[0].parts).toHaveLength(1);
    expect(r.shots[0].parts[0].top).toBeGreaterThan(49_000);
    expect(r.judge?.reviewed).toEqual([r.shots[0].parts[0].id]);
    expect(r.status).toBe('pass');
  }, 120_000);

  it('never passes a page taller than it shot: the rest is listed as not checked', async () => {
    const r = await staticScenario((root) => edit(root, 'long.html', 'Line 2000 of', 'Line 2000 (edited) of'), ['long.html'], {
      site: { 'long.html': LONG(lines(2000)) },
      cfg: { pages: ['/long.html'], maxShotHeight: 20_000 },
    });
    expect(r.shots[0].parts).toEqual([]);
    expect(r.notChecked).toEqual([expect.stringMatching(/taller than 20000px .*maxShotHeight/)]);
    expect(r.status).toBe('partial');
  }, 120_000);

  // 22.5px: the content below moves by a fraction of a pixel, so its gaps round to 22 or 23px.
  it.each([
    ['25px', 25],
    ['22.5px', 23],
  ])('shows a line added near the top as one small part, not the whole page below it (line height %s)', async (lineHeight, shift) => {
    const r = await staticScenario((root) => edit(root, 'long.html', '<p>Line 3 of the long page</p>', '<p>Line 3 of the long page</p><p>A brand new line</p>'), ['long.html'], {
      site: { 'long.html': LONG(lines(400), lineHeight) },
      cfg: { pages: ['/long.html'] },
    });
    const parts = r.shots[0].parts;
    expect(parts).toHaveLength(1);
    expect(parts[0].kind).toBe('added');
    expect(parts[0].bottom - parts[0].top).toBeLessThan(400);
    expect(r.shots[0].shift).toBe(shift);
    expect(r.status).toBe('pass');
  }, 60_000);

  it('judges two far-apart changes on one page as two parts', async () => {
    const r = await staticScenario(
      (root) => {
        edit(root, 'long.html', 'Line 5 of', 'Line five of');
        edit(root, 'long.html', 'Line 395 of', 'Line three ninety-five of');
      },
      ['long.html'],
      { site: { 'long.html': LONG(lines(400)) }, cfg: { pages: ['/long.html'] } },
    );
    const parts = r.shots[0].parts;
    expect(parts.map((p) => p.id.split('#')[1])).toEqual(['1', '2']);
    expect(parts[1].top - parts[0].bottom).toBeGreaterThan(8000);
    expect(r.judge?.reviewed.sort()).toEqual(parts.map((p) => p.id).sort());
  }, 60_000);

  it('sees a dark-mode change on a site that turns dark mode on with an attribute', async () => {
    const themed = (h1: string) =>
      `<!doctype html><meta name="viewport" content="width=device-width"><style>[data-theme="dark"] body{background:#111;color:#eee} [data-theme="dark"] h1{color:${h1}}</style><h1>Home</h1>\n`;
    const change = (root: string) => writeFileSync(join(root, 'index.html'), themed('#f0f'));
    const opts = (darkSelector: string) => ({ site: { 'index.html': themed('#eee') }, cfg: { pages: ['/index.html'], schemes: ['light', 'dark'] as ('light' | 'dark')[], darkSelector } });
    // Without the setting, the browser's dark preference never reaches this site, so nothing looks changed.
    const blind = await staticScenario(change, ['index.html'], opts(''));
    expect(blind.shots.flatMap((s) => s.parts)).toEqual([]);
    const r = await staticScenario(change, ['index.html'], opts('[data-theme="dark"]'));
    expect(r.shots.map((s) => [s.scheme, s.parts.length])).toEqual([
      ['light', 0],
      ['dark', 1],
    ]);
  }, 120_000);

  it('builds a site from its sources and checks it when only a source file changed', async () => {
    const site = {
      '.gitignore': 'site/\n',
      'src/title.txt': 'Home\n',
      'build.mjs': "import fs from 'node:fs';\nfs.mkdirSync('site', { recursive: true });\nfs.writeFileSync('site/index.html', `<!doctype html><meta name=\"viewport\" content=\"width=device-width\"><h1>${fs.readFileSync('src/title.txt', 'utf8').trim()}</h1>`);\n",
    };
    const cfg = { pages: ['/site/index.html'], watch: ['src/**', 'build.mjs'], buildCommand: ['node', 'build.mjs'] };
    const r = await staticScenario((root) => writeFileSync(join(root, 'src/title.txt'), 'Home, rebuilt\n'), ['src/title.txt'], { site, cfg });
    expect(r.uiFiles).toEqual(['src/title.txt']);
    expect(r.shots[0].parts).toHaveLength(1);
    expect(r.status).toBe('pass');

    const broken = await staticScenario((root) => writeFileSync(join(root, 'build.mjs'), "throw new Error('broken build');\n"), ['build.mjs'], { site, cfg });
    expect(broken.status).toBe('block');
    expect(broken.hardFailures[0].problem).toMatch(/The build fails after this change[\s\S]*broken build/);
  }, 120_000);

  it('lists pages over the limit as not checked instead of passing them', async () => {
    const r = await staticScenario((root) => writeFileSync(join(root, 'site.js'), "document.getElementById('note').textContent = 'Changed';\n"), ['site.js'], { cfg: { maxRoutes: 1 } });
    expect(r.routes).toHaveLength(1);
    expect(r.notChecked).toEqual(['/about.html: over the limit of 1 pages per check.']);
    expect(r.status).toBe('partial');
  }, 60_000);

  it('tells the developer to log in when the judge is logged out, and does not pass', async () => {
    const r = await staticScenario((root) => writeFileSync(join(root, 'site.js'), "document.getElementById('note').textContent = 'Changed';\n"), ['site.js'], { judge: 'auth' });
    expect(r.judge?.error).toMatch(/claude auth login/);
    expect(r.notChecked).toHaveLength(2);
    expect(r.notChecked.every((n) => /judge failed .*claude auth login/.test(n))).toBe(true);
    expect(r.status).toBe('partial');
  }, 60_000);

  it('splits the judging into calls of judge.batchSize and judges every part', async () => {
    const log = join(tmpdir(), `bp-judge-log-${Date.now()}.jsonl`);
    process.env.FAKE_JUDGE_LOG = log;
    try {
      const r = await staticScenario((root) => writeFileSync(join(root, 'site.js'), "document.getElementById('note').textContent = 'Changed';\n"), ['site.js'], { cfg: { judge: { ...JUDGE, batchSize: 1 } } });
      const calls = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
      expect(calls.map((c) => [c.ids.length, c.images])).toEqual([
        [1, 2],
        [1, 2],
      ]);
      expect(r.judge?.calls).toBe(2);
      expect(r.judge?.reviewed).toHaveLength(2);
      expect(r.status).toBe('pass');
    } finally {
      delete process.env.FAKE_JUDGE_LOG;
      rmSync(log, { force: true });
    }
  }, 60_000);
  it('judges a change that looks the same in light and dark mode once, and counts both as seen', async () => {
    const log = join(tmpdir(), `bp-judge-log-twins-${Date.now()}.jsonl`);
    process.env.FAKE_JUDGE_LOG = log;
    try {
      const r = await staticScenario((root) => writeFileSync(join(root, 'site.js'), "document.getElementById('note').textContent = 'Changed';\n"), ['site.js'], { cfg: { schemes: ['light', 'dark'] } });
      const ids = r.shots.flatMap((s) => s.parts.map((p) => p.id));
      expect(ids).toHaveLength(4);
      const calls = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
      expect(calls.flatMap((c) => c.ids)).toHaveLength(2);
      expect(r.judge?.reviewed.sort()).toEqual(ids.sort());
      expect(r.status).toBe('pass');
    } finally {
      delete process.env.FAKE_JUDGE_LOG;
      rmSync(log, { force: true });
    }
  }, 60_000);
});

describe('end to end on a page that is new in this change', () => {
  const pages = { pages: ['/index.html', '/about.html', '/new.html'] };

  it('judges a new page on its own instead of skipping it for having no before', async () => {
    const r = await staticScenario((root) => writeFileSync(join(root, 'new.html'), PAGE('Brand new')), ['new.html'], { cfg: pages });
    expect(r.notChecked).toEqual([]);
    const fresh = r.shots.filter((s) => s.route === '/new.html');
    expect(fresh.flatMap((s) => s.parts.map((p) => p.kind))).toEqual(['added']);
    expect(r.judge?.reviewed).toEqual(['new-html.phone.light']);
    expect(readFileSync(join(r.runDir, 'judge-prompt.md'), 'utf8')).toMatch(/did not load before this change/);
    expect(r.status).toBe('pass');
  }, 60_000);

  it('blocks a new page that throws or scrolls sideways, since everything on it is new', async () => {
    const page = PAGE('Brand new').replace('<script src="site.js"></script>', '<div style="width: 900px">Wide</div><script>throw new Error("boom on the new page")</script>');
    const r = await staticScenario((root) => writeFileSync(join(root, 'new.html'), page), ['new.html'], { cfg: pages });
    const problems = r.hardFailures.map((f) => f.problem).join('\n');
    expect(problems).toMatch(/boom on the new page/);
    expect(problems).toMatch(/scrolls sideways/);
    expect(r.status).toBe('block');
  }, 60_000);
});

describe('end to end with fixed and sticky elements', () => {
  // A page that has scrolled itself (an anchor, autofocus, restored scroll) used to get its
  // fixed bar drawn wherever the viewport was, so the bar landed mid-page over content.
  const BARS = `<!doctype html><meta name="viewport" content="width=device-width"><style>
body{margin:0;padding-bottom:80px} p{font:16px sans-serif;margin:0;line-height:25px}
#top{position:sticky;top:0;height:40px;background:rgb(0,0,255)}
#bar{position:fixed;left:0;right:0;bottom:0;height:60px;background:rgb(255,0,0)}
#help{position:fixed;right:16px;bottom:76px;width:40px;height:40px;background:rgb(0,255,0)}
#head{position:fixed;top:0;left:0;width:60px;height:20px;background:rgb(255,0,255)}
</style><div id="top"></div>${lines(300).map((l) => `<p>${l}</p>`).join('')}<div id="bar"></div><div id="help"></div><div id="head"></div><script>scrollTo(0, 3000)</script>\n`;

  /** Rows of the page (top to bottom, across bands) whose pixel at x is exactly rgb. */
  async function rowsOf(bands: string[], x: number, rgb: [number, number, number]): Promise<number[]> {
    const rows: number[] = [];
    let y0 = 0;
    for (const band of bands) {
      const { data, info } = await sharp(band).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      for (let y = 0; y < info.height; y++) {
        const i = (y * info.width + x) * 3;
        if (data[i] === rgb[0] && data[i + 1] === rgb[1] && data[i + 2] === rgb[2]) rows.push(y0 + y);
      }
      y0 += info.height;
    }
    return rows;
  }
  const span = (rows: number[]) => (rows.length ? [rows[0], rows[rows.length - 1] + 1, rows.length] : []);

  it('draws each fixed element once, top ones at the top and bottom ones at the bottom, and sticky ones where they sit', async () => {
    const r = await staticScenario((root) => edit(root, 'long.html', 'Line 5 of', 'Line five of'), ['long.html'], {
      site: { 'long.html': BARS },
      cfg: { pages: ['/long.html'] },
    });
    const shot = r.shots[0];
    const height = 40 + 300 * 25 + 80;
    expect(span(await rowsOf(shot.after, 10, [255, 0, 0]))).toEqual([height - 60, height, 60]);
    expect(span(await rowsOf(shot.after, 390 - 36, [0, 255, 0]))).toEqual([height - 116, height - 76, 40]);
    expect(span(await rowsOf(shot.after, 10, [255, 0, 255]))).toEqual([0, 20, 20]);
    expect(span(await rowsOf(shot.after, 200, [0, 0, 255]))).toEqual([0, 40, 40]);
    // The same in both copies, so the bars are not a change.
    expect(shot.parts).toHaveLength(1);
    expect(shot.parts[0].top).toBeLessThan(400);
    expect(r.status).toBe('pass');
  }, 60_000);
});

describe('end to end on a dynamic route', () => {
  const COURSE_PAGE = "import { CourseCard } from '@/components/course-card';\n\nexport default async function Course({ params }: { params: Promise<{ code: string }> }) {\n  const { code } = await params;\n  return <CourseCard code={code} title=\"Course page\" units={5} />;\n}\n";
  const H1 = '<h1 className="text-2xl font-semibold">Courses</h1>';

  async function dynamicScenario(home: (src: string) => string, more: Record<string, string> = {}): Promise<RunResult> {
    const root = makeFixtureRepo();
    made.push(root);
    write(root, { 'app/courses/[code]/page.tsx': COURSE_PAGE, 'app/page.tsx': home(readFileSync(join(root, 'app/page.tsx'), 'utf8')), ...more });
    sh(root, 'git', ['add', '-A']);
    sh(root, 'git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'courses']);
    const repo = findRepo(root)!;
    const snapshot = takeSnapshot(repo, 'e2e-dynamic');
    edit(root, CARD, UNITS, `${UNITS}\n      <p className="mt-1 text-sm text-muted">Letter grade</p>`);
    process.env.FAKE_JUDGE = 'pass';
    const cfg = loadConfig(repo, { judge: JUDGE, viewports: [{ name: 'phone', width: 390, height: 844 }], schemes: ['light'] });
    return runCheck({ repo, cfg, snapshot, files: [CARD], request: 'test' });
  }

  it('checks a dynamic route at a URL that a checked page links to', async () => {
    const r = await dynamicScenario((src) => src.replace(H1, `${H1}\n      <a href="/courses/CS106A?tab=overview#top">CS 106A</a>`));
    expect(r.routes.map((x) => [x.pattern, x.url, x.sampledFrom]).sort()).toEqual([
      ['/', '/', undefined],
      ['/courses/[code]', '/courses/CS106A', '/'],
    ]);
    expect(r.notChecked).toEqual([]);
    expect(r.shots.find((s) => s.route === '/courses/[code]')?.parts.length).toBeGreaterThan(0);
    expect(r.status).toBe('pass');
  }, 180_000);

  it('follows one link from the home page to find a sample, like a course page linking to an instructor', async () => {
    const about = 'export default function About() {\n  return <a href="/courses/CS106A">CS 106A</a>;\n}\n';
    const r = await dynamicScenario((src) => src.replace(H1, `${H1}\n      <a href="/about">About</a>`), { 'app/about/page.tsx': about });
    expect(r.routes.map((x) => [x.pattern, x.url, x.sampledFrom]).sort()).toEqual([
      ['/', '/', undefined],
      ['/courses/[code]', '/courses/CS106A', '/about'],
    ]);
    expect(r.notChecked).toEqual([]);
    expect(r.status).toBe('pass');
  }, 180_000);

  it('never follows a link to a sign-out page while looking for a sample', async () => {
    const logout = 'export default function Logout() {\n  return <a href="/courses/CS106A">CS 106A</a>;\n}\n';
    const r = await dynamicScenario((src) => src.replace(H1, `${H1}\n      <a href="/logout">Log out</a>`), { 'app/logout/page.tsx': logout });
    expect(r.routes.map((x) => x.pattern)).toEqual(['/']);
    expect(r.notChecked).toEqual([expect.stringMatching(/^\/courses\/\[code\]: dynamic route with no sample URL/)]);
  }, 180_000);

  it('lists a dynamic route as not checked when no checked page links to one', async () => {
    const r = await dynamicScenario((src) => src);
    expect(r.routes.map((x) => x.pattern)).toEqual(['/']);
    expect(r.notChecked).toEqual([expect.stringMatching(/^\/courses\/\[code\]: dynamic route with no sample URL/)]);
    expect(r.status).toBe('partial');
  }, 180_000);
});

describe('end to end on a signed-in page', () => {
  // Sends /account.html to the sign-in page without a session cookie; the sign-in form sets one.
  const SERVE_AUTH = `const p = process.argv[1];
require('http').createServer((req, res) => {
  const path = req.url.split('?')[0];
  const signedIn = /(?:^|; )session=ok/.test(req.headers.cookie || '');
  if (path === '/sign-in') {
    if (req.method === 'POST') { res.writeHead(303, { 'set-cookie': 'session=ok; Path=/; HttpOnly; Max-Age=3600', location: '/account.html' }); return res.end(); }
    res.writeHead(200, { 'content-type': 'text/html' });
    return res.end('<!doctype html><form method="post" action="/sign-in"><button id="go">Sign in</button></form>');
  }
  if (path === '/account.html' && !signedIn) { res.writeHead(302, { location: '/sign-in?next=/account.html' }); return res.end(); }
  require('fs').readFile(require('path').join(process.cwd(), decodeURIComponent(path)), (e, body) => {
    res.writeHead(e ? 404 : 200, { 'content-type': 'text/html' });
    res.end(body);
  });
}).listen(p, '127.0.0.1', () => console.log('Local: http://127.0.0.1:' + p));`;

  async function signedInScenario(before: (root: string) => Promise<void> = async () => {}): Promise<RunResult> {
    const root = makeRepo({ 'account.html': PAGE('Your account') });
    made.push(root);
    const repo = findRepo(root)!;
    const cfg = loadConfig(repo, staticConfig({ pages: ['/account.html'], devCommand: ['node', '-e', SERVE_AUTH, '{port}'] }));
    await before(root);
    const snapshot = takeSnapshot(repo, 'e2e-auth');
    edit(root, 'account.html', '<h1>Your account</h1>', '<h1>Your account</h1><p>Plan: free</p>');
    process.env.FAKE_JUDGE = 'pass';
    return runCheck({ repo, cfg: loadConfig(repo, staticConfig({ pages: ['/account.html'], devCommand: ['node', '-e', SERVE_AUTH, '{port}'] })), snapshot, files: ['account.html'], request: 'test' });
  }
  const signIn = async (root: string) => {
    const repo = findRepo(root)!;
    const saved = await login(repo, loadConfig(repo, staticConfig({ pages: ['/account.html'], devCommand: ['node', '-e', SERVE_AUTH, '{port}'] })), {
      headless: true,
      signIn: async (page) => {
        await page.click('#go');
        await page.waitForURL('**/account.html');
      },
    });
    expect(saved.loginPath).toBe('/sign-in');
  };

  it('checks a signed-in page with the login saved by bulletproof-ui login', async () => {
    const r = await signedInScenario(signIn);
    expect(r.notChecked).toEqual([]);
    expect(r.shots[0].parts.length).toBeGreaterThan(0);
    expect(r.status).toBe('pass');
  }, 90_000);

  it('never passes a page that sends it to the sign-in page', async () => {
    const r = await signedInScenario();
    expect(r.notChecked).toEqual([expect.stringMatching(/^account-html\.phone\.light: sent to the sign-in page \(\/sign-in\).*bulletproof-ui login/)]);
    expect(r.shots[0].parts).toEqual([]);
    expect(r.status).toBe('partial');
  }, 90_000);

  it('never passes on a saved login that has expired', async () => {
    const r = await signedInScenario(async (root) => {
      await signIn(root);
      const file = loginFile(findRepo(root)!);
      const saved = JSON.parse(readFileSync(file, 'utf8'));
      for (const c of saved.state.cookies) c.expires = Math.floor(Date.now() / 1000) - 60;
      writeFileSync(file, JSON.stringify(saved));
    });
    expect(r.notChecked).toEqual([expect.stringMatching(/sent to the sign-in page/)]);
    expect(r.status).toBe('partial');
  }, 90_000);
});

describe('end to end on clicked-into states', () => {
  // A menu that only shows after a click, and a list that shows an error when its data fails to load.
  const MENU = `<!doctype html><meta name="viewport" content="width=device-width"><style>
body{font:16px sans-serif} #panel{display:none;padding:16px;background:rgb(230,230,230)} #panel.open{display:block}
</style><h1>Home</h1><button id="menu">Menu</button><nav id="panel"><a href="#">Courses</a> <a href="#">Plans</a></nav>
<p id="list">Loading...</p><script>
document.getElementById('menu').onclick = () => document.getElementById('panel').classList.toggle('open');
fetch('data.json').then((r) => r.json()).then((d) => { document.getElementById('list').textContent = d.items.join(', '); })
  .catch(() => { document.getElementById('list').textContent = 'Could not load the list.'; });
</script>\n`;
  const site = { 'menu.html': MENU, 'data.json': '{"items": ["CS 106A", "CS 106B"]}\n' };
  const OPEN = { name: 'menu open', steps: [{ click: '#menu' }] };

  function menuScenario(change: (root: string) => void, states: unknown[], cfg: Partial<Config> = {}): Promise<RunResult> {
    return staticScenario(change, ['menu.html'], { site, cfg: { pages: ['/menu.html'], states: { '/menu.html': states }, ...cfg } as Partial<Config> });
  }

  it('shoots a state reached by clicking, and finds a change that only shows there', async () => {
    const r = await menuScenario((root) => edit(root, 'menu.html', '<a href="#">Plans</a>', '<a href="#">Plans</a> <a href="#">Reviews</a>'), [{ ...OPEN, viewports: ['phone'] }], {
      viewports: [
        { name: 'phone', width: 390, height: 844 },
        { name: 'desktop', width: 1280, height: 800 },
      ],
    });
    expect(r.shots.map((s) => s.id).sort()).toEqual(['menu-html.desktop.light', 'menu-html.phone.light', 'menu-html@menu-open.phone.light']);
    expect(r.shots.filter((s) => s.parts.length).map((s) => s.id)).toEqual(['menu-html@menu-open.phone.light']);
    expect(r.notChecked).toEqual([]);
    expect(r.status).toBe('pass');
  }, 90_000);

  it('blocks when the change removes what a state clicks', async () => {
    const r = await menuScenario((root) => {
      edit(root, 'menu.html', '<button id="menu">Menu</button>', '<button id="nav">Menu</button>');
      edit(root, 'menu.html', "getElementById('menu')", "getElementById('nav')");
    }, [OPEN]);
    expect(r.hardFailures).toEqual([
      expect.objectContaining({ shot: 'menu-html@menu-open.phone.light', problem: expect.stringMatching(/"menu open" state .* can no longer be reached: step 1 \(click "#menu"\)/) }),
    ]);
    expect(r.status).toBe('block');
  }, 90_000);

  it('lists a state as not checked when its steps fail before and after the change', async () => {
    const r = await menuScenario((root) => edit(root, 'menu.html', '<h1>Home</h1>', '<h1>Home page</h1>'), [{ name: 'filters', steps: [{ click: '#filters' }] }]);
    expect(r.notChecked).toEqual([expect.stringMatching(/^menu-html@filters\.phone\.light: the "filters" state could not be reached before or after the change \(step 1 \(click "#filters"\)/)]);
    expect(r.shots.find((s) => s.id === 'menu-html.phone.light')?.parts.length).toBeGreaterThan(0);
    expect(r.status).toBe('partial');
  }, 90_000);

  it("shoots an error state by failing the page's requests, without calling those failures new", async () => {
    const r = await menuScenario((root) => edit(root, 'menu.html', 'Could not load the list.', 'Could not load the list. Try again later.'), [{ name: 'offline', block: ['**/data.json'] }]);
    expect(r.shots.filter((s) => s.parts.length).map((s) => s.id)).toEqual(['menu-html@offline.phone.light']);
    expect(r.hardFailures).toEqual([]);
    expect(r.status).toBe('pass');
  }, 90_000);
});

describe('end to end through the hook and the CLI', () => {
  function siteRepo(): string {
    const root = makeRepo(SITE);
    made.push(root);
    const { pages, devCommand, judge, viewports, schemes } = staticConfig() as Config;
    writeFileSync(join(findRepo(root)!.stateDir, 'config.json'), JSON.stringify({ pages, devCommand, judge, viewports, schemes }));
    process.env.FAKE_JUDGE = 'pass';
    return root;
  }

  it('tells the agent its change passed, once, so its last reply does not call it unverified', async () => {
    const root = siteRepo();
    await handleHook('session-start', { session_id: 'p', cwd: root });
    writeFileSync(join(root, 'site.js'), "document.getElementById('note').textContent = 'Changed';\n");
    await handleHook('post-tool-use', { session_id: 'p', cwd: root, tool_name: 'Write', tool_input: { file_path: join(root, 'site.js') } });
    const first = (await handleHook('stop', { session_id: 'p', cwd: root })) as Record<string, string>;
    expect(first.decision).toBe('block');
    expect(first.reason).toMatch(/^Bulletproof checked your UI change and found nothing to send back: 2 page\(s\)/);
    expect(first.reason).toMatch(/Do not change anything for this message/);
    expect(first.systemMessage).toMatch(/Bulletproof checked 2 page\(s\)/);
    expect(await handleHook('stop', { session_id: 'p', cwd: root, stop_hook_active: true })).toBeNull();
  }, 60_000);

  it("runs the whole check from Cursor's hooks and hands the agent a follow-up message", async () => {
    const root = siteRepo();
    const repo = findRepo(root)!;
    const common = { conversation_id: 'cur', generation_id: 'g', cursor_version: '3.32.4', workspace_roots: [root] };
    await handleCursorHook('sessionStart', common);
    await handleCursorHook('beforeSubmitPrompt', { ...common, prompt: 'Say "Changed" in the note' });
    writeFileSync(join(root, 'site.js'), "document.getElementById('note').textContent = 'Changed';\n");
    await handleCursorHook('afterFileEdit', { ...common, file_path: join(root, 'site.js') });

    const first = await handleCursorHook('stop', { ...common, status: 'completed', loop_count: 0 });
    expect(String(first.followup_message)).toMatch(/^Bulletproof checked your UI change and found nothing to send back: 2 page\(s\)/);
    const s = loadSession(repo, 'cur')!;
    const run = JSON.parse(readFileSync(join(repo.stateDir, 'runs', s.runs[0], 'run.json'), 'utf8'));
    expect(run.request).toBe('Latest message:\nSay "Changed" in the note');

    // Cursor may send the follow-up back through beforeSubmitPrompt; it is not a new request.
    await handleCursorHook('beforeSubmitPrompt', { ...common, prompt: String(first.followup_message) });
    expect(loadSession(repo, 'cur')!.requests).toEqual(['Say "Changed" in the note']);
    expect(await handleCursorHook('stop', { ...common, status: 'completed', loop_count: 1 })).toEqual({});
  }, 60_000);

  it('compares a hand check with the last passing check, so an agent never has to commit', async () => {
    const root = siteRepo();
    const check = () => JSON.parse(execFileSync(process.execPath, [join(ROOT, 'src', 'cli.ts'), 'check', '--repo', root, '--json'], { encoding: 'utf8', env: process.env }));
    writeFileSync(join(root, 'site.js'), "document.getElementById('note').textContent = 'Changed';\n");
    const first = check();
    expect(first.base).toBe('HEAD');
    expect(first.status).toBe('pass');
    const again = check();
    expect(again.base).toMatch(/^the last passing check/);
    expect(again.status).toBe('skipped');
    edit(root, 'about.html', '<h1>About</h1>', '<h1>About us</h1>');
    const third = check();
    expect(third.changed).toEqual(['about.html']);
    // A commit makes the last pass stale: compare with HEAD again.
    sh(root, 'git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qam', 'next']);
    expect(check().base).toBe('HEAD');
  }, 120_000);

  it('keeps the old base after a partial check, so what it missed is checked next time', async () => {
    const root = siteRepo();
    const check = (judge: string) => JSON.parse(execFileSync(process.execPath, [join(ROOT, 'src', 'cli.ts'), 'check', '--repo', root, '--json'], { encoding: 'utf8', env: { ...process.env, FAKE_JUDGE: judge } }));
    writeFileSync(join(root, 'site.js'), "document.getElementById('note').textContent = 'Changed';\n");
    expect(check('crash').status).toBe('partial');
    const again = check('pass');
    expect(again.base).toBe('HEAD');
    expect(again.status).toBe('pass');
  }, 120_000);
});
