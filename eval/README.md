# Judge eval

Measures the judge on real past runs instead of made-up cases.

`data/` holds copies of runs from Stanford Root and the CS 145 study guide
(screenshots, `run.json`, the session diff). It is not in git: it is several GB
and the screenshots show private work. On a Mac the copies are clones, so they
take almost no extra disk until the originals are pruned.

1. `node eval/replay.ts` runs today's pixel diff and judge over every past run
   where the judge blocked, and writes one JSON file per run to
   `results/<date>/`. It can be stopped and started again; finished runs are
   skipped. It uses your `claude` login, like a normal check.
2. `node eval/score.ts prep` writes `labeling.json`: for each screenshot, the
   images and every finding either judge gave, sorted so the reader cannot tell
   which judge wrote which. Label each finding in `labels.json` as
   `{"<id>": {"label": "real" | "false" | "unsure", "why": "..."}}`.
3. `node eval/score.ts score` writes `results/<date>/RESULTS.md`: precision of
   each judge (real findings out of real plus false) and how many screenshots
   with a real problem each one caught, and how many misses the new judge was
   never shown because the run went over `judge.maxParts`.

To try a judge prompt change without a full replay, judge only the parts a
labeled replay blocked on, once with the old prompt and once with the new, and
compare each against the labels:

```bash
node eval/replay.ts --focus eval/results/<labeled> --out eval/results/<labeled>/focus-new
node eval/score.ts compare --dir eval/results/<labeled>/focus-new --base eval/results/<labeled>
```

It prints how many parts with a real problem are still blocked and how many with
only false findings are not. On the 2026-11-30 set it cost $1.36 against $17.27
for the full replay, but it cannot show new false blocks on parts the labeled
replay passed.

On 2026-11-30 this compared three versions of the block line over the 28 labeled
parts the replay had blocked (23 with a real problem, 4 with only false findings,
1 unsure). The judge varies from run to run by a part or two.

| Prompt | Real still blocked | False still blocked |
|---|---|---|
| Before | 17 of 23 | 1 of 4 |
| Glitches, looks set on purpose, and ambiguous wording all "unsure" | 12 of 23 | 0 of 4 |
| Only a glitch no line of the diff could cause is "unsure" (shipped) | 16 of 23 | 0 of 4 |

The broad version also marked changes nobody asked for as "unsure", such as a
whole new section where the request asked for a one-line box, so it shipped
only the glitch rule.

A finding is real when a picky developer would send the change back for it.
False is a misread, something not in the screenshot, or not a problem.

## Planted bugs

The replay above measures the judge on real runs, but every finding needs a label
afterwards, and many are judgment calls. `eval/planted.ts` measures the whole check
on cases whose right answer is known before it runs, in two sets.

- `obvious` (`eval/planted-cases.ts`): 15 bug cases and 15 clean cases on
  `fixtures/next-app` with a course page added. Each bug is one a user would spot at
  once (white on white in dark mode, a deleted section, leftover debug text, a broken
  image, and so on).
- `realistic` (`eval/planted-realistic.ts`): 30 bugs on a course planner
  (`fixtures/planner`, copied over the fixture app), each modeled on one a coding agent
  shipped in my own sessions on Stanford Root and a CS 145 study site, e.g. a label that
  wraps and knocks a row of numbers out of line, a table that stops short of its box,
  an unrequested change to the shared Button, a list folded away when the request said
  to keep it open, a color that only breaks in dark mode, or a total that counts courses
  instead of adding units. Every bug has a clean twin with the same request, done
  correctly, so a false alarm can't come from the request itself. 13 bugs are marked
  clear (seen at a glance) and 17 subtle (they take a second look, a number read, or
  another viewport or color scheme).

1. `node eval/planted.ts verify --set realistic` checks the realistic set before any
   judge runs. For each case it typechecks the app, opens the page in a browser, and
   runs the case's proof (e.g. "the Hours tile's number sits lower than the others on a
   phone"), which must be true on every bug case and false on every twin. It writes
   `proofs.json`.
2. `node eval/planted.ts run --set <set> [--jobs n]` runs one real check per case, with
   the judge from your `claude` login, and writes `results/<set>-<date>/<id>.json`.
   Finished cases are skipped, so it can be stopped and started again. Screenshots and
   review pages go to `data/planted/`. On 2026-12-09, the obvious set took about
   10 minutes and ~$1 of judge per run, and the realistic set took about 15 minutes
   and $2.55 per run, with its two runs going at once (four checks at a time).
3. Read each case that was sent back and write `verdicts.json` next to the results:
   `{"<id>": {"named": true, "by": ["judge"], "note": "..."}}`, where `named` says
   whether a problem it sent back is the planted bug (for a clean case: whether the
   problem is really in the change), and `by` lists which checks named it.
4. `node eval/planted.ts score --set <set>` writes `RESULTS.md`: how many planted bugs
   were caught (by tier, for the realistic set) and how many clean changes were sent
   back, with every problem the check gave.

`test/planted-cases.test.ts` checks that every case still applies to its app and that
every realistic bug has a twin with the same request and proof.
