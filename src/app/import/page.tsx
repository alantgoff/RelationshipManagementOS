import Link from "next/link";
import { ImportWizard } from "@/components/ImportWizard";
import { levelInfo, LEVELS } from "@/domain/progression";
import { listPeopleWithEmail } from "@/server/queries/people";
import { getProgress } from "@/server/queries/progress";

export const dynamic = "force-dynamic";

export default async function ImportPage() {
  const { features } = await getProgress();
  if (!features.import) {
    const at = levelInfo(LEVELS.find((l) => l.unlocks.includes("import"))?.number ?? 1);
    return (
      <div className="card grid gap-2 max-w-xl">
        <h1 className="text-xl font-semibold">Import unlocks at level {at.number}</h1>
        <p className="text-sm text-muted">
          Start with a few founders and investors by hand; CSV import arrives with &ldquo;{at.name}&rdquo;. Your progress is on{" "}
          <Link href="/" className="underline">This week</Link>, or turn on every feature in <Link href="/settings" className="underline">Settings</Link>.
        </p>
      </div>
    );
  }
  const existing = await listPeopleWithEmail();
  return (
    <div className="grid gap-4 max-w-3xl">
      <h1 className="text-xl font-semibold">Import your network from a CSV</h1>
      <ImportWizard existing={existing} />
    </div>
  );
}
