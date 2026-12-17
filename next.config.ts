import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Note: submissions carry a whiteboard PNG as a data URL, but these are Route
  // Handlers, not Server Actions, so the 1MB Server Action body limit does not
  // apply. Size is enforced explicitly in app/api/submissions/route.ts via
  // MAX_IMAGE_BYTES, which returns a real 413 instead of a framework error.
  //
  // GRADER_MODE is deliberately *not* exposed here as a NEXT_PUBLIC_ build-time
  // value -- components/Brand.tsx reads it at request time so the "mock grader"
  // banner cannot go stale after an env change without a redeploy.
};

export default nextConfig;
