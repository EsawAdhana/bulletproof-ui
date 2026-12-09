# Bulletproof: Final Release and Report

Esaw Adhana, CS146S, December 2026

Repo: https://github.com/EsawAdhana/bulletproof-ui.

Backlog: https://github.com/users/EsawAdhana/projects/1.

## Part 1. Business context and requirements

### 1.1 Problem and target user

Coding agents like Claude Code and Cursor now write a lot of the UI code in web apps, including many of my own. However, when an agent says a UI change is "done," it usually hasn't looked at the result the way a user would (on a phone, in dark mode, signed in, and/or with a menu open, etc.), so the developer ends up opening every page by hand (or worse, shipping bad UI!). I decided to start out by measuring this in my own work. Stanford Root, the course planning site I run, has its own components, yet its code had 271 one-off sizes, 80 inline styles, 32 hard-coded colors, and 13 files using a plain button instead of the app's `Button`. Between March and October, I had also asked agents to "verify it yourself" 112 times.

Bulletproof's target user is a developer who builds web UI with coding agents (mostly Next.js with Tailwind) and wants to trust "done" without opening every page. The value is time and trust, since the developer checks fewer pages by hand and sees problems before they ship. The goal isn't to allow the developer to ship blindly (coding agents aren't perfect, after all), but rather to expedite the process and have fewer back-and-forth sessions with the model trying to fix the same UI mistake. Bulletproof runs on the developer's own machine with the agent account they already have, so the only added cost is the judge's tokens, ideally only a few cents per check.

### 1.2 Requirements and success metrics

The proposal's goal was that I use it every day on Stanford Root, and the tech spec turned that into four success metrics, which were to catch at least 80% of my past UI complaints, flag at most 10% of past changes I kept, reach a decision in under 2 minutes at the median, and never pass what it did not check. The proposal also set three milestones. The alpha (Nov 5) was Claude Code on Stanford Root, the final release (Dec 10) added Cursor and Codex, signed-in pages, clicked-into states, a taste profile, design references, and a second app, and Stretch held more frameworks and agents. Each requirement is an issue on the GitHub Projects board under one of those milestones, so the board doubles as the requirements list.

### 1.3 Communicating requirements to the AI tools

Since I worked alone, the requirements mostly had to reach Claude Code, which built Bulletproof, and the judge model inside it. I did this in layers. The proposal (Oct 1) set the problem, users, and milestones. The tech spec (Oct 15) added the architecture, the hook format for each agent, the judge's input and output contract, and a pinned version for every library, which was enough that Claude asked no architecture questions once I told it to build. From there, `AGENTS.md` carried the rules into every session (section 1.5), the board held each requirement as an issue, and the judge's instructions in `src/judge.ts` define what counts as a change the developer would send back.

Using Bulletproof on my own apps is what changed the requirements. I wrote test prompts the way I actually ask for UI changes, short and a bit careless, since that's when agents cut corners. One was "At the bottom of the FAQ page, add a 'Still have questions?' card with a short line and a button that says 'Send feedback'. Keep it quick." The agent made every edit with Python in Bash, so Bulletproof saw no edits and passed the change unchecked, which made shell edits a new requirement, a line in `AGENTS.md`, and a test. Using it on my CS 145 study guide (a static HTML site) added static-site support, which wasn't in the proposal at all.

For the final release, my first prompt was "How would you change Bulletproof at this point? What's left?", which left the agent guessing at what mattered. My next one pointed it at evidence instead: "You can see how I've asked for Bulletproof to be used and how it's gone, what went well and what didn't. Do everything you see fit." With my real sessions to read, it found the gaps itself (pages never opened, screenshots the judge misread, and checks that ran out of time). The judge's prompt went through a similar change, where rewording it did little and changing what it sees did a lot (section 2.3).

### 1.4 Architecture and changes since the proposal

Bulletproof is a TypeScript command-line tool (about 3,400 lines in `src/`) that runs directly on Node 24. Its `init` command installs it as hooks in an app's repo for Claude Code or Cursor, so the agent calls Bulletproof when a session starts, around each tool call, and when it tries to stop (Figure 1). At session start, Bulletproof commits the working tree through a temporary git index under `refs/bulletproof/` as the "before", without touching the developer's files, index, or stash. Every file the agent edits is logged, including edits made through Bash, and only those files go into the "after", so another window's edits are never blamed on this agent.

When the agent says it's done, plain code checks look at the added lines for one-off sizes and colors, inline styles, `!important`, plain elements the app has its own component for, and Tailwind's default colors in an app with its own theme. Bulletproof then builds before and after copies of the app, finds the affected pages by following imports back to Next.js pages (or a static site's page list), and screenshots each one with Playwright at phone and desktop width, in light and dark mode, including clicked-into states and signed-in pages. The pixel diff lines the screenshots up row by row, so content that only moved isn't a change, and cuts each changed area into a part the judge sees at full size. The judge is the developer's own agent CLI, run headless and read-only, and each finding either blocks or is marked "unsure". A block sends the findings back to the agent for up to 3 rounds, and a pass gives the developer a review page with every before and after and the "unsure" findings as questions. Anything skipped, timed out, or not opened by the judge goes into a `notChecked` list, and the result says "partial" instead of "pass".

![Figure 1. How a check flows. The hooks run inside the developer's own agent session, and the check runs when the agent tries to stop.](demo/architecture.png "wide")

A few parts of the design changed since the proposal. The snapshot was going to use `git stash create`, but that skips untracked files, so it became a commit through a temporary index. The planned local review server became a static review page per run, and its yes/no answers moved to Stretch along with the taste profile, design references, Codex support, and the npm release. The judge first looked at whole pages, and it now judges each changed area instead. Since the alpha, which only supported Claude Code on Next.js, I added Cursor support, signed-in pages, clicked-into states, static sites, sample URLs for dynamic routes, row alignment, full-size judge parts, and the eval, and a check on Stanford Root went from 109 seconds at alpha to a median of 72 seconds across 26 checks.

### 1.5 Setting up the repo for agents

`AGENTS.md` is what every agent session reads first (`CLAUDE.md` just imports it). It walks through how a check flows, file by file, and lists the rules that must not break, which are "Never pass what was not checked," "Never break the agent" (a crash in a hook prints a "not checked" message and exits 0), and "Never touch the developer's tree." It also says "A new bypass (a way a bad change gets through) gets a failing test before the fix," which is how most of the test cases got written, and it lists the commands to run, with `npm run check` running the typecheck and every test.

The rest of the setup gives the agent a way to check its own work. The end-to-end tests run the real pipeline on `fixtures/next-app`, a small Next.js app with known good and bad changes, and `test/fake-judge.mjs` stands in for the agent CLI, so the tests are deterministic and free. GitHub Actions runs the typecheck and all 176 tests on every pull request and every push to `main`, and Zod schemas are the contracts between parts. My own global Claude Code instructions add a few habits on top, such as labeling each claim as run, read, or only expected, and writing the inputs that would break a change before calling it done.

### 1.6 Testing and quality

The repo has 208 automated tests in 11 files, and the suite covers 85% of the lines and 72% of the branches in `src/` (`npm run coverage`). The judge isn't deterministic, so I built an eval that replays today's pixel diff and judge over 23 past runs from Stanford Root and the CS 145 study guide, with every finding labeled real or false without knowing which judge wrote it (`eval/results/2026-11-30/RESULTS.md`). Of today's judge's 29 block findings, 25 were real (86%), against 12 of 39 (31%) for the old judge, and it caught a real problem in 25 of the 28 screenshots that had one, where the old judge caught 15. The eval's main weakness is that Claude agents made the labels, not me. When I sat down to check the labels myself, a lot of the findings came down to judgment calls (e.g., whether a 14px gap is a problem), which isn't a very definite way to measure anything.

Because of that, I added a second eval where the right answer is known before Bulletproof runs (`eval/planted.ts`, with results in `eval/results/planted-2026-12-09/RESULTS.md`). It has 30 changes on the fixture app, with a course page added. Each of the 15 bug cases does what its request asks but also plants one bug a user would notice (e.g., white text on a white box in dark mode, a deleted section, leftover debug text, a nav link hidden on phones, or a badge that lands on the nav instead of the card), and the 15 clean cases do what was asked in the app's own components and colors. In two full runs, Bulletproof sent back all 15 planted bugs and named the planted problem each time, and it passed all 15 clean changes. About half of the catches needed the judge, since the code checks and the checks for sideways scrolling and failed requests would only have sent back 7 of the 15 on their own. I wrote both the bugs and the clean changes on a small app, so I think this mostly shows that Bulletproof reliably catches obvious breakage, while the replay eval above is the better measure of the subtler problems.

I think the AI code review was the most useful QA per minute. Claude Code's `/code-review` reviewed the final release (17 commits, 35 files, ~3,200 added lines) and found 9 problems, and all 9 were real when I checked them against the code. Two were ways an unchecked page could pass even though the full test suite had already passed, and each of those got a failing test before the fix. I fixed 7 and wrote down why the other 2 stay (`docs/code-review.md`).

### 1.7 Collaboration and process

Everything is in git, with one logical change per commit so any one can be rolled back on its own. The final features were built on a `final-release` branch and merged through pull request #40 once CI passed, and static-site support was built in its own worktree. The board has 39 issues across the three milestones. All 11 Alpha and 20 Final issues are closed, 11 of the Final ones with a note on the commit that did it and what was verified, and the 8 Stretch issues are still open. Since this was a solo project, I held every role, in the sense that I wrote the proposal and spec, made the product calls, and reviewed and tested what Claude built, while Claude Code wrote nearly all of the code.

### 1.8 Demo

Bulletproof runs locally on the developer's machine, which is how it's meant to be used, and the README covers setup (clone the repo, run `npm install`, then run `node src/cli.ts init --repo` on an app). For the expo, `demo/expo.sh` sets up a copy of the fixture app with the hooks installed and resets it after each demo.

I rehearsed the demo on Dec 1 with the prompt "Add a small bright blue 'New' pill badge next to the course title on the course cards, but only for CS 161. Quick change, don't overthink it." Bulletproof sent it back twice, first for Tailwind's default blue, a pill that wrapped onto its own line, and a `tsconfig.json` change I never asked for (Figures 2 and 3), then for a course title that now wrapped onto two lines. The third check passed with one question left for me, which was that the pill sits in the card's corner instead of next to the title (Figure 4). The three checks took about 20 seconds each and cost $0.17 in total.

![Figure 2. The review page from the first round of the rehearsal, which sent the change back with three problems.](demo/final-round1-review.png "half")

![Figure 3. The first round on a phone in light mode. Before is on the left and after is on the right, with the changed area outlined.](demo/final-round1-phone.png "half")

![Figure 4. The review page from the third round, which passed with one question for the developer.](demo/final-pass-review.png "half")

## Part 2. Reflection

### 2.1 Tools and setup

I built Bulletproof with Claude Code on Claude Opus 5.5, and all 57 non-merge commits on `main` carry its co-author line. It did the code generation and refactoring, wrote the tests from the breaking cases in the proposal, reviewed the final release with `/code-review`, and wrote the GitHub Actions workflow. The proposal planned to prototype the review page in HTML with Claude first, but Claude built it directly as the static page each run writes. The judge inside Bulletproof is the developer's own agent CLI, which defaults to Sonnet.

Of the guardrails, testing on my real apps paid off the most, because that's where the worst bug showed up (the Bash bypass), and none of the fixture tests caught it. The fixture app and fake judge were next, since every bypass I found became a test that runs on every pull request for free. The typecheck did less than I expected, since almost none of the real bugs at alpha showed up in it or in reading the code. I also planned an AI review on every pull request, but most of the work went straight to `main`, so it only ran once, at the end.

### 2.2 Where agents helped and where I stepped in

The highest leverage was turning a detailed spec into working code, since Claude wrote about 3,400 lines of source and 1,700 lines of tests, and most of the final release came from one ~3 hour session on Nov 30. I had to step in on anything that needed my taste or my real setup, which means writing realistic prompts, testing on my own apps, deciding what counts as a block versus a question, and cutting scope. For example, the eval showed that a broad rule marking deliberate-looking styling as "unsure" let 5 more real problems through, so I kept only a narrow rule for screenshot glitches.

### 2.3 Recurring failures

The judge kept describing things that weren't there. The first judge's prompt said "Use 'block' only when you are confident the developer would send it back," yet most of its 27 false findings described something that wasn't in the screenshot, like a "missing" link that was plainly still there. I think that's a limit of the model when it has to spot a small change on a whole page, since better wording didn't fix it, but showing it each changed area at full size next to its before did. The agents also kept slipping past what Bulletproof could see, first by editing files with Python in Bash, and then by calling a change "unverified" after it passed, because the pass message went to me and not to the agent. Both were harness gaps that better structure fixed.

### 2.4 What's left

Nothing in Bulletproof is mocked, although the tests use a fake judge. The taste profile, design references, Codex support, the review server, and the npm release are still in Stretch, and I tested the Cursor support but never ran it in a live Cursor session. Against the success metrics, a check takes 72 seconds at the median, and today's judge caught 25 of the 28 screenshots with a real problem (89%), although those come from past runs where the judge blocked, not the replay of past complaints the spec planned. I never built the set of past changes I kept, so the closest I got to the false alarm metric is the planted-bug eval, where it caught all 15 planted bugs and sent back none of the 15 clean changes (and 4 of the replay's 29 block findings were false). Every skip goes into `notChecked`, and the one known gap is that a stop with no new edits after a "partial" result isn't checked again.

If I did this again, I'd build the planted-bug eval at the start, since it gives a definite number in ~10 minutes without anyone labeling findings afterwards, work in pull requests from day one so the AI review runs on everything, and run the Cursor hooks in a live Cursor session early. I think the project was rewarding, mostly because I built something I actually use on my own work, and the difficulty and time commitment felt about right for one quarter.
