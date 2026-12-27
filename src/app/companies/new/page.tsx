import { CompanyForm, emptyCompany } from "@/components/CompanyForm";
import { DealFlowLocked } from "@/components/DealFlowLocked";
import { listCompaniesForPicker } from "@/server/queries/companies";
import { listPeopleForPicker } from "@/server/queries/people";
import { getProgress } from "@/server/queries/progress";

export const dynamic = "force-dynamic";

export default async function NewCompanyPage() {
  const { features } = await getProgress();
  if (!features.dealFlow) return <DealFlowLocked />;
  const [people, existing] = await Promise.all([listPeopleForPicker(), listCompaniesForPicker()]);
  return (
    <div className="grid gap-4">
      <header>
        <h1 className="text-xl font-semibold">New company</h1>
        <p className="text-sm text-muted">A startup you&apos;re looking at, a fund you invest alongside, an LP: anywhere the people you know work.</p>
      </header>
      <div className="card"><CompanyForm initial={emptyCompany} people={people} existing={existing} /></div>
    </div>
  );
}
