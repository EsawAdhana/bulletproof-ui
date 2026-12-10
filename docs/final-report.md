# Bulletproof: Final Report

Esaw Adhana, CS146S, December 2026

Repo: https://github.com/EsawAdhana/bulletproof-ui. Backlog: https://github.com/users/EsawAdhana/projects/1.

## Part 1. Business context and requirements

### 1.1 Problem and target user

Coding agents like Claude Code and Cursor now write a lot of the UI code in web apps, including most of mine. When an agent says a UI change is done, though, it usually hasn't looked at the result the way a user would (on a phone, in dark mode, signed in, with a menu open, etc.), so the developer ends up opening every page by hand or shipping the mistake. On Stanford Root, the course planning site I run, I had asked agents to "verify it yourself" 112 times between March and October.

Bulletproof is for a developer who builds web UI with a coding agent (mostly Next.js with Tailwind) and wants to trust "done" without checking every page by hand. When the agent says it's finished, Bulletproof screenshots every page the change touched, before and after, and has a judge model compare them with what the developer asked for. If something is wrong, the agent gets the problems back and keeps working, and if nothing is, the developer gets a review page with every before and after. It runs on the developer's own machine with the agent account they already have, so the only added cost is the judge, which is a few cents per check.

### 1.2 Requirements and success metrics

My proposal set the goal that I'd use Bulletproof every day on Stanford Root, and my tech spec turned that into four success metrics, which were to catch at least 80% of my past UI complaints, send back at most 10% of past changes I kept, reach a decision in under 2 minutes at the median, and never pass anything it didn't check (section 1.6 has the results).

The requirements were split into three milestones. The alpha (Nov 5) was Claude Code on Next.js apps, tested on Stanford Root. The final release (Dec 10) was to add Cursor and Codex support, signed-in pages, clicked-into states like menus and dialogs, a taste profile, design references, and a second app, and Stretch held more frameworks and agents. I made each requirement an issue on the GitHub Projects board under its milestone, so the board is also the requirements list.

### 1.3 Communicating requirements to the AI tools

Since I worked alone, the requirements mostly had to reach Claude Code, which built Bulletproof, and the judge model inside it. The tech spec covered the architecture, the hook format for each agent, what the judge gets and returns, and a pinned version for every library, which was detailed enough that Claude didn't ask any architecture questions once I told it to build. From there, AGENTS.md carried the rules into every session (section 1.5), and each board issue held one requirement.

Most of the requirements that changed came from using Bulletproof on my own apps. I wrote test prompts the way I actually ask for UI changes, short and a bit careless, since that's when agents cut corners. One was "At the bottom of the FAQ page, add a 'Still have questions?' card with a short line and a button that says 'Send feedback'. Keep it quick." The agent made every edit with Python in Bash instead of its edit tool, so Bulletproof saw no edits and passed a real UI change without checking anything. Tracking edits made through Bash became a new requirement, a rule in AGENTS.md, and a test.

My prompts to Claude Code changed in a similar way. For the final release, I first asked "How would you change Bulletproof at this point? What's left?", which left the agent guessing at what mattered. My next prompt pointed it at evidence instead: "You can see how I've asked for Bulletproof to be used and how it's gone, what went well and what didn't. Do everything you see fit." With my real sessions to read, it found the actual gaps on its own (pages that were never opened, screenshots the judge misread, and checks that ran out of time).

The judge's prompt changed the most. The first version showed it one screenshot per page, with before on the left and after on the right, and told it to "Use 'block' only when you are confident the developer would send it back," yet most of its false findings described something that wasn't there, like a "missing" link that was plainly still on the page. Rewording did little, so I changed what the judge sees instead. It now gets each changed area at full size, before and then after, and the prompt says that content that only moved is fine and that a problem no line of the change could have caused is probably a screenshot glitch, which it should mark "unsure". With that, the share of its block findings that were real went from 31% to 86%.

### 1.4 Architecture and changes since the proposal

