import Link from "next/link";
import type { ReactNode } from "react";
import { LEVELS, type Feature } from "@/domain/progression";

/** What a page says below its level (spec 0003): when its tools arrive, and the two ways to them. `children` ends just before the level's name. */
export function Locked({ feature, title, testId, children }: { feature: Feature; title: string; testId?: string; children: ReactNode }) {
  const at = LEVELS.find((l) => l.unlocks.includes(feature)) ?? LEVELS[0];
  return (
    <div className="card grid gap-2 max-w-xl" data-testid={testId}>
      <h1 className="text-xl font-semibold">{title} unlocks at level {at.number}</h1>
      <p className="text-sm text-muted">
        {children} &ldquo;{at.name}&rdquo;. Your progress is on{" "}
        <Link href="/" className="underline">This week</Link>, or turn on every feature in <Link href="/settings" className="underline">Settings</Link>.
      </p>
    </div>
  );
}

export function DealFlowLocked({ title = "Deal flow" }: { title?: string }) {
  return (
    <Locked feature="dealFlow" title={title} testId="deal-flow-locked">
      Start with the founders and investors you need to stay close to; companies and the deal pipeline arrive with
    </Locked>
  );
}
