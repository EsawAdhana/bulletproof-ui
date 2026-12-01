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
