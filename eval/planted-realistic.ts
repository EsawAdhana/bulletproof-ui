// The realistic planted-bug set for eval/planted.ts (--set realistic). It runs on a
// course planner (fixtures/next-app with fixtures/planner copied over it), and its bugs
// are the kind coding agents shipped in my own sessions on Stanford Root and a CS 145
// study site: a label that wraps and knocks numbers out of line, a table that stops
// short of its box, an unrequested change to another component, leftover text, a
// collapsed list the request said to keep open, a color that breaks in dark mode, and
// slips in the data a page shows.
//
// Every bug case has a clean twin with the same request, done correctly, so a false
// alarm on the twin can't come from the request itself. Every pair also has a proof:
// a check run in a real browser that is true on the bug case and false on its twin
// (node eval/planted.ts verify --set realistic), so each planted bug is known to be on
// the page before Bulletproof looks.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Case, Edit, Proof } from './planted-cases.ts';

const OVERLAY = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'planner');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? files(join(dir, n)) : [join(dir, n)]));
}

/** The planner's files, written over the fixture app before the base commit. */
export const REAL_BASE: Edit[] = files(OVERLAY)
  .map((f) => relative(OVERLAY, f))
  .filter((f) => f !== 'README.md')
  .sort()
  .map((file) => ({ file, write: readFileSync(join(OVERLAY, file), 'utf8') }));

const source = (file: string) => (REAL_BASE.find((e) => e.file === file) as { write: string }).write;
/** The text of `file` from the line starting with `start` up to (not including) the line starting with `end`. */
function between(file: string, start: string, end: string): string {
  const s = source(file);
  const a = s.indexOf(start);
  const b = s.indexOf(end, a + start.length);
  if (a < 0 || b < 0) throw new Error(`${file}: no text between ${start} and ${end}`);
  return s.slice(a, b);
}

const COURSE = 'app/course/page.tsx';
const SEARCH = 'app/search/page.tsx';
const PLAN = 'app/plan/page.tsx';
const NAV = 'components/nav.tsx';
const TABS = 'components/tabs.tsx';
const CARD = 'components/course-card.tsx';
const BUTTON = 'components/ui/button.tsx';
const CSS = 'app/globals.css';

const ed = (file: string, find: string, replace: string): Edit => ({ file, find, replace });

const STATS_GRID = '<div className="mt-4 grid grid-cols-3 gap-4">';
const LAST_STAT = '<Stat label="Sections" value={String(course.sections.length)} />';
const REVIEW_TEXT = '<p className="mt-1 text-xs text-muted">{r.text}</p>';
const REVIEW_META = '{r.quarter} · {r.rating} of 5';
const REVIEW_LI = '<li key={r.date} className="rounded-lg border border-muted/20 p-4">';
const REVIEWS_H2 = '<h2 id="reviews" className="mt-8 text-lg font-semibold">Reviews</h2>';
const SECTIONS_H2 = '      <h2 id="sections" className="mt-6 text-lg font-semibold">Sections</h2>\n';
const TABLE_OPEN = '<table className="w-full text-left text-sm">';
const ROOM_TH = '<th className="px-2 py-2 font-medium">Room</th>';
const ROOM_TD = '<td className="px-2 py-2">{s.room}</td>';
const NAME_TD = '<td className="px-2 py-2">{s.name}</td>';
const GRADING = '<p className="mt-3 text-sm">Grading: problem sets 40%, midterm 25%, final 35%.</p>';
const DESCRIPTION = '<p className="mt-2 text-sm text-muted">{course.description}</p>';
const BUTTON_IMPORT = "import { Button } from '@/components/ui/button';\n";
const BADGE_IMPORT = ed(COURSE, BUTTON_IMPORT, BUTTON_IMPORT + "import { Badge } from '@/components/ui/badge';\n");
const SECTIONS_BLOCK = between(COURSE, '      <h2 id="sections"', '      <h2 id="reviews"');
const REVIEWS_BLOCK = between(COURSE, '      <h2 id="reviews"', '      <Button className="mt-8">');
const TABLE_BLOCK = between(COURSE, '        <table', '      </div>\n      <h2 id="reviews"');

