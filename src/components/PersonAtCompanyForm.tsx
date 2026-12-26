"use client";

import type { ComponentProps } from "react";
import type { Role } from "@/domain/enums";
import { emptyPerson, PersonForm } from "./PersonForm";

type FormProps = ComponentProps<typeof PersonForm>;

interface Props {
  /** The company's name as it is spelled on its record. */
  company: string;
  /** Roles ticked to begin with. */
  roles: Role[];
  cadenceOverrides: FormProps["cadenceOverrides"];
  features: FormProps["features"];
  companies: FormProps["companies"];
}

/**
 * The new-person form with the company already filled in. A client component
 * because the blank form's values live in one: a server page can hand them on
 * but cannot read them to add a company.
 */
export function PersonAtCompanyForm({ company, roles, cadenceOverrides, features, companies }: Props) {
  return <PersonForm initial={{ ...emptyPerson, company, roles }} cadenceOverrides={cadenceOverrides} features={features} companies={companies} />;
}
