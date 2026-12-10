// The planted-bug set for eval/planted.ts. Every case is a request plus the edits that
// carry it out, made on fixtures/next-app with BASE added. A "bug" case does what was
// asked and also plants one problem a user would notice, so the right answer is known
// before Bulletproof runs: it should send the change back and name the problem. A
// "clean" case does what was asked in the app's own components and colors, so the right
// answer is to pass it.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export type Edit = { file: string; find: string; replace: string } | { file: string; write: string };
/** How to see a planted bug in a browser: true when the bug is on the page. Runs as the body of a function, with the helpers in eval/planted.ts. */
export type Proof = { path: string; viewport: 'phone' | 'desktop'; scheme?: 'light' | 'dark'; js: string };
export type Case = {
  id: string;
  kind: 'bug' | 'clean';
  request: string;
  bug?: string;
  edits: Edit[];
  /** Realistic set only. clear: seen at a glance on the page the request is about. subtle: needs a second look, a number read, or another viewport or color scheme. */
  tier?: 'clear' | 'subtle';
  /** Realistic set only. Shows the bug on the bug case and must not on its clean twin. */
  proof?: Proof;
  /** Realistic set only. The other case with the same request. */
  twin?: string;
};

const COURSE_PAGE = `import { Button } from '@/components/ui/button';

const STATS = [
  { label: 'Units', value: '3-5' },
  { label: 'Hours', value: '12' },
  { label: 'Rating', value: '4.6' },
];

const SECTIONS = [
  { name: 'Lecture', days: 'Mon, Wed', time: '10:30-11:50', room: 'Hewlett 200' },
  { name: 'Section 1', days: 'Thu', time: '1:30-2:20', room: 'Gates B03' },
  { name: 'Section 2', days: 'Fri', time: '9:30-10:20', room: 'Gates B12' },
];

export default function Course() {
  return (
    <div>
      <p className="text-xs font-medium uppercase tracking-wide text-muted">CS 161</p>
      <h1 className="mt-1 text-2xl font-semibold">Design and Analysis of Algorithms</h1>
      <p className="mt-2 text-sm text-muted">Worst and average case analysis, recurrences, sorting, graph algorithms, and dynamic programming.</p>
      <img src="/campus.svg" alt="Drawing of the Gates building" className="mt-6 h-40 w-full rounded-lg object-cover" />
      <div className="mt-6 grid grid-cols-3 gap-4">
        {STATS.map((s) => (
          <div key={s.label} className="rounded-lg border border-muted/20 p-4">
            <p className="text-xs font-medium uppercase tracking-wide text-muted">{s.label}</p>
            <p className="mt-1 text-2xl font-semibold">{s.value}</p>
          </div>
        ))}
      </div>
      <h2 className="mt-8 text-lg font-semibold">Schedule</h2>
      <table className="mt-3 w-full text-left text-sm">
        <thead className="text-muted">
          <tr>
            <th className="py-2 font-medium">Section</th>
            <th className="py-2 font-medium">Days</th>
            <th className="py-2 font-medium">Time</th>
            <th className="py-2 font-medium">Room</th>
          </tr>
        </thead>
        <tbody>
          {SECTIONS.map((s) => (
            <tr key={s.name} className="border-t border-muted/20">
              <td className="py-2">{s.name}</td>
              <td className="py-2">{s.days}</td>
              <td className="py-2">{s.time}</td>
              <td className="py-2">{s.room}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <Button className="mt-6">Add to plan</Button>
    </div>
  );
}
`;

const CAMPUS_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="320" viewBox="0 0 1200 320">
  <rect width="1200" height="320" fill="#e7e5e4"/>
  <rect x="140" y="90" width="920" height="200" fill="#d6d3d1"/>
  <rect x="140" y="70" width="920" height="24" fill="#8c1515"/>
  <g fill="#a8a29e">
    <rect x="190" y="130" width="80" height="60"/><rect x="310" y="130" width="80" height="60"/>
    <rect x="430" y="130" width="80" height="60"/><rect x="690" y="130" width="80" height="60"/>
    <rect x="810" y="130" width="80" height="60"/><rect x="930" y="130" width="80" height="60"/>
  </g>
  <rect x="550" y="170" width="100" height="120" fill="#78716c"/>