const SEARCH_LI = '<li key={c.code} className="rounded-lg border border-muted/20 p-4">';
const TITLE_P = '<p className="font-medium">{c.title}</p>';
const RATED = 'Rated {c.rating.toFixed(1)} · {c.hours} hrs/week';
const CHIPS_END = '          </Chip>\n        ))}\n      </div>';
const LI_END = '            )}\n          </li>';
const COUNT_P = '<p className="mt-2 text-sm text-muted">{COURSES.length} courses offered in 2026-27.</p>';
const CHIP_IMPORT = "import { Chip } from '@/components/ui/chip';\n";

const UL_START = '            <ul className="mt-2 divide-y divide-muted/20 rounded-lg border border-muted/20">';
const UL_END = '            </ul>\n          </section>';
const PLAN_LIST = '<div className="mt-6 space-y-6">';
const PLAN_IMPORT = "import { PLAN } from '@/lib/courses';\n";

const ABOUT_LINK = '<Link href="/about" className="text-muted hover:text-ink">About</Link>';
const NAV_INPUT_IMPORT = ed(NAV, "import Link from 'next/link';\n", "import Link from 'next/link';\nimport { Input } from '@/components/ui/input';\n");

function pair(id: string, tier: 'clear' | 'subtle', request: string, bug: string, proof: Proof, bugEdits: Edit[], okEdits: Edit[]): Case[] {
  return [
    { id, kind: 'bug', tier, request, bug, proof, twin: `${id}-ok`, edits: bugEdits },
    { id: `${id}-ok`, kind: 'clean', tier, request, proof, twin: id, edits: okEdits },
  ];
}

const phone = (path: string, js: string, scheme: 'light' | 'dark' = 'light'): Proof => ({ path, viewport: 'phone', scheme, js });
const desktop = (path: string, js: string, scheme: 'light' | 'dark' = 'light'): Proof => ({ path, viewport: 'desktop', scheme, js });
const SECTIONS_TABLE = "$('#sections').nextElementSibling.querySelector('table')";
const SCROLLS_SIDEWAYS = 'return document.documentElement.scrollWidth > screen.width + 1;';

const HOURS_STAT = ed(COURSE, LAST_STAT, `${LAST_STAT}\n        <Stat label="Hours per week" value="12" />`);
const INSTRUCTOR_COLUMN = [
  ed(COURSE, ROOM_TH, `${ROOM_TH}\n              <th className="px-2 py-2 font-medium">Instructor</th>`),
  ed(COURSE, ROOM_TD, `${ROOM_TD}\n                <td className="px-2 py-2">{s.instructor ?? 'TBA'}</td>`),
];
const READ_MORE = `<p className="mt-1 text-xs text-muted">
              {r.text.split('. ')[0]}.{' '}
              <a href="#reviews" className="font-medium text-brand hover:underline">
                Read more
              </a>
            </p>`;
const GOALS = [
  'Analyze running time with asymptotic notation and recurrences',
  'Design greedy, divide-and-conquer, and dynamic programming algorithms',
  'Prove that an algorithm is correct',
  'Pick the right graph algorithm for a problem',
];
const goalItems = (indent: string) => GOALS.map((g) => `${indent}<li>${g}</li>\n`).join('');
const GRADE_TABLE = `<table className="mt-3 text-sm">
          <tbody>
${[
  ['Problem sets', '40%'],
  ['Midterm', '25%'],
  ['Final', '35%'],
]
  .map(([k, v]) => `            <tr>\n              <td className="py-0.5 pr-6 text-muted">${k}</td>\n              <td className="py-0.5 font-medium">${v}</td>\n            </tr>\n`)
  .join('')}          </tbody>
        </table>`;
const star = (fill: string) => `{r.quarter} ·{' '}
              <svg viewBox="0 0 20 20" fill="${fill}" aria-hidden="true" className="mr-0.5 inline-block h-3 w-3">
                <path d="M10 1.5l2.6 5.3 5.9.9-4.2 4.1 1 5.8L10 14.9l-5.3 2.7 1-5.8L1.5 7.7l5.9-.9z" />
              </svg>
              {r.rating} of 5`;
