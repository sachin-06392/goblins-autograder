-- Goblins auto-grader schema.
--
-- Design note: there is no separate "queue" table. The submissions table *is*
-- the queue -- `status = 'queued'` rows are claimed by workers with
-- SELECT ... FOR UPDATE SKIP LOCKED. One table means a submission and its
-- grading attempt can never disagree about state, and it survives a worker
-- being killed mid-grade (the row simply becomes claimable again once its
-- lease expires). See lib/queue.ts.

-- gen_random_uuid() is built into Postgres 13+, so no extension is required
-- (some managed providers restrict CREATE EXTENSION).

CREATE TABLE IF NOT EXISTS assignments (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title           text        NOT NULL,
  subject         text        NOT NULL DEFAULT 'math',
  grade_level     text        NOT NULL DEFAULT '6',
  -- Private URL the teacher bookmarks. No email auth (explicitly out of scope),
  -- but an unguessable token means a teacher can return on another device and
  -- nobody else can read their class report.
  teacher_token   text        NOT NULL UNIQUE,
  -- Short code students type in. Deliberately short and unambiguous.
  join_code       text        NOT NULL UNIQUE,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS problems (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  assignment_id   uuid        NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
  position        int         NOT NULL,
  prompt          text        NOT NULL,
  answer_key      text,
  -- rubric: [{ id, criterion, points, full, partial, none }]
  -- Stored as jsonb because the teacher edits it freely and we never query
  -- inside it -- it only travels to the grading prompt and back to the UI.
  rubric          jsonb       NOT NULL DEFAULT '[]'::jsonb,
  max_points      numeric     NOT NULL DEFAULT 0,
  UNIQUE (assignment_id, position)
);

CREATE TABLE IF NOT EXISTS students (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  assignment_id   uuid        NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
  display_name    text        NOT NULL,
  -- Cookie value. Lets a student close the tab, switch devices, and resume.
  session_token   text        NOT NULL UNIQUE,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS students_assignment_idx ON students (assignment_id);

CREATE TABLE IF NOT EXISTS submissions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  problem_id      uuid        NOT NULL REFERENCES problems(id) ON DELETE CASCADE,
  student_id      uuid        NOT NULL REFERENCES students(id) ON DELETE CASCADE,

  -- The student's work. image_data_url is the whiteboard PNG; work_text is an
  -- optional typed explanation. Keeping the image in Postgres is a deliberate
  -- take-home shortcut -- see docs/DECISIONS.md for what production would do.
  image_data_url  text,
  work_text       text,

  status          text        NOT NULL DEFAULT 'queued'
                              CHECK (status IN ('queued','grading','graded','failed')),
  attempts        int         NOT NULL DEFAULT 0,
  -- While 'grading': lease expiry -- a row claimed by a worker that dies is
  -- reclaimed after this. While 'queued' after a failed attempt: "not before",
  -- i.e. the retry backoff. NULL means claimable immediately.
  lease_until     timestamptz,

  score           numeric,
  max_score       numeric,
  -- feedback: { summary, criteria: [{ id, awarded, note }] }
  feedback        jsonb,

  -- Observability columns. These are what the load test reads back, and what
  -- makes the ship/no-ship call possible without an external APM.
  grader_mode     text,
  model           text,
  queue_wait_ms   int,
  grade_ms        int,
  error           text,

  created_at      timestamptz NOT NULL DEFAULT now(),
  started_at      timestamptz,
  finished_at     timestamptz,

  UNIQUE (problem_id, student_id)
);

-- The hot path for the worker: find queued (or expired-lease) work, oldest
-- first. Partial index keeps it tiny even when the table is mostly graded rows.
CREATE INDEX IF NOT EXISTS submissions_claimable_idx
  ON submissions (created_at)
  WHERE status IN ('queued','grading');

CREATE INDEX IF NOT EXISTS submissions_student_idx ON submissions (student_id);
CREATE INDEX IF NOT EXISTS submissions_problem_idx ON submissions (problem_id);
CREATE INDEX IF NOT EXISTS submissions_finished_idx ON submissions (finished_at);

-- Teacher-style learning (lib/learning.ts). Added after the first deployment,
-- so as ALTERs: migrate stays safe to re-run on an existing database.
--
-- queued_at:  set when a graded submission is re-queued to be re-marked with
--             the teacher's corrections. It is what queue wait is measured
--             from for a re-mark, and it ranks re-marks behind live work: a
--             student waiting on a first grade never waits behind a re-mark.
-- prev_score: the score before the re-mark, so the teacher can see what
--             changed -- and so a re-mark that fails can put the old grade
--             back instead of turning a marked answer into "needs review".
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS queued_at  timestamptz;
ALTER TABLE submissions ADD COLUMN IF NOT EXISTS prev_score numeric;
