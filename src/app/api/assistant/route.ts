import { after, NextResponse } from "next/server";
import { pickUpInApp } from "@/agent/app";
import { say } from "@/server/actions/assistant";
import { attempt } from "@/server/actions/attempt";
import { requireUserId } from "@/server/auth";
import { getThread } from "@/server/queries/assistant";

export const dynamic = "force-dynamic";
/** Room for the answer, which is worked out after the response. */
export const maxDuration = 60;

const noStore = { headers: { "cache-control": "no-store" } };

/** The conversation as it stands, for the Assistant page to ask for while an answer is on its way. */
export async function GET(): Promise<Response> {
  const userId = await requireUserId();
  const thread = await getThread();
  // The app was closed, or cut off, before it answered.
  if (thread.stalled) after(() => pickUpInApp(userId));
  return NextResponse.json(thread, noStore);
}

/**
 * Say something. A request of its own and not a server action, because a page
 * sends those one at a time, and connecting a model can take minutes. Only JSON
 * is taken: another site needs leave to send that, which this route never gives.
 */
export async function POST(req: Request): Promise<Response> {
  if (!/^application\/json\b/i.test(req.headers.get("content-type") ?? "")) return NextResponse.json({ error: "json only" }, { status: 415 });
  const body = (await req.json().catch(() => null)) as { text?: unknown; id?: unknown } | null;
  if (typeof body?.text !== "string") return NextResponse.json({ error: "text required" }, { status: 400 });
  return NextResponse.json(await attempt(say, body.text, typeof body.id === "string" ? body.id : undefined), noStore);
}