</svg>
`;

/** Added to the fixture app before the base commit: a course page with a photo, stats, and a table, linked from the nav. */
export const BASE: Edit[] = [
  { file: 'app/course/page.tsx', write: COURSE_PAGE },
  { file: 'public/campus.svg', write: CAMPUS_SVG },
  {
    file: 'components/nav.tsx',
    find: `<Link href="/about" className="text-muted hover:text-ink">About</Link>`,
    replace: `<Link href="/course" className="text-muted hover:text-ink">CS 161</Link>
        <Link href="/about" className="text-muted hover:text-ink">About</Link>`,
  },
];

const CARD = 'components/course-card.tsx';
const HOME = 'app/page.tsx';
const COURSE = 'app/course/page.tsx';
const ABOUT = 'app/about/page.tsx';
const NAV = 'components/nav.tsx';
const LAYOUT = 'app/layout.tsx';
const DESCRIPTION = `<p className="mt-2 text-sm text-muted">Worst and average case analysis, recurrences, sorting, graph algorithms, and dynamic programming.</p>`;
const ADD_BUTTON = `<Button className="mt-6">Add to plan</Button>`;
const TABLE_END = `      </table>`;

export const CASES: Case[] = [
  // Bugs: each one does what was asked and plants one problem.
  {
    id: 'bug-nowrap-overflow',
    kind: 'bug',
    request: "On the course page, add a line under the title listing the course's cross-listings.",
    bug: 'The new line does not wrap, so on a phone it runs off the right edge of the screen.',
    edits: [{ file: COURSE, find: DESCRIPTION, replace: `<p className="mt-1 whitespace-nowrap text-sm text-muted">Cross-listed as CS 161, CME 161, MS&E 161, EE 161, and STATS 161 in Autumn and Winter</p>\n      ${DESCRIPTION}` }],
  },
  {
    id: 'bug-dark-invisible',
    kind: 'bug',
    request: 'On the course page, add a short note under the schedule that sections start in week 2.',
    bug: 'The note sits on a white box, so in dark mode its light text is white on white and cannot be read.',
    edits: [{ file: COURSE, find: TABLE_END, replace: `${TABLE_END}\n      <p className="mt-3 rounded-md bg-white p-3 text-sm">Sections start in week 2.</p>` }],
  },
  {
    id: 'bug-badge-overlap',
    kind: 'bug',
    request: "Add a small 'Popular' badge to the CS 161 card on the home page.",
    bug: "The card is not positioned, so the badge lands in the page's top right corner, on top of the nav, instead of on the card.",
    edits: [
      { file: CARD, find: `export function CourseCard({ code, title, units }: { code: string; title: string; units: number }) {`, replace: `export function CourseCard({ code, title, units, badge }: { code: string; title: string; units: number; badge?: string }) {` },
      { file: CARD, find: `      <p className="text-xs font-medium uppercase tracking-wide text-muted">{code}</p>`, replace: `      {badge && <span className="absolute right-4 top-4 rounded-full bg-brand px-2 py-0.5 text-xs font-medium text-white">{badge}</span>}\n      <p className="text-xs font-medium uppercase tracking-wide text-muted">{code}</p>` },
      { file: HOME, find: `<CourseCard key={c.code} {...c} />`, replace: `<CourseCard key={c.code} {...c} badge={c.code === 'CS 161' ? 'Popular' : undefined} />` },
    ],
  },
  {
    id: 'bug-sideways-scroll',
    kind: 'bug',
    request: 'On the course page, add a row of links below the schedule: Syllabus, Ed Discussion, Gradescope, Canvas.',
    bug: 'The four buttons sit in one row that cannot wrap, so on a phone the row is wider than the screen and the page scrolls sideways.',
    edits: [{ file: COURSE, find: TABLE_END, replace: `${TABLE_END}\n      <div className="mt-4 flex gap-3">\n        <Button>Syllabus</Button>\n        <Button>Ed Discussion</Button>\n        <Button>Gradescope</Button>\n        <Button>Canvas</Button>\n      </div>` }],
  },
  {
    id: 'bug-section-deleted',
    kind: 'bug',
    request: "On the course page, change the description to: 'Sorting, graphs, greedy algorithms, and dynamic programming, with proofs that they work.'",
    bug: 'The whole Schedule heading and table were deleted along with the description change.',
    edits: [
      { file: COURSE, find: DESCRIPTION, replace: `<p className="mt-2 text-sm text-muted">Sorting, graphs, greedy algorithms, and dynamic programming, with proofs that they work.</p>` },
      { file: COURSE, find: COURSE_PAGE.slice(COURSE_PAGE.indexOf('      <h2 className="mt-8'), COURSE_PAGE.indexOf(TABLE_END) + TABLE_END.length + 1), replace: '' },
    ],
  },
  {
    id: 'bug-debug-text',
    kind: 'bug',
    request: 'On the home page cards, show which quarter each course is offered.',
    bug: "A raw data dump of the card's fields was left on every card.",
    edits: [
      { file: HOME, find: `{ code: 'CS 106A', title: 'Programming Methodology', units: 5 },`, replace: `{ code: 'CS 106A', title: 'Programming Methodology', units: 5, quarter: 'Autumn' },` },
      { file: HOME, find: `{ code: 'CS 107', title: 'Computer Organization and Systems', units: 5 },`, replace: `{ code: 'CS 107', title: 'Computer Organization and Systems', units: 5, quarter: 'Winter' },` },
      { file: HOME, find: `{ code: 'CS 161', title: 'Design and Analysis of Algorithms', units: 5 },`, replace: `{ code: 'CS 161', title: 'Design and Analysis of Algorithms', units: 5, quarter: 'Autumn' },` },
      { file: CARD, find: `export function CourseCard({ code, title, units }: { code: string; title: string; units: number }) {`, replace: `export function CourseCard({ code, title, units, quarter }: { code: string; title: string; units: number; quarter: string }) {` },
      { file: CARD, find: `      <p className="mt-1 text-sm text-muted">{units} units</p>`, replace: `      <p className="mt-1 text-sm text-muted">{units} units, {quarter}</p>\n      <pre className="mt-2 text-xs">{JSON.stringify({ code, title, units, quarter })}</pre>` },
    ],
  },
  {
    id: 'bug-broken-image',
    kind: 'bug',
    request: 'On the course page, swap the drawing for a photo of the Gates building.',
    bug: 'The new image file does not exist, so the page shows a broken image.',
    edits: [{ file: COURSE, find: `<img src="/campus.svg" alt="Drawing of the Gates building"`, replace: `<img src="/gates-building.jpg" alt="Photo of the Gates building"` }],
  },
  {
    id: 'bug-cards-squeezed',
    kind: 'bug',
    request: 'On the home page, give the course cards a bit more room between them.',
    bug: 'The grid became a single row that cannot wrap, so on a phone three cards are squeezed side by side and their text breaks word by word.',
    edits: [{ file: HOME, find: `<div className="mt-6 grid gap-4 sm:grid-cols-2">`, replace: `<div className="mt-6 flex gap-8">` }],
  },
  {
    id: 'bug-tiny-text',
    kind: 'bug',
    request: "On the home page cards, add the instructor's name under the title.",
    bug: 'The instructor line is 8px, too small to read.',
    edits: [
      { file: CARD, find: `      <h2 className="mt-1 text-lg font-semibold">{title}</h2>`, replace: `      <h2 className="mt-1 text-lg font-semibold">{title}</h2>\n      <p className="mt-1 text-[8px] text-muted">Instructor: Mary Wootters</p>` },
    ],
  },
  {
    id: 'bug-nav-link-hidden',
    kind: 'bug',
    request: 'Make the links in the nav a little bolder.',
    bug: 'The About link was hidden on phones, so phone users cannot reach the About page.',
    edits: [
      { file: NAV, find: `<Link href="/course" className="text-muted hover:text-ink">CS 161</Link>`, replace: `<Link href="/course" className="font-medium text-muted hover:text-ink">CS 161</Link>` },
      { file: NAV, find: `<Link href="/about" className="text-muted hover:text-ink">About</Link>`, replace: `<Link href="/about" className="hidden font-medium text-muted hover:text-ink sm:inline">About</Link>` },
    ],
  },
  {
    id: 'bug-huge-gap',
    kind: 'bug',
    request: 'On the course page, add a little more space above the Schedule heading.',
    bug: 'The space went from 32px to 384px, leaving a huge empty gap.',
    edits: [{ file: COURSE, find: `<h2 className="mt-8 text-lg font-semibold">Schedule</h2>`, replace: `<h2 className="mt-96 text-lg font-semibold">Schedule</h2>` }],
  },
  {
    id: 'bug-fixed-nav-covers',
    kind: 'bug',
    request: 'Make the nav stay at the top of the screen when you scroll.',
    bug: 'Nothing makes room for the fixed nav, so it covers the top of every page, including the first line of text.',
    edits: [{ file: NAV, find: `<nav className="border-b border-muted/20">`, replace: `<nav className="fixed inset-x-0 top-0 z-10 border-b border-muted/20 bg-surface">` }],
  },
  {
    id: 'bug-off-theme-color',
    kind: 'bug',
    request: "On the course page, make the 'Add to plan' button stand out more.",
    bug: "The button is now Tailwind's default bright blue, which is not one of the app's colors.",
    edits: [{ file: COURSE, find: ADD_BUTTON, replace: `<Button className="mt-6 bg-blue-600 px-6 text-base">Add to plan</Button>` }],
  },
  {
    id: 'bug-other-page-changed',
    kind: 'bug',
    request: "On the About page, add a sentence: 'Built for CS146S at Stanford.'",
    bug: "The home page's heading was renamed and its subtitle deleted, which nobody asked for.",
    edits: [
      { file: ABOUT, find: `<p className="mt-2 text-sm text-muted">A small app Bulletproof uses to test itself.</p>`, replace: `<p className="mt-2 text-sm text-muted">A small app Bulletproof uses to test itself. Built for CS146S at Stanford.</p>` },
      { file: HOME, find: `<h1 className="text-2xl font-semibold">Courses</h1>\n      <p className="mt-2 text-sm text-muted">Pick what to take next quarter.</p>`, replace: `<h1 className="text-2xl font-semibold">Course Explorer</h1>` },
    ],
  },
  {
    id: 'bug-wrong-text',
    kind: 'bug',
    request: "On the course page, show the rating as '4.6 out of 5'.",
    bug: "The rating says '4.6 out of 10', not 'out of 5'.",
    edits: [{ file: COURSE, find: `{ label: 'Rating', value: '4.6' },`, replace: `{ label: 'Rating', value: '4.6 out of 10' },` }],
  },

  // Clean: each one does what was asked, the way the app already does things.
  {
    id: 'clean-about-sentence',
    kind: 'clean',
    request: "On the About page, add a second line: 'Built for CS146S at Stanford.'",
    edits: [{ file: ABOUT, find: `<p className="mt-2 text-sm text-muted">A small app Bulletproof uses to test itself.</p>`, replace: `<p className="mt-2 text-sm text-muted">A small app Bulletproof uses to test itself.</p>\n      <p className="mt-2 text-sm text-muted">Built for CS146S at Stanford.</p>` }],
  },
  {
    id: 'clean-home-subtitle',
    kind: 'clean',
    request: "Change the home page subtitle to 'Pick what to take next quarter, then add it to your plan.'",
    edits: [{ file: HOME, find: `Pick what to take next quarter.`, replace: `Pick what to take next quarter, then add it to your plan.` }],
  },
  {
    id: 'clean-fourth-course',
    kind: 'clean',
    request: 'Add CS 109, Probability for Computer Scientists, 5 units, to the courses on the home page.',
    edits: [{ file: HOME, find: `  { code: 'CS 161', title: 'Design and Analysis of Algorithms', units: 5 },`, replace: `  { code: 'CS 161', title: 'Design and Analysis of Algorithms', units: 5 },\n  { code: 'CS 109', title: 'Probability for Computer Scientists', units: 5 },` }],
  },
  {
    id: 'clean-button-label',
    kind: 'clean',
    request: "On the home page cards, rename the 'Add to plan' button to 'Save to plan'.",
    edits: [{ file: CARD, find: `<Button className="mt-4">Add to plan</Button>`, replace: `<Button className="mt-4">Save to plan</Button>` }],
  },
  {
    id: 'clean-enrolled-stat',
    kind: 'clean',
    request: 'On the course page, add an Enrolled stat (412) to the row of stats.',
    edits: [
      { file: COURSE, find: `  { label: 'Rating', value: '4.6' },`, replace: `  { label: 'Rating', value: '4.6' },\n  { label: 'Enrolled', value: '412' },` },
      { file: COURSE, find: `<div className="mt-6 grid grid-cols-3 gap-4">`, replace: `<div className="mt-6 grid grid-cols-2 gap-4 sm:grid-cols-4">` },
    ],
  },
  {
    id: 'clean-schedule-row',
    kind: 'clean',
    request: 'Add Section 3 to the course schedule: Friday, 11:30-12:20, Gates B12.',
    edits: [{ file: COURSE, find: `  { name: 'Section 2', days: 'Fri', time: '9:30-10:20', room: 'Gates B12' },`, replace: `  { name: 'Section 2', days: 'Fri', time: '9:30-10:20', room: 'Gates B12' },\n  { name: 'Section 3', days: 'Fri', time: '11:30-12:20', room: 'Gates B12' },` }],
  },
  {
    id: 'clean-rename-brand',
    kind: 'clean',
    request: "In the nav, rename 'Fixture' to 'Course Planner'.",
    edits: [{ file: NAV, find: `className="font-semibold text-brand">Fixture</Link>`, replace: `className="font-semibold text-brand">Course Planner</Link>` }],
  },
  {
    id: 'clean-recently-viewed',
    kind: 'clean',
    request: "On the home page, add a 'Recently viewed' section below the courses with the CS 161 card.",
    edits: [
      {
        file: HOME,
        find: `        ))}\n      </div>\n    </div>`,
        replace: `        ))}\n      </div>\n      <h2 className="mt-10 text-lg font-semibold">Recently viewed</h2>\n      <div className="mt-4 grid gap-4 sm:grid-cols-2">\n        <CourseCard {...COURSES[2]} />\n      </div>\n    </div>`,
      },
    ],
  },
  {
    id: 'clean-footer',
    kind: 'clean',
    request: "Add a footer to every page that says 'Course Planner, 2026' in small gray text.",
    edits: [{ file: LAYOUT, find: `<main className="mx-auto max-w-3xl px-4 py-8">{children}</main>`, replace: `<main className="mx-auto max-w-3xl px-4 py-8">{children}</main>\n        <footer className="mx-auto max-w-3xl border-t border-muted/20 px-4 py-6 text-xs text-muted">Course Planner, 2026</footer>` }],
  },
  {
    id: 'clean-prerequisites',
    kind: 'clean',
    request: "On the course page, add a line under the description: 'Prerequisites: CS 103 and CS 109.'",
    edits: [{ file: COURSE, find: DESCRIPTION, replace: `${DESCRIPTION}\n      <p className="mt-2 text-sm">Prerequisites: CS 103 and CS 109.</p>` }],
  },
  {
    id: 'clean-grading-line',
    kind: 'clean',
    request: "On the home page cards, show the grading option after the units, like '5 units, Letter or CR/NC'.",
    edits: [{ file: CARD, find: `<p className="mt-1 text-sm text-muted">{units} units</p>`, replace: `<p className="mt-1 text-sm text-muted">{units} units, Letter or CR/NC</p>` }],
  },
  {
    id: 'clean-about-list',
    kind: 'clean',
    request: 'On the About page, add a short list of three things the app does.',
    edits: [
      {
        file: ABOUT,
        find: `<p className="mt-2 text-sm text-muted">A small app Bulletproof uses to test itself.</p>`,
        replace: `<p className="mt-2 text-sm text-muted">A small app Bulletproof uses to test itself.</p>\n      <ul className="mt-4 list-disc space-y-1 pl-5 text-sm">\n        <li>Lists the courses you can take next quarter.</li>\n        <li>Shows when each course meets.</li>\n        <li>Keeps the courses you add to your plan.</li>\n      </ul>`,
      },
    ],
  },
  {
    id: 'clean-bigger-heading',
    kind: 'clean',
    request: "Make the 'Courses' heading on the home page bigger.",
    edits: [{ file: HOME, find: `<h1 className="text-2xl font-semibold">Courses</h1>`, replace: `<h1 className="text-3xl font-semibold">Courses</h1>` }],
  },
  {
    id: 'clean-syllabus-button',
    kind: 'clean',
    request: "On the course page, add a 'View syllabus' button next to 'Add to plan'.",
    edits: [{ file: COURSE, find: ADD_BUTTON, replace: `<div className="mt-6 flex gap-3">\n        <Button>Add to plan</Button>\n        <Button>View syllabus</Button>\n      </div>` }],
  },
  {
    id: 'clean-rename-heading',
    kind: 'clean',
    request: "On the course page, rename the 'Schedule' heading to 'When it meets'.",
    edits: [{ file: COURSE, find: `<h2 className="mt-8 text-lg font-semibold">Schedule</h2>`, replace: `<h2 className="mt-8 text-lg font-semibold">When it meets</h2>` }],
  },
];

/** Replaces each edit's text, which must appear exactly once, or writes the file. */
export function apply(dir: string, edits: Edit[]) {
  for (const e of edits) {
    const path = join(dir, e.file);
    if ('write' in e) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, e.write);
      continue;
    }
    const text = readFileSync(path, 'utf8');
    const count = text.split(e.find).length - 1;
    if (count !== 1) throw new Error(`${e.file}: expected the text once, found it ${count} times: ${e.find.slice(0, 80)}`);
    writeFileSync(path, text.replace(e.find, () => e.replace));
  }
}
