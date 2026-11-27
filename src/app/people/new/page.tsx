import { emptyPerson, PersonForm } from "@/components/PersonForm";
import { getProgress } from "@/server/queries/progress";
import { getCadenceOverrides } from "@/server/queries/settings";

export const dynamic = "force-dynamic";

export default async function NewPersonPage() {
  const [overrides, { features }] = await Promise.all([getCadenceOverrides(), getProgress()]);
  // Before custom cadences unlock, a new person starts at "every month" so they show up on This week.
  const initial = features.customCadence ? emptyPerson : { ...emptyPerson, cadenceDays: "30" };
  return (
    <div className="grid gap-4">
      <h1 className="text-xl font-semibold">New person</h1>
      <div className="card"><PersonForm initial={initial} cadenceOverrides={overrides} features={features} /></div>
    </div>
  );
}
