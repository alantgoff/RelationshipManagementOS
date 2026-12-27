"use server";

import { networkOf } from "@/components/intelligence-view";
import { companyRecord, personRecord } from "@/components/record-view";
import { parseNodeId, type RecordView } from "@/domain/record";
import { intelligenceData } from "@/server/queries/intelligence";
import { nextStepsFor } from "@/server/queries/next-steps";
import { getPerson } from "@/server/queries/person";
import { getProgress } from "@/server/queries/progress";
import { companyHistory, introducedFor } from "@/server/queries/record";

/**
 * One record for the Intelligence panel (spec 0009 section 3), read when the
 * owner opens it. It only reads; every query under it is scoped to the owner.
 * Null when there is no such record of theirs.
 */
export async function readRecord(nodeId: string): Promise<RecordView | null> {
  const node = parseNodeId(nodeId);
  if (!node) return null;
  const now = new Date();
  const { features } = await getProgress();
  const data = await intelligenceData(features, now);
  const { network } = networkOf(data, now);
  const clock = { now, timeZone: data.timeZone };

  if (node.type === "person") {
    const [person, intros] = await Promise.all([getPerson(node.id, now), introducedFor(node.id)]);
    if (!person) return null;
    const steps = await nextStepsFor([person], features, now);
    return personRecord(person, steps.get(person.id)?.[0] ?? null, intros, network, clock);
  }
  const history = await companyHistory(node.id, features, now);
  if (!history || (node.type === "deal" && !history.detail.company.dealStage)) return null;
  return companyRecord(node.type, history, network, clock);
}
