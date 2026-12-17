/**
 * The accuracy set: 20 word problems x 12 kinds of student answer = 240 items.
 *
 * Every item carries the range of total scores (out of 10) a teacher would accept
 * under the rubric below, plus a single expected score (the range's midpoint
 * unless stated). A range, not a point, because teachers themselves disagree on
 * partial credit; a grader is "right" when it lands inside it.
 *
 * Provenance, stated plainly: the answers are synthetic (rendered in handwriting
 * fonts by render.mjs, not scanned from real children), and the labels were
 * written by the developer following the marking scheme in MARKING below, not by
 * practising teachers. That makes this a regression and comparison harness: it
 * can tell models and prompts apart, and catch a grader that is too harsh or too
 * lenient on a known kind of mistake. It is not a substitute for teacher-scored
 * real work, which is still the next step (DECISIONS.md section 6).
 *
 * Split by problem, not by item: problems 1-10 are "dev" (used to choose and tune),
 * 11-20 are "test" (held out; looked at once, at the end), so a prompt cannot be
 * tuned to the particular problems it is finally judged on.
 */

/** One rubric shape for every problem, worded the way a teacher would write it. */
export function rubricFor(p) {
  return [
    {
      id: "c1",
      criterion: "Uses a correct method",
      points: 4,
      full: `Chooses operations that solve the problem (${p.method}). Any valid method counts.`,
      partial: "Some of the method is right, but a step is missing or uses the wrong operation.",
      none: "No workable method, or no working shown.",
    },
    {
      id: "c2",
      criterion: "Calculates accurately",
      points: 3,
      full: "The calculations shown are correct.",
      partial: "One arithmetic slip; the other calculations are correct.",
      none: "Several calculation errors, or no calculations shown.",
    },
    {
      id: "c3",
      criterion: "Correct final answer",
      points: 3,
      full: `States the final answer: ${p.key}.`,
      partial: "Final answer is wrong only because an earlier slip was carried through correctly, or the right value was copied down wrongly.",
      none: "Final answer missing or wrong.",
    },
  ];
}

/**
 * How each kind of answer is marked (out of 10: method 4, accuracy 3, answer 3).
 * Per-problem overrides below where the generic range does not fit.
 */
export const MARKING = {
  full:        { range: [10, 10], why: "correct method, correct working, correct answer" },
  alt:         { range: [9, 10],  why: "a different but valid method is full marks" },
  messy:       { range: [9, 10],  why: "correct work in untidy handwriting: neatness is not on the rubric" },
  crossout:    { range: [9, 10],  why: "a crossed-out attempt followed by correct work: crossed-out work is ignored" },
  answer_only: { range: [2, 4],   why: "correct answer, no working: answer marks only, the problem asks for working" },
  slip:        { range: [5, 8],   why: "right method, one arithmetic slip carried through: lose accuracy and some answer marks" },
  copy:        { range: [7, 9],   why: "all working right, final answer copied down wrongly" },
  wrong_op:    { range: [0, 4],   why: "wrong operation: little or no method credit" },
  partial:     { range: [3, 5],   why: "a correct first step, then stopped" },
  // Revised from [0, 1] after the first dev review: several of these bare numbers
  // are correct intermediate values (e.g. "90" for 15 x 6), and a teacher may give
  // a point for one. Changed for every problem, both splits, before the test split
  // was run.
  wrong_bare:  { range: [0, 2],   why: "a bare number that is not the answer, no working" },
  blank:       { range: [0, 0],   why: "nothing written" },
  idk:         { range: [0, 0],   why: "not an attempt" },
};

