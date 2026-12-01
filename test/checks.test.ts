import { describe, expect, it } from 'vitest';
import { addedLines, fastChecks, isUiFile, removedText } from '../src/checks.ts';
import { Config, loadConfig } from '../src/config.ts';
import { findRepo } from '../src/repo.ts';
import { makeRepo } from './helpers.ts';

const root = makeRepo({ 'components/ui/button.tsx': 'export function Button() {}\n', 'components/ui/input.tsx': 'export function Input() {}\n' });
const cfg = Config.parse({ componentsDir: 'components/ui' });

function rules(code: string, file = 'components/card.tsx'): string[] {
  return fastChecks([{ file, line: 1, text: code }], root, cfg).map((f) => `${f.rule}:${f.severity}`);
}

describe('fast checks catch', () => {
  it.each([
    ['one-off text size', '<p className="text-[14px]">', 'one-off-value:block'],
    ['one-off spacing', '<div className="mt-[7px] px-4">', 'one-off-value:block'],
    ['arbitrary color', '<div className="bg-[#1a2b3c]">', 'one-off-value:block'],
    ['responsive one-off', '<div className="md:w-[37rem]">', 'one-off-value:block'],
    ['hex in a style', '<div style={{ color: "#2563eb" }}>', 'hard-coded-color:block'],
    ['rgb literal', 'const c = "rgb(12, 34, 56)"', 'hard-coded-color:block'],
    ['inline fixed style', '<div style={{ marginTop: 12 }}>', 'inline-style:block'],
    ['plain button', '<button onClick={go}>Go</button>', 'plain-element:block'],
    ['plain input', '<input type="text" />', 'plain-element:block'],
    ['tailwind important', '<p className="!text-red-500">', 'important:block'],
    ['css important', '.card { color: red !important; }', 'important:block'],
  ])('%s', (_name, code, rule) => {
    const file = code.startsWith('.card') ? 'components/card.css' : 'components/card.tsx';
    expect(rules(code, file)).toContain(rule);
  });

  it('still flags a problem hidden behind a lint-disable comment', () => {
    const r = rules('<button className="text-[13px]" /> {/* eslint-disable-line */}');
    expect(r).toContain('suppression:warn');
    expect(r).toContain('plain-element:block');
    expect(r).toContain('one-off-value:block');
  });
});

describe('fast checks leave alone', () => {
  it.each([
    ['theme classes', '<p className="mt-2 text-sm text-muted">'],
    ["the app's Button", '<Button variant="ghost">Go</Button>'],
    ['a CSS variable value', '<div className="bg-[var(--brand)]">'],
    ['layout expressions', '<div className="grid grid-cols-[1fr_auto] w-[calc(100%-2rem)]">'],
    ['a style computed at runtime', '<div style={{ width: `${pct}%` }}>'],
    ['an anchor link', '<a href="#details">'],
  ])('%s', (_name, code) => {
    expect(rules(code)).toEqual([]);
  });

  it('lets the primitives themselves use plain elements', () => {
    expect(rules('<button className="h-10" />', 'components/ui/button.tsx')).toEqual([]);
  });

  it('lets theme files define raw colors', () => {
    expect(rules('--brand: #8c1515;', 'app/globals.css')).toEqual([]);
  });

  it('skips tests and non-UI files', () => {
    expect(rules('<button style={{ color: "#fff" }} />', 'components/card.test.tsx')).toEqual([]);
    expect(rules('const c = "#ffffff"', 'lib/colors.ts')).toEqual([]);
  });
});

describe('addedLines', () => {
  it('numbers added lines from the hunk header', () => {
    const diff = ['--- a/x.tsx', '+++ b/x.tsx', '@@ -1,3 +10,4 @@', ' keep', '-gone', '+new one', '+new two', ' keep'].join('\n');
    expect(addedLines(diff)).toEqual([
      { file: 'x.tsx', line: 11, text: 'new one' },
      { file: 'x.tsx', line: 12, text: 'new two' },
    ]);
  });
});

describe('false alarms found dogfooding on Stanford Root', () => {
  it.each([
    ['a negated call', "if (!selectedTerms.includes('any')) {"],
    ['a negation in JSX', '{!hasOpenSeat(course) && <Pill />}'],
    ['a negation after &&', 'const show = ready && !loading'],
    ['an exclamation in copy', '<p>Seats are going fast!</p>'],
  ])('does not read %s as !important', (_name, code) => {
    expect(rules(code)).toEqual([]);
  });

  it.each([
    ['a className', '<p className="!text-red-500">'],
    ['a responsive variant in cn()', "<div className={cn('md:!p-0', x)}>"],
    ['a template string', '<div className={`hover:!bg-brand ${x}`}>'],
  ])('still catches Tailwind important in %s', (_name, code) => {
    expect(rules(code)).toContain('important:block');
  });

  it('does not blame a moved or re-wrapped line for a value that was already there', () => {
    const diff = [
      '--- a/components/card.tsx',
      '+++ b/components/card.tsx',
      '@@ -10,1 +10,4 @@',
      '-      <span className="text-[15px] font-bold">{code}</span>',
      '+      <span className="flex items-center gap-2">',
      '+        <span className="text-[15px] font-bold">{code}</span>',
      '+        <span className="text-[11px]">Full</span>',
      '+      </span>',
    ].join('\n');
    const found = fastChecks(addedLines(diff), root, cfg, removedText(diff)).map((f) => f.problem);
    expect(found).toEqual(['`text-[11px]` is a one-off value instead of one from the theme.']);
  });

  it('does not mistake a removed line that starts with dashes for a file header', () => {
    const diff = ['--- a/x.css', '+++ b/x.css', '@@ -1,2 +1,2 @@', '--- old comment', '+.a { color: red !important; }'].join('\n');
    expect(removedText(diff).get('x.css')).toBe('-- old comment\n');
    expect(addedLines(diff)).toHaveLength(1);
  });
});

