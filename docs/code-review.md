# AI code review of the final release

Claude Code's `/code-review` (high effort, run locally, nothing posted) reviewed
the whole `final-release` branch against `main` on 2026-11-30: 17 commits, 35
files, 3,241 added lines. I checked every finding against the code and, where it
claimed a way past the check, wrote a test that failed before the fix.

| # | Finding | Real? | What happened |
|---|---|---|---|
| 1 | A hand check that came out "partial" became the new base, so what it skipped was never checked again | Real | Fixed (4554538), e2e test |
| 2 | An app that sends signed-out visitors to `/` saved `/` as its sign-in path, and no page was ever caught as signed out | Real | Failing test, then fixed (c8d50c4) |
| 3 | A state whose step was cut short by the check's deadline was reported as the change breaking it | Real | Fixed (92874a2) |
| 4 | A dynamic route could be sampled at a URL a more specific route serves (`/courses/new` for `/courses/[code]`) | Real | Failing test, then fixed (7f295b2) |
| 5 | The stop hook remembers a partial result as passed, so the same edits are not checked again | Real, older than this branch | Left as is: checking again on every stop would rerun a full check each time the agent stops |
| 6 | Sampling that ran out of time said no page links to the route | Real, minor | Fixed (7f295b2) |
| 7 | A closed drawer parked beside the screen widened every screenshot once pinned | Real, minor | Fixed (efda076) |
| 8 | Another window's uncommitted edits count as the app already using a palette color | Real, minor | Left as is: it can only miss a finding, never block wrongly |
| 9 | A dead condition in the review page's band label | Real, cosmetic | Fixed (9892c49) |

All 9 findings were real, and none was false. Four were bugs a developer could
hit, and two of those were ways an unchecked page could pass (2 and 4). The full
test suite had passed on this branch before the review, so none of the nine was
caught by the tests. This is one review of one branch, so it says nothing about
what the review misses.
