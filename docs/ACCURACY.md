# How accurate is the grader?

The brief asks *"how accurate is the auto-grader with cheaper models?"*. This is
the first measured answer, and what was changed because of it (2026-12-17).

**In one line:** on 120 held-out answers, the grader now lands inside the range a
teacher would accept **95–97% of the time (three runs), up from 84%**, at **a
fifth of the cost per grade**, and it no longer risks awarding marks for work
that is not there.

| | Before | After |
| --- | --- | --- |
| Model | `openai/gpt-4o-mini` | `google/gemini-3.5-flash-lite` |
| Grading instructions | v0 | v2: read first, then grade by marking conventions |
| Held-out answers graded within the teacher range | 84% | 95%, 96%, 97% (three runs) |
| Mean error vs expected score (out of 10) | 0.79 | 0.59–0.65 |
| Large misses (2+ points outside the range) | 5 of 120 | 2–4 of 120 |
| Cost per grade (gateway-reported) | $0.0057 | $0.0012 |
| Median time per grade | 2.6s | 1.4–1.7s (calibration: 1.3s) |

## What was measured, and what that does and does not show

**The set:** 20 grade-5/6 word problems (multi-step arithmetic, money, perimeter,
area, volume, fractions, percentages, ratio, mean, time, negative numbers, a
linear equation), each answered 12 ways:

| kind | what the child wrote | acceptable total /10 |
| --- | --- | --- |
| full | correct working and answer | 10 |
| alt | a different valid method | 9–10 |
| messy | correct, in untidy handwriting | 9–10 |
| crossout | a scribbled-out wrong start, then correct work | 9–10 |
| answer_only | the right answer, no working | 2–4 |
| slip | right method, one arithmetic slip carried through | 5–8 |
| copy | right working, final answer copied down wrongly (17 → 71) | 7–9 |
| wrong_op | the wrong operation | 0–4 |
| partial | a correct first step, then stopped | 3–5 |
| wrong_bare | a bare number that is not the answer | 0–2 |
| blank | nothing | 0 |
| idk | "idk" | 0 |

A few problems override a range where the generic one does not fit (e.g. a
formula with nothing substituted is 1–3); every override is in
[`scripts/accuracy/dataset.mjs`](../scripts/accuracy/dataset.mjs) with the
rubric each item is graded against.

**Ranges, not points,** because teachers disagree about partial credit. A grade
counts as correct when its total lands in the range.

**Split by problem, like a machine-learning test set.** Problems 1–10 (120
answers) were used to choose the model and tune the instructions. Problems 11–20
(120 answers) were held out and run only once the choice was made. Nothing was
changed after seeing them.

**What it does not show — stated plainly:**

- **The answers are synthetic.** They are rendered in handwriting fonts with
  random jitter ([`render.mjs`](../scripts/accuracy/render.mjs)), at the size and
  in the pen colours the app's whiteboard exports. Real children's trackpad
  handwriting is messier. Expect real-world accuracy to be lower than these
  numbers, especially on reading digits.
- **The labels are the developer's, not teachers'.** They follow the marking
  scheme in the table above. One label was revised during development:
  `wrong_bare` went from 0–1 to 0–2, because several of those "wrong numbers"
  are correct halfway values (e.g. "90" for 15 × 6) that a teacher may give a
  point for. It was changed for all 20 problems before the held-out run, and all
  numbers on this page are re-scored against the current labels
  ([`report.mjs`](../scripts/accuracy/report.mjs)).
- **The rubric is fixed.** In the app, the rubric is generated per problem by a
  model and edited by the teacher. The harness uses one hand-written rubric shape
  so the labels mean something. Grading against generated rubrics was checked
  only by smoke tests on the live deployment.
- So this is a **comparison and regression harness**. It reliably tells models
  and instructions apart and catches known failure modes. It is not a
  substitute for teacher-scored real work, which is still the next step:
  every teacher override in the app is recorded and is the start of that dataset.

## What it found

**1. Two models awarded full marks to blank whiteboards.** `gpt-4.1-mini` gave
10/10 to a blank board on **10 of 10** dev problems, with feedback praising
"multiplying and then subtracting" that did not exist. It had taken the working
from the rubric and answer key. Telling it to read first did not stop it (still
10/10), so it was ruled out. The production model at the time, `gpt-4o-mini`,
did it once in 20 (a blank board scored 6).

