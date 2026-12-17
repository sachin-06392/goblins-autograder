import { after, NextRequest, NextResponse } from "next/server";
import { drain } from "@/lib/queue";
import { kickWorker } from "@/lib/kick";
import { secretOk } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Vercel caps function duration; the drain budget must stay comfortably under
// it so we always return a report instead of being killed mid-grade.
export const maxDuration = 60;

function authorised(req: NextRequest): boolean {
  // Vercel Cron authenticates with `Authorization: Bearer $CRON_SECRET`. The
  // `x-vercel-cron` header some examples check is just a header -- anyone can
  // send it -- so it is deliberately not trusted here.
  const cron = process.env.CRON_SECRET;
  if (cron && req.headers.get("authorization") === `Bearer ${cron}`) return true;
  return secretOk(req.headers.get("x-worker-secret"));
}

async function handle(req: NextRequest) {
  if (!authorised(req)) {
    return NextResponse.json({ error: "unauthorised" }, { status: 401 });
  }

  const concurrency = Number(req.nextUrl.searchParams.get("concurrency") ?? 0) || undefined;
  const budgetMs = Number(req.nextUrl.searchParams.get("budgetMs") ?? 0) || undefined;

  try {
    const report = await drain({ concurrency, budgetMs });

    // A drain stops when its time budget runs out, which on serverless is well
    // before a big backlog is cleared. If work is still waiting, hand over to a
    // fresh invocation rather than leaving it for the next cron tick -- found
    // the hard way: the first burst test left a third of a class ungraded for
    // minutes, because once the burst was over nothing started another drain.
    // Out of time with work left: hand off to a fresh drain. Not when this one
    // yielded to drains already at the ceiling -- they hand off themselves.
    if (report.remaining > 0 && !report.yielded) {
      const origin = req.nextUrl.origin;
      after(() => kickWorker(origin, "chain"));
    }

    return NextResponse.json(report, { headers: { "cache-control": "no-store" } });
  } catch (err: any) {
    console.error("drain failed", err);
    return NextResponse.json({ error: String(err?.message ?? err) }, { status: 500 });
  }
}

export const POST = handle;
// GET so Vercel Cron (which issues GETs) can drive the same code path.
export const GET = handle;
