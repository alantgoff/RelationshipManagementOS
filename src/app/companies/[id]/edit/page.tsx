import { notFound } from "next/navigation";
import { CompanyForm } from "@/components/CompanyForm";
import { DealFlowLocked } from "@/components/DealFlowLocked";
import { getCompany, listCompaniesForPicker } from "@/server/queries/companies";
import { listPeopleForPicker } from "@/server/queries/people";
import { getProgress } from "@/server/queries/progress";

export const dynamic = "force-dynamic";

export default async function EditCompanyPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { features } = await getProgress();
  if (!features.dealFlow) return <DealFlowLocked />;
  const [detail, people, existing] = await Promise.all([getCompany(id, features), listPeopleForPicker(), listCompaniesForPicker()]);
  if (!detail) notFound();
  const c = detail.company;
  // Whoever sent a deal is never someone at the company itself (spec 0007 section 2), so they are not offered.
  const here = new Set(detail.people.map((p) => p.id));
  const joined = detail.people.find((p) => p.id === c.sourcePersonId);
  return (
    <div className="grid gap-4">
      <h1 className="text-xl font-semibold">Edit {c.name}</h1>
      <div className="card">
        <CompanyForm
          people={people.filter((p) => !here.has(p.id))}
          existing={existing}
          hasDeal={c.dealStage != null}
          sourceName={joined ? `${joined.fullName}, who works here now` : detail.source?.name}
          initial={{
            id: c.id,
            name: c.name,
            kind: c.kind,
            round: c.round ?? "",
            sector: c.sector ?? "",
            domain: c.domain ?? "",
            location: c.location ?? "",
            raising: c.raisingUsd?.toLocaleString("en-US") ?? "",
            sourcePersonId: c.sourcePersonId ?? "",
            notes: c.notes ?? "",
          }}
        />
      </div>
    </div>
  );
}
