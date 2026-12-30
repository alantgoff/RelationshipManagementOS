import { NextResponse } from "next/server";
import { getThread } from "@/server/queries/assistant";

export const dynamic = "force-dynamic";

/** The conversation as it stands, for the Assistant page to ask for while an answer is on its way. */
export async function GET(): Promise<Response> {
  return NextResponse.json(await getThread(), { headers: { "cache-control": "no-store" } });
}
