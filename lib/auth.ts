/**
 * Shared-secret check for the operational endpoints (/api/worker,
 * /api/admin/*).
 *
 * Fails *closed* in production: if WORKER_SECRET was never configured, these
 * endpoints are locked rather than open. An unset variable is the most likely
 * misconfiguration of a fresh deployment, and "anyone can create a 500-student
 * load-test class" is not a good default for it. Local dev with no secret stays
 * frictionless.
 */
export function secretOk(provided: string | null | undefined): boolean {
  const expected = process.env.WORKER_SECRET;
  if (!expected) return process.env.NODE_ENV !== "production";
  return provided === expected;
}