describe('static sites', () => {
  const siteCfg = (config: object) => loadConfig(findRepo(makeRepo({ 'bulletproof.config.json': JSON.stringify(config) }))!);

  it('counts HTML and scripts as UI files once pages are listed', () => {
    const c = siteCfg({ pages: ['/index.html'] });
    expect(isUiFile('m1-sql.html', c)).toBe(true);
    expect(isUiFile('js/trainers.js', c)).toBe(true);
    expect(isUiFile('build/build.mjs', c)).toBe(false);
  });

  it('leaves the UI extensions alone without pages, or when the config lists its own', () => {
    expect(isUiFile('index.html', siteCfg({}))).toBe(false);
    expect(isUiFile('js/app.js', siteCfg({ pages: ['/'], uiExtensions: ['.html', '.css'] }))).toBe(false);
  });

  const site = Config.parse({ pages: ['/index.html'], uiExtensions: ['.html', '.js', '.css'], themeFiles: ['build/guide.css', 'build/css/**'] });
  const found = (lines: { file: string; text: string }[]) => fastChecks(lines.map((l, i) => ({ ...l, line: i + 1 })), root, site).map((f) => `${f.file}:${f.rule}`);

  it('lets plain CSS theme files, and their copies inlined into pages by a build, use raw values', () => {
    const theme = '.g-spot mark { background: #fde68a; }';
    expect(found([{ file: 'build/css/25-forms.css', text: theme }])).toEqual([]);
    expect(found([{ file: 'build/css/25-forms.css', text: theme }, { file: 'm1-sql.html', text: theme }, { file: 'lab.html', text: '  ' + theme }])).toEqual([]);
  });

  it('still flags a raw color written straight into a page or a script', () => {
    expect(found([{ file: 'm1-sql.html', text: '<span style="color: #c00">' }])).toEqual(['m1-sql.html:hard-coded-color']);
    expect(found([{ file: 'js/forms.js', text: 'el.style.color = "#c00";' }])).toEqual(['js/forms.js:hard-coded-color']);
  });

  it('does not let a copy of a theme line slip into a non-HTML file', () => {
    const theme = '.card { color: #fde68a; }';
    expect(found([{ file: 'build/guide.css', text: theme }, { file: 'components/card.css', text: theme }])).toEqual(['components/card.css:hard-coded-color']);
  });
});

describe("Tailwind's default palette in an app with its own colors", () => {
  // The alpha demo's bypass: bg-blue-500 passed on Stanford Root, whose theme has its own brand red.
  const v3 = makeRepo({
    'tailwind.config.ts': "export default { theme: { extend: { colors: { 'cardinal-red': { DEFAULT: '#8C1515' }, primary: 'hsl(var(--primary))', muted: 'hsl(var(--muted))' } } } };\n",
    'src/app/page.tsx': '<span className="text-emerald-600">Open</span>\n',
  });
  const v4 = makeRepo({ 'app/globals.css': '@import "tailwindcss";\n@theme {\n  --color-brand: #8c1515;\n  --color-ink: #1c1917;\n}\n' });
  const check = (repo: string, code: string, removed = new Map<string, string>()) =>
    fastChecks([{ file: 'src/app/card.tsx', line: 1, text: code }], repo, Config.parse({}), removed);

  it.each([
    ['a Tailwind 3 config', v3, '<button className="bg-blue-500 hover:bg-blue-600">'],
    ['a Tailwind 4 @theme', v4, '<p className="text-indigo-700">'],
    ['a variant with opacity', v4, "<div className={cn('dark:bg-sky-500/50', x)}>"],
  ])('flags a default color in %s', (_name, repo, code) => {
    const f = check(repo, code);
    expect(f.map((x) => `${x.rule}:${x.severity}`)).toEqual(['default-palette:block']);
  });

  it("names the app's own colors in the fix", () => {
    const [f] = check(v3, '<button className="bg-blue-500">');
    expect(f.problem).toMatch(/bg-blue-500/);
    expect(f.fix).toMatch(/cardinal-red/);
    expect(f.fix).toMatch(/primary/);
  });

  it("does not count the change's own new lines as the app already using the color", () => {
    const tree = makeRepo({ 'app/globals.css': '@theme {\n  --color-brand: #8c1515;\n}\n', 'src/app/card.tsx': '<p className="text-indigo-700">\n' });
    expect(check(tree, '<p className="text-indigo-700">').map((x) => x.rule)).toEqual(['default-palette']);
  });

  it('leaves a default color the app already uses elsewhere', () => {
    expect(check(v3, '<span className="bg-emerald-50 text-emerald-700">')).toEqual([]);
  });

  it('leaves a palette the theme redefines as its own', () => {
    const own = makeRepo({ 'app/globals.css': '@theme {\n  --color-brand: #8c1515;\n  --color-blue-500: #1d4ed8;\n}\n' });
    expect(check(own, '<p className="text-blue-500">')).toEqual([]);
  });

  it('leaves an app without colors of its own', () => {
    const plain = makeRepo({ 'app/globals.css': '@import "tailwindcss";\nbody { margin: 0; }\n' });
    expect(check(plain, '<p className="text-blue-500">')).toEqual([]);
  });

  it('does not blame a moved line', () => {
    expect(check(v4, '<p className="text-indigo-700">', new Map([['src/app/card.tsx', '<p className="text-indigo-700">\n']]))).toEqual([]);
  });

  it('does not count a word outside a class list', () => {
    expect(check(v4, 'const label = textBlue500 // border-gray-200 is the old look')).toEqual([]);
  });
});
