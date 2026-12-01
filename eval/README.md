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

A finding is real when a picky developer would send the change back for it.
False is a misread, something not in the screenshot, or not a problem.