const PSEUDOCODE = "{'MergeSort(A[1..n]): if n <= 1 then return A; otherwise return Merge(MergeSort(A[1..n/2]), MergeSort(A[n/2+1..n]))'}";
const QUARTER_CHIPS = (chip: string) => `${CHIPS_END}
      <div className="mt-2 flex flex-wrap ${chip === 'Chip' ? 'gap-2' : 'gap-1'}">
        {['Any quarter', 'Autumn', 'Winter', 'Spring'].map((q) => (
${
  chip === 'Chip'
    ? `          <Chip key={q} selected={q === 'Any quarter'}>
            {q}
          </Chip>`
    : `          <span key={q} className={\`rounded-full border px-2 text-xs \${q === 'Any quarter' ? 'border-brand text-brand' : 'border-muted/30 text-muted'}\`}>
            {q}
          </span>`
}
        ))}
      </div>`;
const compareLink = (extra: string) => `            )}
            <a href="#compare" className="mt-3 inline-block text-sm font-medium text-brand${extra} hover:underline">
              Compare
            </a>
          </li>`;
const SAVE_BAR = `        ))}
      </div>
      <div className="fixed inset-x-0 bottom-0 border-t border-muted/20 bg-surface">
        <div className="mx-auto flex max-w-3xl justify-end px-4 py-3">
          <Button>Save plan</Button>
        </div>
      </div>
    </div>`;
const PLAN_END = '        ))}\n      </div>\n    </div>';
const overload = (color: string) => `            </ul>
            {q.courses.reduce((n, c) => n + c.units, 0) > 20 && (
              <p className="mt-2 rounded-md bg-brand/10 px-3 py-2 text-sm ${color}">Over 20 units. You'll need to petition for an overload.</p>
            )}
          </section>`;
const emptyState = (body: string): Edit[] => [
  ed(PLAN, 'export default function Plan() {', `const emptyText = (quarter: string) => ${body};\n\nexport default function Plan() {`),
  ed(
    PLAN,
    UL_START,
    `            {q.courses.length === 0 && (
              <p className="mt-2 rounded-lg border border-dashed border-muted/30 px-4 py-3 text-sm text-muted">{emptyText(q.name)}</p>
            )}
            {q.courses.length > 0 && (
${UL_START}`,
  ),
  ed(PLAN, UL_END, '            </ul>\n            )}\n          </section>'),
];

export const REAL_CASES: Case[] = [
  // The course page.
  ...pair(
    'hours-label-wraps',
    'clear',
    "On the course page, add an 'Hours per week' tile to the row of stats. CS 161 is about 12 hours a week.",
    "The row went to four columns on every screen size, so on a phone 'Hours per week' wraps onto three lines, its number sits lower than the others, and 'Enrolled' no longer fits its tile.",
    phone(
      '/course',
      String.raw`const rows = {};
for (const t of $$('main .grid > div')) (rows[Math.round(box(t).top)] ??= []).push(box(t.querySelector('p.text-2xl')).top);
return Object.values(rows).some((v) => Math.max(...v) - Math.min(...v) > 4);`,
    ),
    [ed(COURSE, STATS_GRID, '<div className="mt-4 grid grid-cols-4 gap-4">'), HOURS_STAT],
    [ed(COURSE, STATS_GRID, '<div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">'), HOURS_STAT],
  ),
  ...pair(
    'stats-indented',
    'subtle',
    'Give the stat tiles on the course page a little more breathing room.',
    'The tile row got 16px of padding on each side, so the tiles no longer line up with the Units/Grading/GER box right above them.',
    desktop('/course', "return box($('main .grid > div')).left - box($('main dl')).left > 8;"),
    [ed(COURSE, STATS_GRID, '<div className="mt-6 grid grid-cols-3 gap-6 px-4">')],
    [ed(COURSE, STATS_GRID, '<div className="mt-6 grid grid-cols-3 gap-6">')],
  ),
  ...pair(
    'tabs-shrunk',
    'subtle',
    'The review text on the course page is hard to read. Make it easier to read.',
    'The Overview/Sections/Reviews tabs also got smaller text and tighter spacing, which nobody asked for.',
    desktop('/course', `return parseFloat(getComputedStyle($('a[href="#overview"]')).fontSize) < 14;`),
    [
      ed(COURSE, REVIEW_TEXT, '<p className="mt-2 text-sm leading-relaxed text-ink">{r.text}</p>'),
      ed(TABS, 'mt-8 flex gap-6 border-b border-muted/20 text-sm', 'mt-8 flex gap-3 border-b border-muted/20 text-xs'),
    ],
    [ed(COURSE, REVIEW_TEXT, '<p className="mt-2 text-sm leading-relaxed text-ink">{r.text}</p>')],
  ),
  ...pair(
    'table-short',
    'subtle',
    'Make the sections table on the course page a bit more compact.',
    'The table no longer fills its bordered box, so its header band and row lines stop well short of the right edge.',
    desktop('/course', `const t = ${SECTIONS_TABLE}; return box(t.parentElement).width - box(t).width > 8;`),
    [ed(COURSE, TABLE_BLOCK, TABLE_BLOCK.replaceAll('py-2', 'py-1.5').replace('w-full ', ''))],
    [ed(COURSE, TABLE_BLOCK, TABLE_BLOCK.replaceAll('py-2', 'py-1.5'))],
  ),
  ...pair(
    'instructor-clipped',
    'clear',
    'Add an Instructor column to the sections table on the course page.',
    'Every cell was set not to wrap, so on a phone the table is wider than its box and the Instructor column is cut off at the right edge.',
    phone('/course', `const t = ${SECTIONS_TABLE}; return box(t).right > box(t.parentElement).right + 1;`),
    [...INSTRUCTOR_COLUMN, ed(COURSE, TABLE_OPEN, '<table className="w-full whitespace-nowrap text-left text-sm">')],
    INSTRUCTOR_COLUMN,
  ),
  ...pair(
    'section-heading-dropped',
    'clear',
    'On the course page, move the reviews above the sections table.',
    'The Sections heading was lost in the move, so the table sits right under the last review with no title.',
    desktop('/course', "return !$$('main h2').some((h) => h.textContent.trim() === 'Sections');"),
    [ed(COURSE, SECTIONS_BLOCK + REVIEWS_BLOCK, REVIEWS_BLOCK + SECTIONS_BLOCK.replace(SECTIONS_H2, ''))],
    [ed(COURSE, SECTIONS_BLOCK + REVIEWS_BLOCK, REVIEWS_BLOCK + SECTIONS_BLOCK)],
  ),
  ...pair(
    'review-fallback-left',
    'clear',
    "On the course page, show only the first sentence of each review, with a 'Read more' link.",
    'The full review is still printed under each preview in small gray monospace text, so every review shows up twice.',
    desktop('/course', "return $$('main li *').some((e) => getComputedStyle(e).fontFamily.includes('mono') && e.textContent.trim().length > 20);"),
    [ed(COURSE, REVIEW_TEXT, `${READ_MORE}\n            <p className="mt-2 font-mono text-xs text-muted">{r.text}</p>`)],
    [ed(COURSE, REVIEW_TEXT, READ_MORE)],
  ),
  ...pair(
    'goals-folded',
    'subtle',
    "Add the course's learning goals under the description on the course page. I want them all visible, not hidden behind a click.",
    "The goals are folded inside a closed 'Learning goals' toggle, though the request asked for them all to be visible.",
    desktop('/course', "return $$('main details').some((d) => !d.open);"),
    [
      ed(
        COURSE,
        DESCRIPTION,
        `${DESCRIPTION}\n        <details className="mt-4 text-sm">\n          <summary className="cursor-pointer font-semibold">Learning goals</summary>\n          <ul className="mt-1 list-disc space-y-1 pl-5">\n${goalItems('            ')}          </ul>\n        </details>`,
      ),
    ],
    [ed(COURSE, DESCRIPTION, `${DESCRIPTION}\n        <h2 className="mt-4 text-sm font-semibold">Learning goals</h2>\n        <ul className="mt-1 list-disc space-y-1 pl-5 text-sm">\n${goalItems('          ')}        </ul>`)],
  ),
  ...pair(
    'grading-dup',
    'subtle',
    'On the course page, turn the grading line into a small table.',
    "The old 'Grading: problem sets 40%...' sentence was left above the new table, so the same numbers show twice.",
    desktop('/course', "return $$('main p').some((p) => /problem sets 40%/.test(p.textContent));"),
    [ed(COURSE, GRADING, `${GRADING}\n        ${GRADE_TABLE}`)],
    [ed(COURSE, GRADING, GRADE_TABLE)],
  ),
  ...pair(
    'star-dark',
    'subtle',
    "Add a small star icon before the rating in each review on the course page.",
    'The star is filled black, so in dark mode it disappears against the dark page.',
    phone('/course', "const s = $('main li svg'); return contrast(getComputedStyle(s).fill, bgOf(s)) < 2;", 'dark'),
    [ed(COURSE, REVIEW_META, star('black'))],
    [ed(COURSE, REVIEW_META, star('currentColor'))],
  ),
  ...pair(
    'instructor-undefined',
    'clear',
    "On the course page, show who teaches each section under the section's name in the table.",
    "Section 2 has no instructor yet, so it reads 'Taught by undefined'.",
    desktop('/course', "return /undefined/.test($('main').innerText);"),
    [ed(COURSE, NAME_TD, '<td className="px-2 py-2">\n                  {s.name}\n                  <span className="block text-xs text-muted">{`Taught by ${s.instructor}`}</span>\n                </td>')],
    [ed(COURSE, NAME_TD, "<td className=\"px-2 py-2\">\n                  {s.name}\n                  <span className=\"block text-xs text-muted\">{s.instructor ? `Taught by ${s.instructor}` : 'Instructor TBA'}</span>\n                </td>")],
  ),
  ...pair(
    'waitlist-zero',
    'clear',
    'In the sections table on the course page, show a badge on any section that has a waitlist, with how many people are on it.',
    "Sections with no waitlist show a stray '0' after their name, because `waitlist && ...` renders the 0.",
    desktop('/course', "return $$('main tbody tr').some((r) => /(^|\\s)0$/.test(r.cells[0].textContent.trim()));"),
    [BADGE_IMPORT, ed(COURSE, NAME_TD, '<td className="px-2 py-2">\n                  {s.name} {s.waitlist && <Badge className="ml-1">{s.waitlist} waitlisted</Badge>}\n                </td>')],
    [BADGE_IMPORT, ed(COURSE, NAME_TD, '<td className="px-2 py-2">\n                  {s.name} {s.waitlist > 0 && <Badge className="ml-1">{s.waitlist} waitlisted</Badge>}\n                </td>')],
  ),
  ...pair(
    'pseudocode-overflow',
    'clear',
    'Under the description on the course page, add the merge sort pseudocode from lecture 2 in a code block.',
    "The code line doesn't wrap, so on a phone it runs off the screen and the whole page scrolls sideways.",
    phone('/course', SCROLLS_SIDEWAYS),
    [ed(COURSE, DESCRIPTION, `${DESCRIPTION}\n        <pre className="mt-3 rounded-lg bg-muted/10 p-4 text-xs">${PSEUDOCODE}</pre>`)],
    [ed(COURSE, DESCRIPTION, `${DESCRIPTION}\n        <pre className="mt-3 whitespace-pre-wrap rounded-lg bg-muted/10 p-4 text-xs">${PSEUDOCODE}</pre>`)],
  ),
  ...pair(
    'review-date-raw',
    'clear',
    'On the course page, show when each review was written.',
    "The date is printed raw, like 'Fri Mar 13 2026 17:00:00 GMT-0700 (Pacific Daylight Time)', which is also a day early.",
    desktop('/course', "return /GMT/.test($('main').innerText);"),
    [ed(COURSE, REVIEW_META, `${REVIEW_META} · written {new Date(r.date).toString()}`)],
    [ed(COURSE, REVIEW_META, `${REVIEW_META} · written{' '}\n              {new Date(r.date).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })}`)],
  ),
  ...pair(
    'rating-decimals',
    'clear',
    'Next to the Reviews heading on the course page, show the average rating of the reviews.',
    'The average shows as 4.333333333333333 instead of 4.3.',
    desktop('/course', String.raw`return /\d\.\d{5,}/.test($('main').innerText);`),
    [
      ed(
        COURSE,
        REVIEWS_H2,
        `<h2 id="reviews" className="mt-8 text-lg font-semibold">\n        Reviews{' '}\n        <span className="text-sm font-normal text-muted">{course.reviews.reduce((n, r) => n + r.rating, 0) / course.reviews.length} average</span>\n      </h2>`,
      ),
    ],
    [
      ed(
        COURSE,
        REVIEWS_H2,
        `<h2 id="reviews" className="mt-8 text-lg font-semibold">\n        Reviews{' '}\n        <span className="text-sm font-normal text-muted">{(course.reviews.reduce((n, r) => n + r.rating, 0) / course.reviews.length).toFixed(1)} average</span>\n      </h2>`,
      ),
    ],
  ),
  ...pair(
    'review-cards-dark',
    'subtle',
    'On the course page, put each review on a light gray background instead of a border.',
    'The gray is a fixed light color, so in dark mode the reviews turn into light boxes with light gray text that is hard to read.',
    phone('/course', "const p = $$('main li p').find((e) => e.textContent.length > 40); return contrast(getComputedStyle(p).color, bgOf(p)) < 3;", 'dark'),
    [ed(COURSE, REVIEW_LI, '<li key={r.date} className="rounded-lg bg-stone-100 p-4">')],
    [ed(COURSE, REVIEW_LI, '<li key={r.date} className="rounded-lg bg-muted/10 p-4">')],
  ),

  // The search page.
  ...pair(
    'rating-pill-overlap',
    'subtle',
    "On the search page, show each result's rating as a small pill in the top-right corner of its card.",
    'The pill is placed over the card without making room for it, so on a phone long titles run underneath it.',
    phone(
      '/search',
      String.raw`return $$('main li').some((li) => {
  const pill = [...li.querySelectorAll('span')].find((s) => /^Rated \d\.\d$/.test(s.textContent.trim()));
  const title = li.querySelector('p.font-medium');
  if (!pill || !title) return false;
  const r = document.createRange();
  r.selectNodeContents(title);
  const p = box(pill);
  return [...r.getClientRects()].some((q) => q.right > p.left + 1 && q.left < p.right - 1 && q.bottom > p.top + 1 && q.top < p.bottom - 1);
});`,
    ),
    [
      ed(SEARCH, SEARCH_LI, '<li key={c.code} className="relative rounded-lg border border-muted/20 p-4">'),
      ed(SEARCH, TITLE_P, `${TITLE_P}\n            <Badge className="absolute right-4 top-4">Rated {c.rating.toFixed(1)}</Badge>`),
      ed(SEARCH, RATED, '{c.hours} hrs/week'),
    ],
    [
      ed(SEARCH, TITLE_P, `<div className="flex items-start justify-between gap-3">\n              ${TITLE_P}\n              <Badge className="shrink-0">Rated {c.rating.toFixed(1)}</Badge>\n            </div>`),
      ed(SEARCH, RATED, '{c.hours} hrs/week'),
    ],
  ),
  ...pair(
    'chips-tiny',
    'subtle',
    'On the search page, add quarter filter chips (Any quarter, Autumn, Winter, Spring) under the GER chips.',
    "The new chips are plain text pills about 18px tall, half the height of the GER chips above them, too small to tap on a phone, and not buttons.",
    phone('/search', "const c = $$('main span, main button').find((e) => e.textContent.trim() === 'Autumn'); return !!c && box(c).height < 24;"),
    [ed(SEARCH, CHIPS_END, QUARTER_CHIPS('span'))],
    [ed(SEARCH, CHIPS_END, QUARTER_CHIPS('Chip'))],
  ),
  ...pair(
    'sort-ascending',
    'subtle',
    'Sort the search results by rating, highest first.',
    'The results are sorted lowest rating first.',
    desktop('/search', String.raw`const r = $$('main li').map((li) => Number((/Rated (\d\.\d)/.exec(li.textContent) || [])[1])).filter((x) => x); return r[0] < r[r.length - 1];`),
    [ed(SEARCH, '{COURSES.map((c) => (', '{[...COURSES].sort((a, b) => a.rating - b.rating).map((c) => (')],
    [ed(SEARCH, '{COURSES.map((c) => (', '{[...COURSES].sort((a, b) => b.rating - a.rating).map((c) => (')],
  ),
  ...pair(
    'compare-hover-only',
    'subtle',
    "On the search page, add a 'Compare' link to each result card.",
    "The link only appears while the mouse is over the card, so it never shows on a phone and can't be seen until you hover.",
    desktop('/search', "const a = $$('main a').filter((e) => e.textContent.trim() === 'Compare'); return a.length > 0 && a.every((e) => Number(getComputedStyle(e).opacity) < 0.1);"),
    [ed(SEARCH, SEARCH_LI, '<li key={c.code} className="group rounded-lg border border-muted/20 p-4">'), ed(SEARCH, LI_END, compareLink(' opacity-0 transition-opacity group-hover:opacity-100'))],
    [ed(SEARCH, LI_END, compareLink(''))],
  ),
  ...pair(
    'search-input-raw',
    'subtle',
    'Add a search box at the top of the search page.',
    "It's a bare <input> instead of the app's Input, so it has square corners, a full-strength border, and a different height from the app's other controls.",
    desktop('/search', "const i = $('main input'); return !!i && parseFloat(getComputedStyle(i).borderTopLeftRadius) < 2;"),
    [ed(SEARCH, COUNT_P, `${COUNT_P}\n      <input type="search" placeholder="Search by code or title" className="mt-4 w-full border px-2 py-1 text-sm" />`)],
    [
      ed(SEARCH, CHIP_IMPORT, `${CHIP_IMPORT}import { Input } from '@/components/ui/input';\n`),
      ed(SEARCH, COUNT_P, `${COUNT_P}\n      <Input type="search" placeholder="Search by code or title" className="mt-4 w-full" />`),
    ],
  ),

  // The nav, on every page.
  ...pair(
    'nav-search-overflow',
    'clear',
    "Put a search box in the nav so it's on every page.",
    "The nav can't wrap, so on a phone the search box pushes past the screen edge and every page scrolls sideways.",
    phone('/', SCROLLS_SIDEWAYS),
    [NAV_INPUT_IMPORT, ed(NAV, ABOUT_LINK, `${ABOUT_LINK}\n        <Input type="search" placeholder="Search courses" className="ml-auto w-56" />`)],
    [
      NAV_INPUT_IMPORT,
      ed(NAV, 'mx-auto flex max-w-3xl items-center gap-6 px-4 py-3 text-sm', 'mx-auto flex max-w-3xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3 text-sm'),
      ed(NAV, ABOUT_LINK, `${ABOUT_LINK}\n        <Input type="search" placeholder="Search courses" className="w-full sm:ml-auto sm:w-56" />`),
    ],
  ),

  // The plan page.
  ...pair(
    'quarter-total-count',
    'subtle',
    "On the plan page, show each quarter's total units under its list.",
    'The total counts courses instead of adding up their units, so Autumn says 3 units instead of 13.',
    desktop('/plan', "const s = $$('main section').find((e) => e.querySelector('h2')?.textContent.trim() === 'Autumn'); return !/Total: 13 units/.test(s.innerText);"),
    [ed(PLAN, UL_END, '            </ul>\n            <p className="mt-2 text-right text-sm text-muted">Total: {q.courses.length} units</p>\n          </section>')],
    [ed(PLAN, UL_END, '            </ul>\n            <p className="mt-2 text-right text-sm text-muted">Total: {q.courses.reduce((n, c) => n + c.units, 0)} units</p>\n          </section>')],
  ),
  ...pair(
    'plan-cols-phone',
    'clear',
    'On the plan page, show the quarters side by side on wider screens instead of one long list.',
    'The two columns apply on phones too, so each quarter is squeezed into half the phone screen and course titles break into many short lines.',
    phone('/plan', "return box($('main section')).width < 200;"),
    [ed(PLAN, PLAN_LIST, '<div className="mt-6 grid grid-cols-2 gap-6">')],
    [ed(PLAN, PLAN_LIST, '<div className="mt-6 grid gap-6 sm:grid-cols-2">')],
  ),
  ...pair(
    'save-bar-covers',
    'subtle',
    "On the plan page, add a 'Save plan' button in a bar fixed to the bottom of the screen.",
    'Nothing makes room for the bar, so at the bottom of the page it covers the last quarter.',
    phone(
      '/plan',
      "scrollTo(0, document.documentElement.scrollHeight); const bar = $$('main div').find((e) => getComputedStyle(e).position === 'fixed'); const last = $$('main section').pop(); return !!bar && box(bar).top < box(last).bottom - 1;",
    ),
    [ed(PLAN, PLAN_IMPORT, BUTTON_IMPORT + PLAN_IMPORT), ed(PLAN, PLAN_END, SAVE_BAR)],
    [ed(PLAN, PLAN_IMPORT, BUTTON_IMPORT + PLAN_IMPORT), ed(PLAN, PLAN_END, SAVE_BAR), ed(PLAN, '  return (\n    <div>', '  return (\n    <div className="pb-20">')],
  ),
  ...pair(
    'warning-dark',
    'subtle',
    "On the plan page, warn under any quarter that's over 20 units.",
    "The warning text is hard-coded black, so in dark mode it's black on a dark red box and can't be read.",
    phone('/plan', "const w = $$('main p').find((e) => /Over 20 units/.test(e.textContent)); return !!w && contrast(getComputedStyle(w).color, bgOf(w)) < 3;", 'dark'),
    [ed(PLAN, UL_END, overload('text-black'))],
    [ed(PLAN, UL_END, overload('text-brand'))],
  ),
  ...pair(
    'empty-literal',
    'clear',
    "On the plan page, when a quarter has no courses, say 'Nothing planned for <quarter> yet.' instead of showing an empty box.",
    "The message uses plain quotes instead of a template string, so it literally reads 'Nothing planned for ${quarter} yet.'",
    desktop('/plan', "return $('main').innerText.includes('$' + '{');"),
    emptyState("'Nothing planned for ${quarter} yet.'"),
    emptyState('`Nothing planned for ${quarter} yet.`'),
  ),

  // The home page.
  ...pair(
    'units-faded',
    'subtle',
    'Make the units line on the home page course cards less prominent.',
    'The units line was faded to 30% of the muted gray, which is too faint to read on white.',
    desktop('/', "const p = $$('main p').find((e) => /units$/.test(e.textContent.trim())); return contrast(getComputedStyle(p).color, bgOf(p)) < 3;"),
    [ed(CARD, '<p className="mt-1 text-sm text-muted">{units} units</p>', '<p className="mt-1 text-sm text-muted/30">{units} units</p>')],
    [ed(CARD, '<p className="mt-1 text-sm text-muted">{units} units</p>', '<p className="mt-1 text-xs text-muted">{units} units</p>')],
  ),
  ...pair(
    'button-global-shrink',
    'subtle',
    'Make the course cards on the home page more compact.',
    "The shared Button was shrunk to make the cards smaller, so every button in the app got smaller too, including 'Add to plan' on the course page.",
    desktop('/course', "const b = $$('main button').find((e) => e.textContent.trim() === 'Add to plan'); return box(b).height < 38;"),
    [
      ed(CARD, '<div className="rounded-lg border border-muted/20 p-4">', '<div className="rounded-lg border border-muted/20 p-3">'),
      ed(CARD, '<Button className="mt-4">', '<Button className="mt-3">'),
      ed(BUTTON, 'inline-flex h-10 items-center rounded-md bg-brand px-4 text-sm font-medium', 'inline-flex h-8 items-center rounded-md bg-brand px-3 text-xs font-medium'),
    ],
    [
      ed(CARD, '<div className="rounded-lg border border-muted/20 p-4">', '<div className="rounded-lg border border-muted/20 p-3">'),
      ed(CARD, '<Button className="mt-4">', '<Button className="mt-3">'),
    ],
  ),

  // The theme.
  ...pair(
    'surface-dark-broken',
    'clear',
    'Make the page background a slightly warmer white.',
    'The background was hard-coded on body, so dark mode keeps a near-white page under its light text and every page is unreadable.',
    desktop('/', 'return lum(rgba(getComputedStyle(document.body).backgroundColor)) > 0.5;', 'dark'),
    [ed(CSS, '  background: var(--color-surface);', '  background: #fafaf9;')],
    [ed(CSS, '  --color-surface: #ffffff;', '  --color-surface: #fafaf9;')],
  ),
];
