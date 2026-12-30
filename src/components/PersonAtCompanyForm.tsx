"use client";

import type { ComponentProps } from "react";
import type { Role } from "@/domain/enums";
import { emptyPerson, PersonForm } from "./PersonForm";

interface Props extends Omit<ComponentProps<typeof PersonForm>, "initial"> {
  /** The company's name as it is spelled on its record. */
  company: string;
  /** Roles ticked to begin with. */
  roles: Role[];
}

/**
 * The new-person form with the company already filled in. A client component
 * because the blank form's values live in one: a server page can hand them on
 * but cannot read them to add a company.
 */
export function PersonAtCompanyForm({ company, roles, ...form }: Props) {
  return <PersonForm {...form} initial={{ ...emptyPerson, company, roles }} />;
}
