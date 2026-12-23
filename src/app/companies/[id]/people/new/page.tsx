import { notFound } from "next/navigation";
import { PersonAtCompanyForm } from "@/components/PersonAtCompanyForm";
import { listCompaniesForPicker } from "@/server/queries/companies";
import { getProgress } from "@/server/queries/progress";
import { getCadenceOverrides } from "@/server/queries/settings";

export const dynamic = "force-dynamic";

/** The person form with the company already filled in: "Add who you're talking to" from a deal or a company page. */
export default async function NewPersonAtCompanyPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [companies, overrides, { features }] = await Promise.all([listCompaniesForPicker(), getCadenceOverrides(), getProgress()]);
  const company = companies.find((c) => c.id === id);
  if (!company) notFound();
  // At a startup the first person is almost always a founder; said only where the owner can see and change it.
  const founder = features.roles && company.kind === "startup";
  return (
    <div className="grid gap-4">
      <header>
        <h1 className="text-xl font-semibold">New person at {company.name}</h1>
        <p className="text-sm text-muted">
          Who you&apos;re talking to there.{features.dealFlow && " A deal's next step belongs to the first founder you add."}
        </p>
      </header>
      <div className="card"><PersonAtCompanyForm company={company.name} roles={founder ? ["founder"] : []} cadenceOverrides={overrides} features={features} companies={companies.map((c) => ({ name: c.name, archived: false }))} /></div>
    </div>
  );
}