The app's whiteboard refuses a completely empty submission, so the blank case
itself is guarded. A near-empty one ("idk", a stray mark) is not, and the
underlying failure is the model grading what *should* be there rather than what
*is* there.

**2. The production model was the most expensive of the six, and too harsh on
human error.** `gpt-4o-mini` bills a 1444×840 whiteboard image as ~37,000 input
tokens, so it cost $0.0057 a grade: 5× `gemini-3.5-flash-lite`, 12×
`claude-haiku-5.5`. It also marked down exactly the cases teachers are lenient on:
only 20–30% of copying slips and 50% of correct answers with no working were
marked within range.

**3. Reading before judging helped every model that could already read.**
Version 1 of the instructions makes the model write down what it sees, line by
line, *before* any score (the `transcription` field comes first in the response
schema, so it is generated first). It is told to grade only that transcription,
and is given the marking conventions teachers use for human error:

- any valid method earns full method credit;
- an arithmetic slip carried forward costs only the accuracy marks;
- a final answer copied down wrongly loses part of the answer mark only;
- crossed-out work is ignored;
- a correct bare answer earns answer marks only, and a wrong bare answer earns 0;
- never mark down neatness, spelling or missing units.

Version 2 sharpened the copying-slip rule, the one most often missed. On dev,
`claude-haiku-5.5` went 97% → 98% with large misses 2 → 0, and
`gemini-3.5-flash-lite` 95% → 99% with large misses 4 → 0.

**4. The final choice was close; accuracy decided it.** Both finalists were
strong on dev. On the held-out set `gemini-3.5-flash-lite` scored 97/96/95% across
three runs against `claude-haiku-5.5`'s 95%, and was faster (1.4s vs 2.1s). Haiku
is 2.4× cheaper per grade, and would be the pick if cost mattered more than a
couple of points of accuracy.

**5. Grading the same work twice does not always give the same total.** Even
at temperature 0, `gemini-3.5-flash-lite` gave an identical total on repeat for
88% of held-out answers (`claude-haiku-5.5`: 84%). The worst case was 3 points
apart, on an alternative method. "Grade twice; if the totals differ by more than
1, grade a third time and take the middle one" was simulated from three recorded
runs: consistency rose to 93%, accuracy did not improve (95% vs 97%), and cost
would double. Not adopted. The teacher override remains the answer for the
occasional outlier.

**Where the shipped grader still misses (held-out):** it gives a bare correct
answer slightly more than the 2–4 range (mean 4.2), and is lenient on some
partial answers. All 20 blank/idk answers in each held-out run scored 0.

## Learning a teacher's style (added 2026-12-17)

