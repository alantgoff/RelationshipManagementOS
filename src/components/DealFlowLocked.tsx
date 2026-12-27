import Link from "next/link";
import { levelInfo, LEVELS } from "@/domain/progression";

/** What a deal-flow page says below its level (spec 0003): when the tools arrive, and the two ways to them. */
export function DealFlowLocked({ title = "Deal flow" }: { title?: string }) {
  const at = levelInfo(LEVELS.find((l) => l.unlocks.includes("dealFlow"))?.number ?? 1);
  return (
    <div className="card grid gap-2 max-w-xl" data-testid="deal-flow-locked">
      <h1 className="text-xl font-semibold">{title} unlocks at level {at.number}</h1>
      <p className="text-sm text-muted">
        Start with the founders and investors you need to stay close to; companies and the deal pipeline arrive with &ldquo;{at.name}&rdquo;. Your progress is on{" "}
        <Link href="/" className="underline">This week</Link>, or turn on every feature in <Link href="/settings" className="underline">Settings</Link>.
      </p>
    </div>
  );
}
