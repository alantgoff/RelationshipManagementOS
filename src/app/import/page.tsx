import { Locked } from "@/components/DealFlowLocked";
import { ImportWizard } from "@/components/ImportWizard";
import { listPeopleWithEmail } from "@/server/queries/people";
import { getProgress } from "@/server/queries/progress";

export const dynamic = "force-dynamic";

export default async function ImportPage() {
  const { features } = await getProgress();
  if (!features.import) {
    return <Locked feature="import" title="Import">Start with a few founders and investors by hand; CSV import arrives with</Locked>;
  }
  const existing = await listPeopleWithEmail();
  return (
    <div className="grid gap-4 max-w-3xl">
      <h1 className="text-xl font-semibold">Import your network from a CSV</h1>
      <ImportWizard existing={existing} />
    </div>
  );
}