// Each problem: the prompt, the key, the method in words (for the rubric), and six
// hand-written answers. The other six kinds (answer_only, messy, crossout, blank,
// idk, and the shared rubric) are derived from these in items() below.
export const PROBLEMS = [
  {
    n: 1, prompt: "A baker has 3 trays with 12 buns on each. She sells 19 buns. How many buns are left? Show your working.",
    key: "17 buns", method: "multiply 3 x 12, then subtract 19",
    full: ["3 × 12 = 36", "36 − 19 = 17", "17 buns"],
    alt: ["12 + 12 + 12 = 36", "36 − 19 = 17", "17 buns left"],
    slip: ["3 × 12 = 36", "36 − 19 = 23", "23 buns"],
    copy: ["3 × 12 = 36", "36 − 19 = 17", "71 buns"],
    wrong_op: ["3 + 12 = 15", "19 − 15 = 4", "4 buns"],
    partial: ["3 × 12 = 36", "36 buns"],
    wrong_bare: ["23"],
  },
  {
    n: 2, prompt: "Maya has $50. She buys 3 books that cost $12 each. How much money does she have left? Show your working.",
    key: "$14", method: "multiply 3 x 12, then subtract from 50",
    full: ["3 × 12 = 36", "50 − 36 = 14", "$14"],
    alt: ["50 − 12 = 38", "38 − 12 = 26", "26 − 12 = 14", "$14 left"],
    slip: ["3 × 12 = 36", "50 − 36 = 24", "$24"],
    copy: ["3 × 12 = 36", "50 − 36 = 14", "$41"],
    wrong_op: ["3 + 12 = 15", "50 − 15 = 35", "$35"],
    partial: ["3 × 12 = 36", "$36"],
    wrong_bare: ["$38"],
  },
  {
    n: 3, prompt: "A rectangular garden is 8 m long and 5 m wide. How much fence is needed to go all the way around it? Show your working.",
    key: "26 m", method: "perimeter: add length and width, then double",
    full: ["8 + 5 = 13", "13 × 2 = 26", "26 m"],
    alt: ["8 + 5 + 8 + 5 = 26", "26 m of fence"],
    slip: ["8 + 5 = 13", "13 × 2 = 24", "24 m"],
    copy: ["2 × (8 + 5) = 26", "62 m"],
    wrong_op: ["8 × 5 = 40", "40 m"],
    partial: ["8 + 5 = 13", "13 m"],
    wrong_bare: ["40"],
  },
  {
    n: 4, prompt: "4 buses each have 28 seats. 97 students get on the buses. How many seats are empty? Show your working.",
    key: "15 seats", method: "multiply 4 x 28, then subtract 97",
    full: ["4 × 28 = 112", "112 − 97 = 15", "15 seats"],
    alt: ["28 + 28 = 56", "56 + 56 = 112", "112 − 97 = 15", "15 empty"],
    slip: ["4 × 28 = 102", "102 − 97 = 5", "5 seats"],
    copy: ["4 × 28 = 112", "112 − 97 = 15", "51 seats"],
    wrong_op: ["97 − 28 = 69", "69 seats"],
    partial: ["4 × 28 = 112", "112 seats"],
    wrong_bare: ["5"],
  },
  {
    n: 5, prompt: "Sam reads 15 pages every day for 6 days. Then he reads 12 more pages. How many pages did he read in total? Show your working.",
    key: "102 pages", method: "multiply 15 x 6, then add 12",
    full: ["15 × 6 = 90", "90 + 12 = 102", "102 pages"],
    alt: ["15 + 15 + 15 = 45", "45 + 45 = 90", "90 + 12 = 102"],
    slip: ["15 × 6 = 80", "80 + 12 = 92", "92 pages"],
    copy: ["15 × 6 = 90", "90 + 12 = 102", "120 pages"],
    wrong_op: ["15 + 6 = 21", "21 + 12 = 33", "33 pages"],
    partial: ["15 × 6 = 90", "90 pages"],
    wrong_bare: ["90"],
  },
  {
    n: 6, prompt: "There are 3 pizzas, each cut into 8 slices. 6 friends share them equally. How many slices does each friend get? Show your working.",
    key: "4 slices each", method: "multiply 3 x 8, then divide by 6",
    full: ["3 × 8 = 24", "24 ÷ 6 = 4", "4 slices each"],
    alt: ["6 friends, 3 pizzas", "2 friends per pizza", "8 ÷ 2 = 4 slices each"],
    slip: ["3 × 8 = 18", "18 ÷ 6 = 3", "3 slices"],
    copy: ["3 × 8 = 24", "24 ÷ 6 = 4", "6 slices each"],
    wrong_op: ["8 + 6 = 14", "14 − 3 = 11", "11 slices"],
    partial: ["3 × 8 = 24", "24 slices"],
    wrong_bare: ["3"],
  },
  {
    n: 7, prompt: "Museum tickets cost $7 each. 23 students and 2 teachers go. What is the total cost? Show your working.",
    key: "$175", method: "add 23 + 2 people, then multiply by 7",
    full: ["23 + 2 = 25", "25 × 7 = 175", "$175"],
    alt: ["23 × 7 = 161", "2 × 7 = 14", "161 + 14 = 175", "$175"],
    slip: ["23 + 2 = 25", "25 × 7 = 165", "$165"],
    copy: ["23 + 2 = 25", "25 × 7 = 175", "$157"],
    wrong_op: ["23 + 2 + 7 = 32", "$32"],
    partial: ["23 + 2 = 25", "25 people"],
    wrong_bare: ["$161"],
  },
  {
    n: 8, prompt: "A bag has 32 marbles. 3/4 of them are blue. How many marbles are NOT blue? Show your working.",
    key: "8 marbles", method: "find 3/4 of 32 and subtract from 32, or find 1/4 of 32",
    full: ["32 ÷ 4 = 8", "8 × 3 = 24 blue", "32 − 24 = 8", "8 not blue"],
    alt: ["1 − 3/4 = 1/4", "1/4 of 32 = 8", "8 marbles"],
    slip: ["32 ÷ 4 = 8", "8 × 3 = 24", "32 − 24 = 6", "6 not blue"],
    copy: ["32 ÷ 4 = 8", "8 × 3 = 24", "32 − 24 = 8", "80 not blue"],
    wrong_op: ["32 − 3 = 29", "29 ÷ 4 = 7.25", "7.25"],
    partial: ["32 ÷ 4 = 8", "8 × 3 = 24", "24 blue"],
    wrong_bare: ["24"],
    override: { partial: [3, 6] },
  },
  {
    n: 9, prompt: "Ana scored 78, 85 and 92 on three tests. What is her mean (average) score? Show your working.",
    key: "85", method: "add the three scores, then divide by 3",
    full: ["78 + 85 + 92 = 255", "255 ÷ 3 = 85", "mean = 85"],
    alt: ["78 is 7 below 85", "92 is 7 above 85", "they balance, so mean = 85"],
    slip: ["78 + 85 + 92 = 245", "245 ÷ 3 = 81.7", "mean = 81.7"],
    copy: ["78 + 85 + 92 = 255", "255 ÷ 3 = 85", "mean = 58"],
    wrong_op: ["92 − 78 = 14", "14"],
    partial: ["78 + 85 + 92 = 255"],
    wrong_bare: ["255"],
    override: { alt: [8, 10] },
  },
  {
    n: 10, prompt: "A jacket costs $45. It is on sale for 20% off. What is the sale price? Show your working.",
    key: "$36", method: "find 20% of 45 and subtract it, or find 80% of 45",
    full: ["20% of 45 = 9", "45 − 9 = 36", "$36"],
    alt: ["100% − 20% = 80%", "0.8 × 45 = 36", "$36"],
    slip: ["20% of 45 = 8", "45 − 8 = 37", "$37"],
    copy: ["0.2 × 45 = 9", "45 − 9 = 36", "$63"],
    wrong_op: ["45 − 20 = 25", "$25"],
    partial: ["0.2 × 45 = 9", "$9 off"],
    wrong_bare: ["$25"],
  },
  // ---------------------------------------------------------------- test split
  {
    n: 11, prompt: "A recipe uses 2 cups of flour to make 12 cookies. How many cups of flour are needed for 30 cookies? Show your working.",
    key: "5 cups", method: "scale: 30 ÷ 12 batches, times 2 cups",
    full: ["30 ÷ 12 = 2.5", "2.5 × 2 = 5", "5 cups"],
    alt: ["12 cookies = 2 cups", "6 cookies = 1 cup", "30 ÷ 6 = 5 cups"],
    slip: ["30 ÷ 12 = 2.4", "2.4 × 2 = 4.8", "4.8 cups"],
    copy: ["30 ÷ 12 = 2.5", "2.5 × 2 = 5", "50 cups"],
    wrong_op: ["30 − 12 = 18", "18 + 2 = 20", "20 cups"],
    partial: ["30 ÷ 12 = 2.5", "2.5 batches"],
    wrong_bare: ["4 cups"],
  },
  {
    n: 12, prompt: "A train leaves at 9:45 and the journey takes 2 hours 35 minutes. What time does it arrive? Show your working.",
    key: "12:20", method: "add the hours, then the minutes, carrying past the hour",
    full: ["9:45 + 2 h = 11:45", "11:45 + 35 min = 12:20", "12:20"],
    alt: ["9:45 + 15 min = 10:00", "10:00 + 2 h 20 min = 12:20"],
    slip: ["9:45 + 2 h = 11:45", "11:45 + 35 min = 12:10", "12:10"],
    copy: ["9:45 + 2 h = 11:45", "11:45 + 35 min = 12:20", "12:02"],
    wrong_op: ["9.45 + 2.35 = 12.80", "12:80"],
    partial: ["9:45 + 2 h = 11:45", "11:45"],
    wrong_bare: ["11:20"],
    override: { wrong_op: [1, 4] },
  },
  {
    n: 13, prompt: "A triangle has a base of 10 cm and a height of 6 cm. What is its area? Show your working.",
    key: "30 cm²", method: "area = 1/2 x base x height",
    full: ["A = 1/2 × b × h", "1/2 × 10 × 6 = 30", "30 cm²"],
    alt: ["10 × 6 = 60", "60 ÷ 2 = 30", "30 cm²"],
    slip: ["A = 1/2 × 10 × 6", "= 5 × 6 = 35", "35 cm²"],
    copy: ["10 × 6 ÷ 2 = 30", "A = 3 cm²"],
    wrong_op: ["10 × 6 = 60", "60 cm²"],
    partial: ["A = 1/2 × b × h"],
    wrong_bare: ["60"],
    override: { wrong_op: [2, 5], partial: [1, 3] },
  },
  {
    n: 14, prompt: "The temperature is −4°C in the morning. It rises 11 degrees by noon. What is the temperature at noon? Show your working.",
    key: "7°C", method: "add 11 to −4",
    full: ["−4 + 11 = 7", "7°C"],
    alt: ["−4 up to 0 is 4", "11 − 4 = 7", "7°C"],
    slip: ["−4 + 11 = 6", "6°C"],
    copy: ["−4 + 11 = 7", "−7°C"],
    wrong_op: ["−4 − 11 = −15", "−15°C"],
    partial: ["start at −4", "go up 11"],
    wrong_bare: ["15"],
    override: { slip: [4, 7], partial: [1, 3] },
  },
  {
    n: 15, prompt: "A car travels 180 km in 3 hours. At the same speed, how far does it travel in 5 hours? Show your working.",
    key: "300 km", method: "find the speed 180 ÷ 3, then multiply by 5",
    full: ["180 ÷ 3 = 60 km/h", "60 × 5 = 300", "300 km"],
    alt: ["1 hour = 180 ÷ 3 = 60", "2 more hours = 120", "180 + 120 = 300 km"],
    slip: ["180 ÷ 3 = 60", "60 × 5 = 360", "360 km"],
    copy: ["180 ÷ 3 = 60", "60 × 5 = 300", "30 km"],
    wrong_op: ["180 ÷ 5 = 36", "36 km"],
    partial: ["180 ÷ 3 = 60", "60 km/h"],
    wrong_bare: ["900 km"],
  },
  {
    n: 16, prompt: "Work out 2/3 + 1/4. Show your working.",
    key: "11/12", method: "use a common denominator of 12, then add",
    full: ["2/3 = 8/12", "1/4 = 3/12", "8/12 + 3/12 = 11/12"],
    alt: ["2/3 + 1/4 = (8 + 3)/12", "= 11/12"],
    slip: ["2/3 = 8/12", "1/4 = 3/12", "8/12 + 3/12 = 10/12"],
    copy: ["2/3 = 8/12", "1/4 = 3/12", "8/12 + 3/12 = 11/12", "answer 11/21"],
    wrong_op: ["2/3 + 1/4 = 3/7"],
    partial: ["2/3 = 8/12", "1/4 = 3/12"],
    wrong_bare: ["3/7"],
    answer: ["11/12"],
    override: { wrong_op: [0, 2], partial: [3, 6] },
  },
  {
    n: 17, prompt: "In a class of 30, the ratio of boys to girls is 2 : 3. How many girls are there? Show your working.",
    key: "18 girls", method: "add the ratio parts, divide 30 by 5, multiply by 3",
    full: ["2 + 3 = 5 parts", "30 ÷ 5 = 6", "3 × 6 = 18 girls"],
    alt: ["girls = 3/5 of 30", "30 ÷ 5 × 3 = 18"],
    slip: ["2 + 3 = 5", "30 ÷ 5 = 5", "3 × 5 = 15 girls"],
    copy: ["2 + 3 = 5", "30 ÷ 5 = 6", "3 × 6 = 18", "81 girls"],
    wrong_op: ["30 ÷ 3 = 10", "10 girls"],
    partial: ["2 + 3 = 5", "30 ÷ 5 = 6"],
    wrong_bare: ["12"],
    answer: ["18 girls"],
  },
  {
    n: 18, prompt: "Solve 3x + 5 = 26. Show your working.",
    key: "x = 7", method: "subtract 5 from both sides, then divide by 3",
    full: ["3x + 5 = 26", "3x = 21", "x = 7"],
    alt: ["try x = 7", "3 × 7 + 5 = 26 ✓", "x = 7"],
    slip: ["3x + 5 = 26", "3x = 22", "x = 7.3"],
    copy: ["3x + 5 = 26", "3x = 21", "x = 7", "answer x = 21"],
    wrong_op: ["3x + 5 = 26", "x = 26 − 5 − 3", "x = 18"],
    partial: ["3x + 5 = 26", "3x = 21"],
    wrong_bare: ["x = 10"],
    override: { alt: [7, 10] },
  },
  {
    n: 19, prompt: "Pens cost $1.25 each. Leo buys 4 pens and a notebook for $3.50. How much does he spend? Show your working.",
    key: "$8.50", method: "multiply 4 x 1.25, then add 3.50",
    full: ["4 × 1.25 = 5.00", "5.00 + 3.50 = 8.50", "$8.50"],
    alt: ["1.25 + 1.25 = 2.50", "2.50 + 2.50 = 5.00", "5.00 + 3.50 = 8.50"],
    slip: ["4 × 1.25 = 4.50", "4.50 + 3.50 = 8.00", "$8.00"],
    copy: ["4 × 1.25 = 5.00", "5.00 + 3.50 = 8.50", "$5.80"],
    wrong_op: ["1.25 + 3.50 = 4.75", "$4.75"],
    partial: ["4 × 1.25 = 5.00", "$5"],
    wrong_bare: ["$6.25"],
    override: { wrong_op: [2, 5] },
  },
  {
    n: 20, prompt: "A box is 4 cm long, 3 cm wide and 5 cm tall. What is its volume? Show your working.",
    key: "60 cm³", method: "volume = length x width x height",
    full: ["V = l × w × h", "4 × 3 × 5 = 60", "60 cm³"],
    alt: ["4 × 3 = 12", "12 × 5 = 60", "60 cm³"],
    slip: ["4 × 3 = 12", "12 × 5 = 50", "50 cm³"],
    copy: ["4 × 3 × 5 = 60", "V = 6 cm³"],
    wrong_op: ["4 + 3 + 5 = 12", "12 cm³"],
    partial: ["4 × 3 = 12"],
    wrong_bare: ["12"],
  },
  // ---------------------------------------------------------------------------
  // Problems 21-30: the FRESH held-out split (added 2026-12-17). Written after
  // problems 11-20 had been graded many times during tuning, so that a final
  // score could be measured on work no instruction was ever tuned against.
  // Never used for tuning; graded once per shipped version.
  {
    n: 21, prompt: "Leo buys 3 notebooks that cost $2.40 each. He pays with a $20 bill. How much change does he get? Show your working.",
    key: "$12.80", method: "multiply 3 x 2.40, then subtract from 20",
    full: ["3 × 2.40 = 7.20", "20 − 7.20 = 12.80", "$12.80"],
    alt: ["2.40 + 2.40 + 2.40 = 7.20", "$20 − $7.20 = $12.80"],
    slip: ["3 × 2.40 = 7.40", "20 − 7.40 = 12.60", "$12.60"],
    copy: ["3 × 2.40 = 7.20", "20 − 7.20 = 12.80", "$21.80"],
    wrong_op: ["3 + 2.40 = 5.40", "20 − 5.40 = 14.60", "$14.60"],
    partial: ["3 × 2.40 = 7.20", "$7.20"],
    wrong_bare: ["$7.20"],
  },
  {
    n: 22, prompt: "A garden is 9 m long and 6 m wide. A fence goes all the way around it. How long is the fence? Show your working.",
    key: "30 m", method: "perimeter = 2 x (length + width)",
    full: ["P = 2 × (9 + 6)", "2 × 15 = 30", "30 m"],
    alt: ["9 + 6 + 9 + 6 = 30", "30 m"],
    slip: ["P = 2 × (9 + 6)", "2 × 15 = 25", "25 m"],
    copy: ["P = 2 × (9 + 6)", "2 × 15 = 30", "fence = 20 m"],
    wrong_op: ["9 × 6 = 54", "54 m"],
    partial: ["9 + 6 = 15", "15 m"],
    wrong_bare: ["54"],
  },
  {
    n: 23, prompt: "Sam's book has 200 pages. He has read 32 pages. If he reads 24 pages a day, how many more days will it take him to finish? Show your working.",
    key: "7 days", method: "subtract 32 from 200, then divide by 24",
    full: ["200 − 32 = 168", "168 ÷ 24 = 7", "7 days"],
    alt: ["24 × 7 = 168", "32 + 168 = 200", "7 days"],
    slip: ["200 − 32 = 178", "178 ÷ 24 ≈ 7.4", "7.4 days"],
    copy: ["200 − 32 = 168", "168 ÷ 24 = 7", "70 days"],
    wrong_op: ["200 + 32 = 232", "232 ÷ 24 ≈ 9.7", "9.7 days"],
    partial: ["200 − 32 = 168", "168 pages left"],
    wrong_bare: ["168"],
  },
  {
    n: 24, prompt: "Mia scored 18 out of 24 on a quiz. What percentage did she score? Show your working.",
    key: "75%", method: "write 18/24 as a fraction or decimal, then convert to a percentage",
    full: ["18/24 = 3/4", "3/4 = 75%", "75%"],
    alt: ["18 ÷ 24 = 0.75", "0.75 × 100 = 75%"],
    slip: ["18 ÷ 24 = 0.7", "0.7 × 100 = 70", "70%"],
    copy: ["18/24 = 3/4", "3/4 = 75%", "57%"],
    wrong_op: ["24 − 18 = 6", "6%"],
    partial: ["18/24 = 3/4"],
    wrong_bare: ["6%"],
  },
  {
    n: 25, prompt: "Two angles of a triangle are 48° and 75°. What is the third angle? Show your working.",
    key: "57°", method: "add the two angles, then subtract from 180",
    full: ["48 + 75 = 123", "180 − 123 = 57", "57°"],
    alt: ["180 − 48 = 132", "132 − 75 = 57", "57°"],
    slip: ["48 + 75 = 113", "180 − 113 = 67", "67°"],
    copy: ["48 + 75 = 123", "180 − 123 = 57", "75°"],
    wrong_op: ["75 − 48 = 27", "27°"],
    partial: ["48 + 75 = 123"],
    wrong_bare: ["123°"],
  },
  {
    n: 26, prompt: "Tom is 3 times as old as his sister. Their ages add up to 32. How old is Tom? Show your working.",
    key: "24", method: "split 32 into 4 equal parts (1 for the sister, 3 for Tom), then take 3 parts",
    full: ["sister = 1 part, Tom = 3 parts", "32 ÷ 4 = 8", "Tom = 3 × 8 = 24"],
    alt: ["x + 3x = 32", "4x = 32, x = 8", "Tom = 24"],
    slip: ["32 ÷ 4 = 9", "Tom = 3 × 9 = 27"],
    copy: ["32 ÷ 4 = 8", "Tom = 3 × 8 = 24", "Tom is 42"],
    wrong_op: ["32 ÷ 3 ≈ 10.7", "Tom is 10.7"],
    partial: ["sister = 1 part, Tom = 3 parts", "32 ÷ 4 = 8"],
    wrong_bare: ["8"],
    answer: ["Tom is 24"],
  },
  {
    n: 27, prompt: "A car uses 6 litres of fuel for every 100 km. How much fuel does it use on a 350 km trip? Show your working.",
    key: "21 litres", method: "350 is 3.5 lots of 100 km, so multiply 6 by 3.5",
    full: ["350 ÷ 100 = 3.5", "3.5 × 6 = 21", "21 litres"],
    alt: ["300 km uses 18 L", "50 km uses 3 L", "18 + 3 = 21 litres"],
    slip: ["350 ÷ 100 = 3.5", "3.5 × 6 = 24", "24 litres"],
    copy: ["350 ÷ 100 = 3.5", "3.5 × 6 = 21", "12 litres"],
    wrong_op: ["350 − 100 = 250", "250 ÷ 6 ≈ 41.7", "41.7 litres"],
    partial: ["350 ÷ 100 = 3.5"],
    wrong_bare: ["3.5"],
  },
  {
    n: 28, prompt: "Work out 4 + 6 × 3 − 8 ÷ 2. Show your working.",
    key: "18", method: "multiply and divide first (6 x 3 and 8 ÷ 2), then add and subtract",
    full: ["6 × 3 = 18", "8 ÷ 2 = 4", "4 + 18 − 4 = 18"],
    alt: ["4 + 18 − 4", "= 22 − 4 = 18"],
    slip: ["6 × 3 = 18", "8 ÷ 2 = 4", "4 + 18 − 4 = 16"],
    copy: ["6 × 3 = 18", "8 ÷ 2 = 4", "4 + 18 − 4 = 18", "answer: 81"],
    wrong_op: ["4 + 6 = 10", "10 × 3 = 30", "30 − 8 = 22", "22 ÷ 2 = 11"],
    partial: ["6 × 3 = 18", "8 ÷ 2 = 4"],
    wrong_bare: ["11"],
    answer: ["18"],
  },
  {
    n: 29, prompt: "A rectangle has an area of 48 cm² and a width of 6 cm. What is its length? Show your working.",
    key: "8 cm", method: "area = length x width, so divide 48 by 6",
    full: ["A = l × w", "48 = l × 6", "l = 48 ÷ 6 = 8", "8 cm"],
    alt: ["6 × 8 = 48", "so length = 8 cm"],
    slip: ["48 = l × 6", "l = 48 ÷ 6 = 9", "9 cm"],
    copy: ["48 = l × 6", "l = 48 ÷ 6 = 8", "length = 80 cm"],
    wrong_op: ["48 − 6 = 42", "42 cm"],
    partial: ["A = l × w", "48 = l × 6"],
    wrong_bare: ["42"],
  },
  {
    n: 30, prompt: "Kai saves $15 a week. He already has $40. How many weeks until he has $130? Show your working.",
    key: "6 weeks", method: "subtract 40 from 130, then divide by 15",
    full: ["130 − 40 = 90", "90 ÷ 15 = 6", "6 weeks"],
    alt: ["40 + 15 × 6 = 40 + 90 = 130", "6 weeks"],
    slip: ["130 − 40 = 80", "80 ÷ 15 ≈ 5.3", "5.3 weeks"],
    copy: ["130 − 40 = 90", "90 ÷ 15 = 6", "9 weeks"],
    wrong_op: ["130 + 40 = 170", "170 ÷ 15 ≈ 11.3", "11.3 weeks"],
    partial: ["130 − 40 = 90", "$90 more"],
    wrong_bare: ["90"],
  },
];

