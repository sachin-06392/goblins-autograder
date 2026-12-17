# How accurate is the grader?

The brief asks *"how accurate is the auto-grader with cheaper models?"*. This is
the first measured answer, and what was changed because of it (2026-12-17).

**In one line:** on 120 answers to ten problems written after all tuning was
done, the grader lands inside the range a teacher would accept **99% of the time
(357 of 360 grades, three runs), up from 84%** for what first shipped, with **11
of 12 kinds of answer at 100%**. The three misses are one borderline answer,
graded the same way all three times.

| | First shipped | v2 (2026-12-16) | **v3 (now)** |
| --- | --- | --- | --- |
| Model | `openai/gpt-4o-mini` | `google/gemini-3.5-flash-lite` | same |
| Grading instructions | v0 | read first, then grade by conventions | read, **write down the checks**, then grade |
| Held out (problems 11–20) | 84% | 95–97% (three runs) | — (used to tune v3) |
| **Fresh held out (problems 21–30)** | — | 96% | **99%** (three runs) |
| Large misses (2+ points outside) | 5 of 120 | 2–4 of 120 | 0 of 360 |
| Cost per grade (gateway-reported) | $0.0057 | $0.0012 | $0.0016 |
| Median time per grade | 2.6s | 1.4–1.7s | 1.8s |

v3 makes the grader write down the facts the marks depend on before it awards
any — is working shown, is each calculation right, does any step use the wrong
operation for the child's own method, did it finish, does the final answer match
the key and the working — and the limits on marks those facts trigger. How it
got there: "Raising it to 99%" below.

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

## Raising it to 99% (v3, 2026-12-17)

**A fresh held-out set first.** Problems 11–20 had by then been graded many times
while choosing models and instructions, so a score on them could no longer be
trusted as unseen. Ten new problems (21–30: change from a purchase, perimeter,
reading rate, percentage, angles in a triangle, a ratio of ages, fuel use, order
of operations, a missing length, saving up), each answered the same 12 ways,
were written and rendered *before* any v3 change was made, and graded only to
report: v3 three times at the end, v2 once for comparison. (One slip, owned: a
spot check during tuning ran on "all" problems, which by then included the fresh
ones, so 30 fresh answers of three kinds were graded once mid-tuning. Their
results were not looked at — the one miss printed was a test problem — and
nothing was changed because of them. The harness now leaves the fresh split out
unless it is named.)

**A labelling bug, fixed.** An "answer only" item was generated from the last line
of the full solution. For two problems that line was itself working
(`8/12 + 3/12 = 11/12`, `3 × 6 = 18 girls`), so the item showed working but was
labelled 2–4, and grading it 8–10 counted as a miss in every v2 test run. Those two
items now show the bare answer (`11/12`, `18 girls`).

**What v3 changed, each step judged on problems 1–20 only:**

| Round | Problems 1–10 / 11–20 | Change, and the misses that prompted it |
| --- | --- | --- |
| v2 | 99% / 95–97% | — |
| v3.1 | 97% / 99% | Write `answer_check` before marking: working shown, each calculation (worked out by the grader, not assumed), wrong operations, finished, answer vs key. |
| v3.2 | spot checks | A lone number earns no method or accuracy marks, even a correct value from partway through (was getting 3–5 for imagined working). Check the final line against what the working reached, not only the key (copy slips were losing their accuracy marks). |
| v3.3 | 99% / 98% | End the check with the **limits** it triggers ("wrong operation, so accuracy at most 1"): the check had named the wrong operation and the marks then ignored it. |
| v3.4 | **100% / 100%** | Judge each step within the child's own method (counting up from −4, or "two friends per pizza", were being called wrong operations). |

**Fresh result (v3, three runs of 120):** 99% in range, mean error 0.49, no large
misses, 84% of answers given the identical total on every run. Every kind is at
100% except stopped-partway (90%): all three misses are `p29-partial`
(`A = l × w`, `48 = l × 6`), scored 2 where the label says 3–5. v3's rule for a
method that is set up but not worked out gives exactly 2; the label, written
earlier, expected 3. A judgement call, reported as a miss rather than relabelled
after seeing the result. The previous grader, v2, scored 96% on the same answers.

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

**Result on the fresh problems (21–30, never used for tuning; the design that
shipped, version 15 below):**

