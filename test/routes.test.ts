import { describe, expect, it } from 'vitest';
import { Config } from '../src/config.ts';
import { affectedRoutes, ownsUrl, patternRegex } from '../src/routes.ts';
import { makeRepo } from './helpers.ts';

const app = makeRepo({
  'tsconfig.json': JSON.stringify({ compilerOptions: { paths: { '@/*': ['./*'] } } }),
  'app/layout.tsx': "import './globals.css';\nimport { Nav } from '@/components/nav';\nexport default function L() {}\n",
  'app/globals.css': 'body {}\n',
  'app/page.tsx': "import { Card } from '@/components/card';\nexport default function P() {}\n",
  'app/(marketing)/about/page.tsx': 'export default function P() {}\n',
  'app/courses/[code]/page.tsx': "import { Card } from '../../../components/card';\nexport default function P() {}\n",
  'app/settings/layout.tsx': "import { Tabs } from '@/components/tabs';\nexport default function L() {}\n",
  'app/settings/page.tsx': 'export default function P() {}\n',
  'app/settings/profile/page.tsx': 'export default function P() {}\n',
  'components/card.tsx': "export { Badge } from './badge';\nexport function Card() {}\n",
  'components/badge.tsx': "const Lazy = () => import('./sparkle');\nexport function Badge() {}\n",
  'components/sparkle.tsx': 'export default function S() {}\n',
  'components/nav.tsx': 'export function Nav() {}\n',
  'components/tabs.tsx': 'export function Tabs() {}\n',
  'components/unused.tsx': 'export function U() {}\n',
  'tailwind.config.ts': 'export default {}\n',
});

const cfg = (extra: Partial<Config> = {}) => Config.parse({ routes: { '/courses/[code]': '/courses/CS106A' }, ...extra });
const urls = (files: string[], c = cfg()) => affectedRoutes(app, files, c).routes.map((r) => r.url);

describe('affectedRoutes', () => {
  it('follows imports, re-exports and dynamic imports back to pages', () => {
    expect(urls(['components/sparkle.tsx']).sort()).toEqual(['/', '/courses/CS106A']);
  });

  it('puts the closest page first', () => {
    const r = affectedRoutes(app, ['app/page.tsx', 'components/card.tsx'], cfg()).routes;
    expect(r[0]).toMatchObject({ url: '/', distance: 0 });
  });

  it('sends a layout change to every page under it', () => {
    expect(urls(['components/tabs.tsx']).sort()).toEqual(['/settings', '/settings/profile']);
    expect(urls(['app/globals.css'])).toHaveLength(5);
  });

  it('drops route groups from the URL', () => {
    expect(urls(['app/(marketing)/about/page.tsx'])).toEqual(['/about']);
  });

  it('treats the Tailwind config as touching every page', () => {
    expect(urls(['tailwind.config.ts'])).toHaveLength(5);
  });

  it('leaves a dynamic route with no sample URL for the check to find one from a link', () => {
    const r = affectedRoutes(app, ['components/card.tsx'], Config.parse({}));
    expect(r.routes.map((x) => [x.pattern, x.url]).sort()).toEqual([
      ['/', '/'],
      ['/courses/[code]', ''],
    ]);
    expect(r.notChecked).toEqual([]);
  });

  it.each([
    ['/courses/[code]', '/courses/CS106A', true],
    ['/courses/[code]', '/courses/CS106A/reviews', false],
    ['/courses/[code]', '/courses/', false],
    ['/courses/[code]/reviews', '/courses/CS106A/reviews', true],
    ['/docs/[...slug]', '/docs/a/b', true],
    ['/docs/[...slug]', '/docs', false],
    ['/shop/[[...slug]]', '/shop', true],
    ['/shop/[[...slug]]', '/shop/x/y', true],
  ])('reads %s as matching %s: %s', (pattern, path, yes) => {
    expect(patternRegex(pattern).test(path)).toBe(yes);
  });

  it.each([
    ['/courses/[code]', '/courses/CS106A', true],
    ['/courses/[code]', '/courses/new', false],
    ['/[...slug]', '/courses/CS106A', false],
    ['/[...slug]', '/about-us', true],
    ['/docs/[...slug]', '/docs/intro', false],
  ])('takes %s as the page that serves %s: %s', (pattern, url, yes) => {
    const all = ['/', '/courses/new', '/courses/[code]', '/[...slug]', '/docs/[[...slug]]', '/docs/intro'];
    expect(ownsUrl(pattern, url, all)).toBe(yes);
  });

  it('lists pages over the limit as not checked instead of dropping them', () => {
    const r = affectedRoutes(app, ['app/globals.css'], cfg({ maxRoutes: 2 }));
    expect(r.routes).toHaveLength(2);
    expect(r.notChecked.filter((n) => n.includes('over the limit'))).toHaveLength(3);
  });

  it('says so when no page renders the changed file', () => {
    const r = affectedRoutes(app, ['components/unused.tsx'], cfg());
    expect(r.routes).toEqual([]);
    expect(r.notChecked[0]).toContain('No page renders components/unused.tsx');
  });
});

describe('listed pages (static sites)', () => {
  const site = makeRepo({
    'index.html': '<!doctype html><script src="js/app.js"></script>\n',
    'about.html': '<!doctype html><script src="js/app.js"></script>\n',
    'js/app.js': 'document.title = "x";\n',
  });
  const pages = (extra: Partial<Config> = {}) => Config.parse({ pages: ['/', '/about.html', '/drill.html?mode=all'], ...extra });

  it('checks every listed page when any UI file changes, with no app directory needed', () => {
    const r = affectedRoutes(site, ['js/app.js'], pages());
    expect(r.routes.map((x) => x.url)).toEqual(['/', '/about.html', '/drill.html?mode=all']);
    expect(r.notChecked).toEqual([]);
  });

  it('puts the page whose own file changed first, reading / as index.html', () => {
    expect(affectedRoutes(site, ['about.html'], pages()).routes[0]).toMatchObject({ url: '/about.html', distance: 0 });
    expect(affectedRoutes(site, ['index.html'], pages({ pages: ['/about.html', '/'] })).routes[0]).toMatchObject({ url: '/', distance: 0 });
    expect(affectedRoutes(site, ['drill.html'], pages()).routes[0]).toMatchObject({ url: '/drill.html?mode=all', distance: 0 });
  });

  it('lists pages over the limit as not checked, never the page that changed', () => {
    const r = affectedRoutes(site, ['about.html'], pages({ maxRoutes: 1 }));
    expect(r.routes.map((x) => x.url)).toEqual(['/about.html']);
    expect(r.notChecked).toEqual(['/: over the limit of 1 pages per check.', '/drill.html?mode=all: over the limit of 1 pages per check.']);
  });
});