Teachers do not all mark the same way, and "the conventions most teachers use"
is only a default. So the grader now learns from the teacher's own corrections:
when a teacher changes a score (optionally saying why), every later grade in
that class is shown the correction (what the grader read in that work, what it
gave, what the teacher gave, the teacher's reason) and marks the same kind of
answer the teacher's way. How it works is in [`lib/learning.ts`](../lib/learning.ts);
nothing is fine-tuned, so it costs ~120 prompt tokens per correction and works
from the first correction.

**How it was measured.** A simulated teacher with three house rules that each
disagree with the default marking:

| Kind of answer | Default range | This teacher | Teacher's reason, as given to the grader |
| --- | --- | --- | --- |
| right working, answer copied down wrong | 7–9 | 6–7 | "If the final answer they write down is wrong, it's wrong…" |
| correct answer, no working | 2–4 | 5–7 | "A correct answer with no working still shows they can do it…" |
| one arithmetic slip, carried through | 5–8 | 4–5 | "No follow-through credit in my class…" |

The teacher corrects the grader on problems 1–2 only (two corrections per rule,
built from the grader's own saved grades of those answers, exactly as an override
in the app stores them). Then problems the corrections never touched are graded,
through the production code path, and scored against the teacher's ranges for
those three kinds and the default ranges for the other nine. The other nine are
the safety check: learning one rule must not bend how unrelated answers are
marked. The no-corrections baseline is the saved runs, re-scored: free.

**Held-out result (problems 11–20, 120 answers, the instructions that shipped —
version 7 below):**

| | No corrections | With 6 corrections |
| --- | --- | --- |
| Graded the teacher's way (30 answers of the three kinds) | **1%** | **100%** |
| Other nine kinds still in their default range (90 answers) | 97% | 98% |
| Overall | 73% | **98%** |

By kind, with corrections: copy slips, arithmetic slips and answers without
working all 100%; on the safety side, wrong bare answers 100%, blank/idk 100%,
wrong operation 100%, partial answers 80% (83% without corrections). With
**one** correction instead of two, copy slips on held-out problems were graded
the teacher's way 90% of the time.

**A fourth rule, from the load tests.** Under real load on production, every
grade out of range was a wrong-operation answer scored 5 (half the method marks
plus full marks for correct arithmetic). Run three times over all 20 problems
the shipped grader keeps 95% of these in the 0–4 range; the misses are all 5,
which is a fair reading of the rubric's own wording ("a step … uses the wrong
operation" earns partial method credit) and not every teacher's. So rather than
retune the grader to one convention, the question became: does one teacher's
rule fix it? A stricter teacher — *"If they used the wrong operation, the
working doesn't count, even when the arithmetic is right. One mark for having a
go."* (0–2) — with two corrections:

| Held-out, 120 answers | No corrections | With 2 corrections |
| --- | --- | --- |
| Wrong-operation answers graded the teacher's way | 50% | **80%** |
| Other eleven kinds in their default range | 95% | 97% |

The first try (version 5) stayed at 50%: the grader saw "added instead of
multiplied" and said no correction was "for this problem type". Of the two
misses left, one ("9.45 + 2.35 = 12:80", time added as decimals) is arguably
not a wrong operation at all; the other (subtracted 3 where it should divide by
3) is a genuine miss.

**How it got there (dev split, problems 3–10; each a separate run):**

| Version | Teacher's way | Other kinds | What changed, and why |
| --- | --- | --- | --- |
| 1 | 50% | 96% | Corrections listed in the prompt. The rubric said "no working, no method marks", and the grader trusted the rubric over the teacher who wrote it. |
| 2 | 54% | 92% | Corrections outrank the rubric's wording. Better on the generous rule, worse collateral: rules leaked into unrelated answers. |
| 3 | 79% | 97% | The grader must first write which correction (if any) is about the same kind of answer, and name it, before grading. Making the match an explicit decision stopped the leaking. |
| 4 | 100% | 96% | When the grader names a correction, **code** applies the teacher's total; the model only decides the kind. In 5 of 7 misses it had named the right correction and then given its own habitual total. Also: compare the final answer with the answer key before calling it right. |
| 5 | | | "The teacher's reason defines the kind." Found in a live end-to-end test: with a single correction, the grader decided "17 written as 71" and "26 written as 62" were different kinds of slip. A/B with one correction, copy slips, two runs each: 63%, 88% → 88%, 100%. Held out: 93% / 96%. |
| 6 | 100% | 92% | "Never rule a correction out because its problem is a different type." Fixed the wrong-operation rule on dev (100%), but bare *wrong* numbers were now called "a correct answer with no working" and given the generous rule's 6. |
| 7 | **100%** | **99%** | **Shipped.** Before matching, the grader must write an `answer_check`: the student's final answer, the key's, whether they match, whether working is shown. The instruction to check had been there since version 4; making it a required field is what made it happen. Wrong-operation rule on dev: 100% / 100%. |

The held-out problems were graded once per shipped version: version 4 (93% /
96%), version 5 (93% / 96%), and version 7 (100% / 98%).

**What it does not do, and the honest limits:**
- One class at a time. There are no teacher accounts, so a style learned in one
  assignment does not carry to the next.
- It learns totals, not per-criterion splits: the teacher gives one score, and
  code spreads the change over the criteria (marks come off where the grader had
  already docked some, then from the answer end). The student never sees a note
  that contradicts its number; the adjusted criterion's note is replaced.
- It can mis-match. Bare *wrong* numbers treated as "correct answer, no
  working" was the most common mistake until version 7 made the grader write
  down the answer check first; one wrong-operation answer in ten still slips
  past a rule about wrong operations. A teacher
  sees which correction every grade followed (🍎, with the grader's reasoning)
  and can switch any correction off.
- Re-marking re-grades only answers marked before the latest correction: an
  answer already graded with every correction in front of the grader is not
  re-rolled (in a live test, re-marking it once undid a grade that had followed
  the teacher).
- Same synthetic-data caveat as everything above, and the simulated teacher's
  rules were written by the developer.

Raw results: [`scripts/accuracy/results/learn/`](../scripts/accuracy/results/learn/).
Re-run: `npm run accuracy:learn -- --split test` (about $0.22), and
`-- --split test --styles wrong_op` for the fourth rule.

## All runs

Generated by `node scripts/accuracy/report.mjs` from the raw results in
[`scripts/accuracy/results/`](../scripts/accuracy/results/), re-scored against
the current labels. "signed" is mean (grade − expected): positive is lenient.

| split | model | prompt | grades | in range | MAE | signed | big misses | blank/idk given marks | $/grade | p50 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| dev | google/gemini-3.5-flash-lite | v2 | 120 | 99% | 0.52 | +0.20 | 0 | 0/20 | 0.00119 | 1.4s |
| dev | anthropic/claude-haiku-5.5 | v2 | 120 | 98% | 0.44 | +0.09 | 0 | 0/20 | 0.00048 | 2.0s |
| dev | anthropic/claude-haiku-5.5 | v0 | 120 | 97% | 0.57 | +0.33 | 2 | 0/20 | 0.00042 | 2.0s |
| dev | anthropic/claude-haiku-5.5 | v1 | 120 | 97% | 0.47 | +0.15 | 1 | 0/20 | 0.00047 | 2.1s |
| dev | google/gemini-2.5-flash | v1 | 120 | 97% | 0.65 | +0.43 | 3 | 0/20 | 0.00244 | 3.6s |
| dev | google/gemini-3.5-flash-lite | v1 | 120 | 97% | 0.56 | +0.28 | 1 | 0/20 | 0.00118 | 1.4s |
| dev | google/gemini-2.5-flash | v0 | 119 | 97% | 0.68 | +0.39 | 2 | 0/20 | 0.00221 | 3.4s |
| dev | google/gemini-3.5-flash-lite | v0 | 120 | 95% | 0.62 | +0.23 | 4 | 0/20 | 0.00099 | 1.5s |
| dev | openai/gpt-5-mini | v0 | 120 | 87% | 0.89 | +0.82 | 10 | 0/20 | 0.00187 | 6.0s |
| dev | openai/gpt-4o-mini | v0 | 120 | 84% | 0.73 | -0.35 | 3 | 1/20 | 0.00569 | 2.5s |
| dev | openai/gpt-4.1-mini | v1 | 118 | 82% | 1.52 | +0.93 | 13 | 10/20 | 0.00145 | 2.5s |
| dev | openai/gpt-4.1-mini | v0 | 120 | 82% | 1.64 | +1.35 | 17 | 10/20 | 0.00122 | 2.0s |
| test | google/gemini-3.5-flash-lite | v2 | 120 | 97% | 0.59 | +0.36 | 2 | 0/20 | 0.00120 | 1.7s |
| test | google/gemini-3.5-flash-lite | v2 | 120 | 96% | 0.61 | +0.29 | 3 | 0/20 | 0.00119 | 1.4s |
| test | anthropic/claude-haiku-5.5 | v2 | 240 | 95% | 0.57 | +0.20 | 4 | 0/40 | 0.00049 | 2.1s |
| test | google/gemini-3.5-flash-lite | v2 | 120 | 95% | 0.65 | +0.34 | 4 | 0/20 | 0.00120 | 1.4s |
| test | openai/gpt-4o-mini | v0 | 120 | 84% | 0.79 | -0.07 | 5 | 0/20 | 0.00569 | 2.6s |

(Rows with fewer grades than items had calls fail three times; they are left out
rather than counted as zero. The Haiku test row is two runs of the same 120.)

**Total spent on all of this:** $7.03 of gateway credit across 4,350 calls
(accuracy runs $3.85; teacher-style learning $2.35; real-model load tests on
production $0.78; smoke tests outside the harness, estimated, $0.04),
tallied per call from the gateway's own cost report in
[`results/ledger.json`](../scripts/accuracy/results/ledger.json).

## Running it

```bash
npm run accuracy:render                                    # images (already committed)
npm run accuracy -- --model google/gemini-3.5-flash-lite --prompt v2 --split dev
npm run accuracy -- --model a,b --split dev                # compare models
npm run accuracy -- --split test --repeat 2                # held-out + consistency
node scripts/accuracy/report.mjs                           # the table above
npm run accuracy:learn -- --split test                     # teacher-style learning
```

Needs `AI_GATEWAY_API_KEY`. Every call is charged to the ledger, and a run
refuses to start a call that would take the ledger past `--cap` (default $13, the budget set for the project).
Re-run it whenever the model, the instructions or the whiteboard export change.