| | No corrections | With 6 corrections |
| --- | --- | --- |
| Graded the teacher's way (30 answers of the three kinds) | **3%** | **100%** |
| Other nine kinds still in their default range (90 answers) | 99% | **99%** |
| Overall | 75% | **99%** |
| With **one** correction: copy slips graded the teacher's way | 10% | **100%** |

Other answers get exactly the grade they get with no corrections at all (the
one miss is the same `p29-partial` as above) — by construction, see version 9.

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

| 120 answers | No corrections | With 2 corrections |
| --- | --- | --- |
| Wrong-operation answers graded the teacher's way: problems 11–20, version 7 | 50% | 80% |
| … fresh problems 21–30, the design that shipped | 50% | **80%** |
| Other eleven kinds in their default range (fresh) | 99% | 99% |

The first try (version 5) stayed at 50%: the grader saw "added instead of
multiplied" and said no correction was "for this problem type". What remains is
the matcher splitting hairs over which operation went wrong ("that example
added, this one subtracted"), despite being told not to; on the dev problems it
reached 100% in one run and 88% in the next.

**How it got there (dev split, problems 3–10; each a separate run):**

| Version | Teacher's way | Other kinds | What changed, and why |
| --- | --- | --- | --- |
| 1 | 50% | 96% | Corrections listed in the prompt. The rubric said "no working, no method marks", and the grader trusted the rubric over the teacher who wrote it. |
| 2 | 54% | 92% | Corrections outrank the rubric's wording. Better on the generous rule, worse collateral: rules leaked into unrelated answers. |
| 3 | 79% | 97% | The grader must first write which correction (if any) is about the same kind of answer, and name it, before grading. Making the match an explicit decision stopped the leaking. |
| 4 | 100% | 96% | When the grader names a correction, **code** applies the teacher's total; the model only decides the kind. In 5 of 7 misses it had named the right correction and then given its own habitual total. Also: compare the final answer with the answer key before calling it right. |
| 5 | | | "The teacher's reason defines the kind." Found in a live end-to-end test: with a single correction, the grader decided "17 written as 71" and "26 written as 62" were different kinds of slip. A/B with one correction, copy slips, two runs each: 63%, 88% → 88%, 100%. Held out: 93% / 96%. |
| 6 | 100% | 92% | "Never rule a correction out because its problem is a different type." Fixed the wrong-operation rule on dev (100%), but bare *wrong* numbers were now called "a correct answer with no working" and given the generous rule's 6. |
| 7 | 100% | 99% | Before matching, the grader must write an `answer_check`: the student's final answer, the key's, whether they match, whether working is shown. The instruction had been there since version 4; making it a required field is what made it happen. Held out: 100% / 98%; one correction 90%. |
| 8 | 100% | 99% | Version 7 on top of the v3 grader. Two misses left, both answers that stopped partway and were marked 6–7 instead of 4–5 *although no correction was applied*: having the corrections in front of it nudged the grader's own marks. |
| 9 | 100% | 99% | **The grade and the match become two calls**, side by side. The grade never sees the corrections, so an answer no correction is about gets exactly its ordinary grade; a second call only decides which correction applies (when one does, code sets the teacher's total, as since version 4). Held out: other answers 100%, but the matcher alone turned cautious: three rules 97%, one correction 70%. |
| 10 | 96% | 99% | One yes/no line per correction. Worse: the matcher compared the example's digits ("71 for 17, here 80 for 8") and refused. One correction: 50%. |
| 11 | — | — | Rule only, no example. One correction: 63%. The matcher now read the rule through the grader's own conventions ("a copying slip is not a wrong answer"). |
| 12 | 75% | 88% | The matcher gets its own instructions, without the marking conventions, which a teacher's rule exists to override. One correction: 100%; but read literally, "if the final answer is wrong, it's wrong" now caught every wrong answer. |
| 13 | **100%** | **100%** | The question becomes what applying a correction means: *would this teacher give this answer the same mark?* Yes only for the same strengths and the same kind of mistake, however the details differ; the example is shown again. One correction: 100%. Wrong-operation rule: 88%. |
| 14 | 96% / 100% | 99% / 100% | "More or fewer steps" is a detail that may differ (the wrong-operation miss). Three rules then slipped twice, once each way, and the matcher contradicted itself. |
| 15 | **100%** | **99%** | **Shipped.** Three independent matches, decided by majority: a correction applies only if at least two choose it. The one miss left is the base grader's own (a lone "255" given 5 with no correction involved). |
| 16 | — | — | Not shipped. After deploying 15, the live end-to-end check failed: with one correction (17 copied as 71), all three matchers declined 26 copied as 62 ("not a mere digit reversal"). Saying outright that the form of a slip never matters: followed 1 time in 4, one correction 88% on dev. |
| 17 | 92% / 100% | 96% / 97% | Not shipped. Compare the two answers fact by fact (working shown, calculations right, final answer = what the working reached, …). Fixed the live case (4 of 4) and one correction (100%), but matched too much: bare wrong numbers taken for "answer only", slips for copy errors. |

Problems 11–20 were graded once per shipped version: version 4 (93% / 96%),
version 5 (93% / 96%), version 7 (100% / 98%), version 9 (97% / 100%). Version 15
was scored on the fresh problems only (the table at the top of this section).
Cost: grading with corrections is one grade plus three matches, about $0.006 a
grade instead of $0.0016, and only in classes where the teacher has made a
correction; the calls run side by side, so it is no slower.

**What it does not do, and the honest limits:**
- One class at a time. There are no teacher accounts, so a style learned in one
  assignment does not carry to the next.
- It learns totals, not per-criterion splits: the teacher gives one score, and
  code spreads the change over the criteria (marks come off where the grader had
  already docked some, then from the answer end). The student never sees a note
  that contradicts its number; the adjusted criterion's note is replaced.
- It can mis-match, though it no longer disturbs answers it does not match (the
  grade never sees the corrections). Two wrong-operation answers in ten still
  slip past a rule about wrong operations, and one live case is known to fail:
  a single correction on "17 copied as 71" is not applied to "26 copied as 62"
  (versions 16 and 17 above tried and did not ship). The cost of a miss is the
  grade the answer would have had anyway, which the teacher can change. A teacher
  sees which correction every grade followed (🍎, with the grader's reasoning)
  and can switch any correction off.
- Re-marking re-grades only answers marked before the latest correction: an
  answer already graded with every correction in front of the grader is not
  re-rolled (in a live test, re-marking it once undid a grade that had followed
  the teacher).
- Same synthetic-data caveat as everything above, and the simulated teacher's
  rules were written by the developer.

Raw results: [`scripts/accuracy/results/learn/`](../scripts/accuracy/results/learn/).
Re-run: `npm run accuracy:learn -- --split fresh` (about $0.80), and
`-- --split fresh --styles wrong_op` for the fourth rule.

## All runs

Generated by `node scripts/accuracy/report.mjs` from the raw results in
[`scripts/accuracy/results/`](../scripts/accuracy/results/), re-scored against
the current labels. "signed" is mean (grade − expected): positive is lenient.

| split | model | prompt | grades | in range | MAE | signed | big misses | blank/idk given marks | $/grade | p50 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| all | google/gemini-3.5-flash-lite | v3 | 80 | 100% | 0.81 | +0.47 | 0 | 0/0 | 0.00166 | 1.8s |
| all | google/gemini-3.5-flash-lite | v3 | 90 | 99% | 0.85 | -0.23 | 0 | 0/0 | 0.00160 | 1.9s |
| all | google/gemini-3.5-flash-lite | v2 | 60 | 95% | 1.19 | +0.09 | 0 | 0/0 | 0.00125 | 1.6s |
| all | google/gemini-3.5-flash-lite | v3 | 20 | 90% | 0.95 | +0.25 | 0 | 0/0 | 0.00159 | 1.9s |
| dev | google/gemini-3.5-flash-lite | v3 | 120 | 100% | 0.48 | +0.18 | 0 | 0/20 | 0.00157 | 1.8s |
| dev | google/gemini-3.5-flash-lite | v2 | 120 | 99% | 0.52 | +0.20 | 0 | 0/20 | 0.00119 | 1.4s |
| dev | google/gemini-3.5-flash-lite | v3 | 120 | 99% | 0.50 | +0.20 | 0 | 0/20 | 0.00154 | 1.7s |
| dev | anthropic/claude-haiku-5.5 | v2 | 120 | 98% | 0.44 | +0.09 | 0 | 0/20 | 0.00048 | 2.0s |
| dev | anthropic/claude-haiku-5.5 | v0 | 120 | 97% | 0.57 | +0.33 | 2 | 0/20 | 0.00042 | 2.0s |
| dev | anthropic/claude-haiku-5.5 | v1 | 120 | 97% | 0.47 | +0.15 | 1 | 0/20 | 0.00047 | 2.1s |
| dev | google/gemini-2.5-flash | v1 | 120 | 97% | 0.65 | +0.43 | 3 | 0/20 | 0.00244 | 3.6s |
| dev | google/gemini-3.5-flash-lite | v1 | 120 | 97% | 0.56 | +0.28 | 1 | 0/20 | 0.00118 | 1.4s |
| dev | google/gemini-3.5-flash-lite | v3 | 120 | 97% | 0.57 | +0.28 | 2 | 0/20 | 0.00145 | 1.8s |
| dev | google/gemini-2.5-flash | v0 | 119 | 97% | 0.68 | +0.39 | 2 | 0/20 | 0.00221 | 3.4s |
| dev | google/gemini-3.5-flash-lite | v0 | 120 | 95% | 0.62 | +0.23 | 4 | 0/20 | 0.00099 | 1.5s |
| dev | openai/gpt-5-mini | v0 | 120 | 87% | 0.89 | +0.82 | 10 | 0/20 | 0.00187 | 6.0s |
| dev | openai/gpt-4o-mini | v0 | 120 | 84% | 0.73 | -0.35 | 3 | 1/20 | 0.00569 | 2.5s |
| dev | openai/gpt-4.1-mini | v1 | 118 | 82% | 1.52 | +0.93 | 13 | 10/20 | 0.00145 | 2.5s |
| dev | openai/gpt-4.1-mini | v0 | 120 | 82% | 1.64 | +1.35 | 17 | 10/20 | 0.00122 | 2.0s |
| fresh | google/gemini-3.5-flash-lite | v3 | 360 | 99% | 0.49 | +0.15 | 0 | 0/60 | 0.00157 | 1.8s |
| fresh | google/gemini-3.5-flash-lite | v2 | 120 | 96% | 0.55 | +0.32 | 1 | 0/20 | 0.00120 | 1.6s |
| test | google/gemini-3.5-flash-lite | v3 | 120 | 100% | 0.43 | +0.15 | 0 | 0/20 | 0.00157 | 1.6s |
| test | google/gemini-3.5-flash-lite | v3 | 120 | 99% | 0.47 | +0.20 | 0 | 0/20 | 0.00145 | 1.8s |
| test | google/gemini-3.5-flash-lite | v3 | 120 | 98% | 0.50 | +0.15 | 1 | 0/20 | 0.00154 | 1.7s |
| test | google/gemini-3.5-flash-lite | v2 | 120 | 97% | 0.59 | +0.36 | 2 | 0/20 | 0.00120 | 1.7s |
| test | google/gemini-3.5-flash-lite | v2 | 120 | 96% | 0.61 | +0.29 | 3 | 0/20 | 0.00119 | 1.4s |
| test | anthropic/claude-haiku-5.5 | v2 | 240 | 95% | 0.57 | +0.20 | 4 | 0/40 | 0.00049 | 2.1s |
| test | google/gemini-3.5-flash-lite | v2 | 120 | 95% | 0.65 | +0.34 | 4 | 0/20 | 0.00120 | 1.4s |
| test | openai/gpt-4o-mini | v0 | 120 | 84% | 0.79 | -0.07 | 5 | 0/20 | 0.00569 | 2.6s |

Rows named `all` are spot checks of a few kinds during tuning: problems 1–20, except the 90-grade v3 row,
which also took in problems 21–30 by mistake (see "Raising it to 99%"). Runs made before the
`answer_only` fix above graded the old p16/p17 images; they are re-scored here against the same labels.

(Rows with fewer grades than items had calls fail three times; they are left out
rather than counted as zero. The Haiku test row is two runs of the same 120.)

**Total spent on all of this:** $17.53 of gateway credit across 7,653 calls
(choosing models and instructions, v0–v3 and the fresh set, about $5.80; teacher-style learning
about $10.65; real-model load tests on production $0.78; calibration and smoke tests $0.30),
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
refuses to start a call that would take the ledger past `--cap` (default $18: the gateway key holds $20, and the live app needs the rest).
Re-run it whenever the model, the instructions or the whiteboard export change.
