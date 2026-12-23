import { notFound } from "next/navigation";
import { emptyPerson, PersonForm } from "@/components/PersonForm";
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
  const roles = features.roles && company.kind === "startup" ? (["founder"] as const) : [];
  return (
    <div className="grid gap-4">
      <header>
        <h1 className="text-xl font-semibold">New person at {company.name}</h1>
        <p className="text-sm text-muted">Who you&apos;re talking to there. A deal&apos;s next step belongs to the first founder you add.</p>
      </header>
      <div className="card"><PersonForm initial={{ ...emptyPerson, company: company.name, roles: [...roles] }} cadenceOverrides={overrides} features={features} /></div>
    </div>
  );
}