Bulletproof is a TypeScript command-line tool (about 3,400 lines) that runs on Node 24. Its init command installs it as hooks in an app's repo for Claude Code or Cursor, so the agent calls it when a session starts, after each edit, and when it tries to stop (Figure 1). It saves the app as the "before" at the start of a session, without touching the developer's files, and then records every file the agent edits, including through Bash. Only those files go into the "after", so another window's edits are never blamed on this agent.

When the agent tries to stop, plain code checks look at the added lines for one-off sizes, hard-coded colors, inline styles, and plain elements the app has its own component for. Bulletproof then builds before and after copies of the app, finds the affected pages by following imports back to the app's routes, and screenshots each one on phone and desktop, in light and dark mode, including signed-in pages and opened menus or dialogs. Each changed area goes to the judge, which is the developer's own agent CLI running headless and read-only. A "block" finding sends the problems back to the agent for up to 3 rounds, and a pass writes the review page, with any "unsure" findings as questions for the developer. Anything skipped or timed out goes on a "not checked" list, and the result says "partial" rather than "pass".

![Figure 1. How a check flows. The hooks run inside the developer's own agent session, and the check runs when the agent tries to stop.](demo/architecture.png "wide")

A few parts of the design changed since the proposal. The "before" snapshot was going to use `git stash create`, but that skips new files, so it became a commit made through a separate git index. The planned local review server became a static review page for each check, and the judge went from looking at whole pages to looking at each changed area. Since the alpha, I added Cursor support, signed-in pages, clicked-into states, static HTML sites (after using it on my CS 145 study guide), and the evals. A check on Stanford Root also went from 109 seconds at the alpha to a median of 72 seconds across 26 checks.

### 1.5 Setting up the repo for agents

AGENTS.md is the file every agent session reads first (CLAUDE.md just imports it). It walks through how a check flows, file by file, lists the commands to run, and lists three rules that must never break, which are "Never pass what was not checked," "Never break the agent" (a crash in a hook prints a "not checked" message instead of stopping the agent), and "Never touch the developer's tree." It also says "A new bypass (a way a bad change gets through) gets a failing test before the fix," which is how most of the tests got written. To check its own work, the agent runs `npm run check`, which includes end-to-end tests of the real pipeline on a small Next.js fixture app, with a fake judge standing in for the agent CLI so the tests are deterministic and free. GitHub Actions runs the same check on every pull request and every push to main.

### 1.6 Testing and quality

The repo has 270 automated tests in 11 files, which cover 85% of the lines and 72% of the branches in the source. Tests can't tell me whether the judge is right, though, so I measured that in two ways. First, I replayed 23 past checks from Stanford Root and the CS 145 study guide through today's pipeline and labeled every finding as real or false without knowing which version of the judge wrote it. Today's judge was right on 25 of its 29 block findings (86%), compared with 12 of 39 (31%) for the first one. The weakness is that Claude agents made those labels, not me, and a lot of them came down to judgment calls (e.g., whether a 14px gap is a problem).

Because of that, I built a second eval where the right answer is known up front. I wrote 30 bugs on a small course planner, each modeled on one an agent actually shipped in my own sessions (e.g., a label that wraps on a phone and knocks a row of numbers out of line, or a star that disappears in dark mode), and each has a clean twin that does the same request correctly. In two full runs, Bulletproof sent back all 30 bugs both times, including the 17 I'd marked as subtle, and the judge was the only check that named 26 of them. It also sent back 2 of the 30 twins in the first run and 4 in the second, although three of those six pointed at real problems in twins I'd written (e.g., a "Read more" link that goes nowhere).

Against the success metrics, Bulletproof caught 30 of 30 planted bugs (goal: 80%), wrongly sent back 1 and 2 of 30 clean changes (3% and 7%, against a goal of at most 10%), and took a median of 72 seconds per check on Stanford Root (goal: under 2 minutes). Every skip and timeout goes on the "not checked" list, and the one known gap is that a stop with no new edits after a "partial" result isn't checked again. I never built the sets of past complaints and kept changes the spec planned to measure against, so the planted bugs stand in for them. I also wrote all of the planted bugs myself on one small app, so I don't think 30 of 30 means it never misses, but it does give a definite number.

I think AI code review was the most useful QA per minute. Claude Code's /code-review read the whole final release (17 commits, ~3,200 added lines) and found 9 problems, and all 9 were real when I checked them against the code. Two were ways an unchecked page could pass even though every test had passed, and each got a failing test before the fix. I fixed 7 and wrote down why the other 2 stay.

### 1.7 Collaboration and process

Since this was a solo project, I held every role, in the sense that I wrote the proposal and spec, made the product calls, and reviewed and tested what Claude built, while Claude Code wrote nearly all of the code. Everything is in git with one logical change per commit, so any one can be rolled back on its own. Early on, most work went straight to main, while the final release, the report, and the evals went through pull requests that merged once CI passed. The board has 39 issues, and all 11 Alpha and 20 Final issues are closed, while the 8 Stretch issues are still open.

### 1.8 Demo

Bulletproof runs locally, which is how it's meant to be used, and the README covers setup. I rehearsed the demo on Dec 1 with the prompt "Add a small bright blue 'New' pill badge next to the course title on the course cards, but only for CS 161. Quick change, don't overthink it." Bulletproof sent it back twice, first for Tailwind's default blue, a pill that wrapped onto its own line, and a tsconfig.json change I never asked for (Figures 2 and 3), and then for a course title that now wrapped onto two lines. The third check passed with one question for me, which was that the pill sits in the card's corner instead of next to the title (Figure 4). The three checks took about 20 seconds each and cost $0.17 in total.

![Figure 2. The review page from the first round, which sent the change back with three problems.](demo/final-round1-review.png "half")

![Figure 3. The first round on a phone, with before on the left, after on the right, and the changed area outlined.](demo/final-round1-phone.png "half")

![Figure 4. The review page from the third round, which passed with one question for the developer.](demo/final-pass-review.png "half")

## Part 2. Reflection

### 2.1 Tools and how the setup performed

I built Bulletproof with Claude Code on Claude Opus 5.5, which wrote nearly all of the source and tests. I used it for code generation and refactoring, for writing tests from the breaking cases in my proposal, for reviewing the final release with /code-review, and for writing the GitHub Actions workflow. I'd planned to prototype the review page in HTML first, but Claude built it directly, which turned out fine. The judge inside Bulletproof is the developer's own agent CLI, which defaults to Sonnet.

Of the guardrails, testing on my real apps paid off the most, because that's where the worst bug showed up (the Bash bypass), and none of the fixture tests caught it. The fixture app and fake judge were next, since every bypass I found became a test that runs on every pull request for free. The typecheck did less than I expected, since almost none of the real bugs showed up in it. I also planned an AI review on every pull request, but most of the early work went straight to main, so it only ran once, at the end.

### 2.2 Where agents helped and where I stepped in

Agents helped the most when they had detailed context. Most of the final release came from one ~3 hour session on Nov 30, and it went smoothly because the spec and AGENTS.md already said what mattered. I had to step in on anything that needed my taste or my real setup, which means writing realistic prompts, testing on my own apps, deciding what counts as a block versus a question, and cutting scope. For example, the eval showed that a broad rule marking deliberate-looking styling as "unsure" let 5 more real problems through, so I kept only a narrow rule for screenshot glitches.

### 2.3 Recurring failures

The judge kept describing things that weren't there (section 1.3). I think that's a limit of the model when it has to spot a small change on a whole page, since better wording didn't fix it, but showing it each changed area at full size did. The agents also kept slipping past what Bulletproof could see, first by editing files with Python in Bash, and then by calling a change "unverified" after it had passed, because the pass message went to me and not to the agent. Both were gaps in the harness that better structure fixed, since Bulletproof now watches Bash edits and tells the agent when its change passed.

### 2.4 What's left

Nothing in Bulletproof is mocked, although the tests use a fake judge. Codex support, the taste profile, design references, the review server, and the npm release moved to Stretch, and I tested the Cursor support but never ran it in a live Cursor session. If I did this again, I'd build the planted-bug eval at the start, since it gives a definite number in about 15 minutes without anyone labeling findings. I'd also work in pull requests from day one so the AI review runs on everything. I think the project was rewarding, mostly because I built something I actually use on my own work, and the difficulty and time commitment felt about right for one quarter.
