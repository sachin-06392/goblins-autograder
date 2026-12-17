/**
 * Optional: k6 script for the accept path only.
 *
 * `npm run load` (load/run.mjs) is the real test -- it measures submit-to-score,
 * which spans the async queue. This script exists for the narrower question
 * "how many submissions per second can the HTTP layer absorb before it degrades",
 * which is exactly what k6 is good at and what a Node generator is worse at.
 *
 * It needs a fixture to exist first:
 *   curl -XPOST $URL/api/admin/fixture -H "x-worker-secret: $WORKER_SECRET" \
 *     -H 'content-type: application/json' -d '{"students":200,"problems":1}' > fixture.json
 *   k6 run -e URL=$URL -e FIXTURE=fixture.json load/k6-accept.js
 */
import http from "k6/http";
import { check } from "k6";
import { Trend } from "k6/metrics";

const acceptTime = new Trend("accept_time_ms", true);

const URL = __ENV.URL || "http://localhost:3000";
const fixture = JSON.parse(open(__ENV.FIXTURE || "./fixture.json"));

export const options = {
  scenarios: {
    spike: {
      executor: "ramping-arrival-rate",
      startRate: 2,
      timeUnit: "1s",
      preAllocatedVUs: 50,
      maxVUs: 300,
      stages: [
        { target: 5, duration: "20s" },   // class settling in
        { target: 40, duration: "15s" },  // everyone submits problem 1
        { target: 5, duration: "30s" },   // tail
        { target: 80, duration: "20s" },  // push past the expected peak
      ],
    },
  },
  thresholds: {
    "http_req_failed": ["rate<0.001"],
    "accept_time_ms": ["p(95)<800"],
  },
};

// ~140KB synthetic whiteboard, same as the Node harness uses.
const IMAGE =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAJUlEQVR42mNgYGD4z0AswKaAGJ1EmzBqwKgBowaMGjBqwKgBAIzOBQWh3n1CAAAAAElFTkSuQmCC" +
  "A".repeat(140000);

export default function () {
  const student = fixture.students[Math.floor(Math.random() * fixture.students.length)];
  const problemId = fixture.problemIds[Math.floor(Math.random() * fixture.problemIds.length)];

  const res = http.post(
    `${URL}/api/submissions`,
    JSON.stringify({ problemId, imageDataUrl: IMAGE }),
    { headers: { "content-type": "application/json", "x-student-token": student.token } },
  );

  acceptTime.add(res.timings.duration);
  check(res, { "accepted (202)": (r) => r.status === 202 });
}
