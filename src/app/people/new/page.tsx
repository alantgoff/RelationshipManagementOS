import { emptyPerson, PersonForm } from "@/components/PersonForm";
import { getProgress } from "@/server/queries/progress";
import { getCadenceOverrides } from "@/server/queries/settings";

export const dynamic = "force-dynamic";

export default async function NewPersonPage() {
  const [overrides, { features }] = await Promise.all([getCadenceOverrides(), getProgress()]);
  return (
    <div className="grid gap-4">
      <header>
        <h1 className="text-xl font-semibold">New person</h1>
        <p className="text-sm text-muted">A founder, an investor, an operator, an LP: anyone you need to stay close to.</p>
      </header>
      <div className="card"><PersonForm initial={emptyPerson} cadenceOverrides={overrides} features={features} /></div>
    </div>
  );
}
