"use server";

import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db/client";
import { people } from "@/db/schema";
import { requireUserId } from "@/server/auth";
import { cadenceClock } from "@/server/people-helpers";
import { revalidateApp } from "@/server/revalidate";
import { uuid } from "@/server/validation";
import { UserError } from "@/server/user-error";

const cadenceInput = z.number().int().min(1).max(3650);

/**
 * The one-tap "Use every 6 weeks" on a suggested schedule (spec 0005). Sets the
 * schedule to `to` only while it is still `from` (null: none set), so a tap on
 * a stale page (another tab, or the agent, already changed it) changes nothing.
 * Returns whether this call changed it and the schedule stored now.
 */
export async function setCadence(
  id: string,
  from: number | null,
  to: number,
): Promise<{ changed: boolean; cadenceDays: number | null }> {
  const userId = await requireUserId();
  uuid.parse(id);
  const toDays = cadenceInput.parse(to);
  const owned = and(eq(people.id, id), eq(people.userId, userId));
  const result = await getDb().transaction(async (tx) => {
    const [row] = await tx.select({ cadenceDays: people.cadenceDays }).from(people).where(owned).for("update");
    if (!row) throw new UserError("Person not found");
    // A change of schedule restarts what the app has learned since (cadence_set_at), so a tap that changes nothing must not count as one.
    if (row.cadenceDays !== from || from === toDays) return { changed: false, cadenceDays: row.cadenceDays };
    await tx.update(people).set({ cadenceDays: toDays, cadenceSetAt: cadenceClock(toDays), updatedAt: new Date() }).where(owned);
    return { changed: true, cadenceDays: toDays };
  });
  if (result.changed) revalidateApp([`/people/${id}`]);
  return result;
}