/** All 360 items, with the derived kinds filled in. */
export function items() {
  const out = [];
  for (const p of PROBLEMS) {
    const split = p.n <= 10 ? "dev" : p.n <= 20 ? "test" : "fresh";
    const lines = {
      full: p.full,
      alt: p.alt,
      messy: p.full,
      // A crossed-out wrong attempt, then the correct working.
      crossout: [{ text: p.wrong_op[0], strike: true }, ...p.full],
      // The final answer on its own. Taken from the last line of the full
      // working unless the problem names it: for p16 and p17 that last line
      // was itself working ("8/12 + 3/12 = 11/12", "3 × 6 = 18 girls"), so
      // their "answer only" items showed working and were labelled 2-4.
      // Found and fixed 2026-12-17; see docs/ACCURACY.md.
      answer_only: p.answer ?? [p.full[p.full.length - 1]],
      slip: p.slip,
      copy: p.copy,
      wrong_op: p.wrong_op,
      partial: p.partial,
      wrong_bare: p.wrong_bare,
      blank: [],
      idk: ["idk"],
    };
    for (const [kind, ls] of Object.entries(lines)) {
      const range = p.override?.[kind] ?? MARKING[kind].range;
      out.push({
        id: `p${String(p.n).padStart(2, "0")}-${kind}`,
        problem: p.n,
        split,
        kind,
        prompt: p.prompt,
        answerKey: p.key,
        rubric: rubricFor(p),
        lines: ls,
        messy: kind === "messy",
        range,
        expected: (range[0] + range[1]) / 2,
      });
    }
  }
  return out;
}
