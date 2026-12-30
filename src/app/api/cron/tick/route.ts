import { NextResponse } from "next/server";
import { appDeps } from "@/agent/app";
import { defaultAgentDeps } from "@/agent/runtime";
import { runBriefTick, TICK_BUDGET_MS, tickOwner } from "@/agent/tick";
import { channelConfigured, getChannelAdapter } from "@/channels";
import { safeEqual } from "@/lib/crypto";
import { onOwnComputer, ownComputerUserId } from "@/server/auth";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * Scheduled tick, every ~15 minutes (GitHub Actions, Vercel Cron or the Mac
 * app), sending `Authorization: Bearer $CRON_SECRET`. Sends due morning briefs
 * to connected phones, and writes one in the app on the owner's own computer.
 * `?dryRun=1` composes briefs and returns them without sending.
 */
async function handle(req: Request): Promise<Response> {
  const secret = process.env.CRON_SECRET;
  const auth = req.headers.get("authorization") ?? "";
  if (!secret || !safeEqual(auth, `Bearer ${secret}`)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const byPhone = channelConfigured();
  const inApp = onOwnComputer();
  if (!byPhone && !inApp) return NextResponse.json({ error: "channel not configured" }, { status: 503 });
  const dryRun = new URL(req.url).searchParams.get("dryRun") === "1";
  const results = byPhone ? await runBriefTick(defaultAgentDeps(getChannelAdapter()), { dryRun }) : [];
  const owner = ownComputerUserId();
  // A connected phone gets the brief itself: one a day, in one place.
  if (inApp && !results.some((r) => r.userId === owner)) results.push(await tickOwner(appDeps(), owner, "", Date.now() + TICK_BUDGET_MS, { dryRun }));
  return NextResponse.json({ ok: true, dryRun, results });
}

export const GET = handle;
export const POST = handle;
