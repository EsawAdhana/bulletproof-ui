# Bulletproof

Coding agents say "done" on UI changes without looking at the result the way a
user would: on a phone, in dark mode, next to the rest of the app. Bulletproof
hooks into the agent's "done". It screenshots every page the change touches,
before and after, checks the new code against the app's own components and
theme, and asks a judge whether the developer would accept the change. If not,
the agent gets the problems back and keeps working, up to 3 rounds. If so, it
finishes with a link to a review page. Anything Bulletproof could not check is
listed as "not checked", never as passed.

Works with Claude Code and Cursor, on Next.js app-router apps and static
sites (plain HTML, or HTML built from sources by a script).

The CS146S final report is [docs/final-report.md](docs/final-report.md), and
the AI code review of the final release is [docs/code-review.md](docs/code-review.md).

## Alpha demo

A real Claude Code session on [Stanford Root](https://stanfordroot.com). The
request was: "On the course page, add a row of four big stat tiles near the
top: Units, Hours per week, Rating, and Enrolled. Make the numbers large so
they stand out."

The agent said it was done. Bulletproof checked the change in 85 seconds and
sent it back with two problems: a one-off `text-[15px]`, and the "Hours per
week" label wrapping on phones, which pushed the 12 below the 3-5 next to it.

![Review page for the first check: sent back with two problems](docs/demo/1-sent-back.png)
![Phone before and after: the wrapped label](docs/demo/2-phone-sent-back.png)

The agent fixed both. The second check passed in 62 seconds and left three
questions for the developer instead of blocking on them. The judge cost $0.14
for both checks.

![Review page for the second check: passed with three questions](docs/demo/3-passed.png)
![Phone before and after the fix: every label on one line](docs/demo/4-phone-after-fix.png)

Backlog: [GitHub project](https://github.com/users/EsawAdhana/projects/1).
Reflection: [docs/alpha-reflection.md](docs/alpha-reflection.md).

## Try it

Requires Node 24, git, and the agent CLI you already use (`claude`).

```bash
git clone https://github.com/EsawAdhana/bulletproof-ui && cd bulletproof-ui && npm install
node src/cli.ts init --repo /path/to/your/next-app
```

`init` adds the hooks to that repo's `.claude/settings.local.json` (never
committed) and downloads a headless Chromium. Then use Claude Code in that repo
as usual.

For Cursor, add `--agent cursor`. That writes `.cursor/hooks.json` instead, also
kept out of commits, and keeps any hooks already there. Cursor gets the problems
back as a follow-up message. The judge still runs through the `claude` CLI, so
you need it installed and logged in either way.

To check the working tree by hand:

```bash
node src/cli.ts check --repo /path/to/your/next-app --request "what you asked for"
```

It compares against the last check that passed, as long as nothing was committed
since, and otherwise against `HEAD`. `--base <ref>` picks another starting point.

For pages behind a sign-in, sign in once:

```bash
node src/cli.ts login --repo /path/to/your/next-app --path /account
```

It starts the app, opens `/account` in a browser window, and saves the session
when you close the window, in `.git/bulletproof/login.json` (never committed;
delete it to sign out). Every check loads it. A page that still lands on the
sign-in page, because the login is missing or expired, is listed as not
checked, never passed. `--url http://localhost:3000/account` signs in on an app
you already have running instead.

## What it checks

| Check | How | Blocks? |
|---|---|---|
| One-off sizes and colors (`text-[14px]`, `#2563eb`), inline styles, `!important` | Plain code check on the added lines | Yes |
| Tailwind default colors (`bg-blue-500`) in an app with its own theme colors, unless the app already uses that color | Plain code check against the theme | Yes |
| Plain `<button>`, `<input>`... where the app has its own component | Plain code check against `components/ui` | Yes |
| Console errors, failed requests, pages that stop loading | Real browser, new in "after" only | Yes |
| Pages that scroll sideways on a phone | Real browser | Yes |
| A build that fails after the change (static sites with a `buildCommand`) | Runs the build in both copies | Yes |
| Looks wrong, doesn't match the app, not what was asked | Judge on before/after screenshots | When confident |
| Judgment calls | Judge | No, shown as questions |

Screenshots are taken at phone and desktop width, light and dark, with the clock
frozen, from two copies of the app: "before" (the session's start) and "after"
(the start plus only this session's edits, so other windows' work is never
blamed). Each page is shot top to bottom, up to `maxShotHeight` (30,000px by
default). Fixed bars and buttons are drawn once, at the top or the very bottom
of the page, so where the page happened to scroll never moves them. Bulletproof
lines the two pages up row by row, so content that only
moved down is not called a change, and the judge sees every changed area at
full size, in parallel calls. A page that is new in the change is judged whole,
on its own. Anything it could not look at (a page cut short,
more changed areas than `judge.maxParts`, a judge that failed or is logged out)
is listed as not checked, and the check says "partial" instead of "pass".

## How well the judge does

The eval replays today's pixel diff and judge over 23 past runs from Stanford
Root and a CS 145 study guide where the judge had blocked. Every block finding
from either judge was labeled real or false without knowing which one wrote it
([eval/README.md](eval/README.md), with every finding in
[RESULTS.md](eval/results/2026-11-30/RESULTS.md)).

| | Judge at the time | Today's judge |
|---|---|---|
| Findings that were real | 12 of 39 (31%) | 25 of 29 (86%) |
| Screenshots with a real problem it caught | 15 of 28 | 25 of 28 |

Most of the old false findings (21 of 27) described something that was not in
the screenshot: a link that was there, a normal gap, or a fixed bottom bar that a
full-page capture draws halfway down the page. The old judge looked at whole
pages at once; today's sees each changed area at full size. The labels were
made by Claude agents, not by hand, and the 28 screenshots are the ones where
either judge found something real, so a problem both missed is not counted. One
unsure finding per judge is left out.

## Config

Optional, in `bulletproof.config.json` at the repo root or in
`.git/bulletproof/config.json` (what `init` writes):

```json
{
  "routes": { "/[code]": "/CS106A" },
  "mask": [".live-seat-count"],
  "maxRoutes": 6
}
```

`routes` is only needed to pick which URL a dynamic route is checked at. Without
one, Bulletproof uses the first link to that route on a page the check visits
(or the route's parent path, or the home page). If none of those link to it, it
follows their links one step, to one page of each kind (on Stanford Root, the
home page links to a course and the course to its instructors), and lists the
route as not checked if nothing links to it.

Menus, dialogs, filters, and empty or error states only show after a click, so
a page as it loads never shows them. `states` lists them per page, as steps run
after the page loads:

```json
{
  "states": {
    "/": [
      { "name": "menu open", "steps": [{ "click": "#menu" }], "viewports": ["phone"] },
      { "name": "no results", "steps": [{ "fill": "input[type=search]", "value": "zzzz" }, { "press": "Enter" }] },
      { "name": "list failed", "block": ["**/api/courses*"] }
    ]
  }
}
```

Steps are `click`, `hover`, `fill` (with `value`), `press`, `waitFor` and
`wait`, with Playwright selectors. `block` fails the matching requests, for an
error state. Each state is shot like a page whenever its page is checked. A
state the change makes unreachable blocks; one whose steps fail before and after
is listed as not checked.

A static site with no Next.js app directory lists its pages instead, and every
listed page is checked whenever an HTML, script or style file changes. A site
built from sources adds the build, the source files that should trigger a
check, and how it turns on dark mode if it ignores the browser's setting:

```json
{
  "devCommand": ["node", "serve.mjs", "{port}"],
  "pages": ["/index.html", "/about.html"],
  "buildCommand": ["node", "build/build.mjs"],
  "watch": ["build/src/**", "build/css/**"],
  "copyIgnored": ["node_modules", ".env*", "build/node_modules"],
  "darkSelector": "[data-theme=\"dark\"]"
}
```

See `src/config.ts` for every option.

## Develop

See [AGENTS.md](AGENTS.md). `npm run check` runs the typecheck and all tests.
