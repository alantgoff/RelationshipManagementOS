import { ROLE_LABELS, ROLE_ORDER, type Role } from "@/domain/enums";

/** A person's roles and tags as chips. Roles read in the same order as every role list, however they were saved. */
export function RoleChips({ roles, tags = [] }: { roles: Role[]; tags?: string[] }) {
  if (roles.length === 0 && tags.length === 0) return null;
  return (
    <span className="flex flex-wrap gap-1">
      {ROLE_ORDER.filter((r) => roles.includes(r)).map((r) => (
        <span key={r} className="rounded border border-border px-1.5 py-0.5 text-xs text-muted">
          {ROLE_LABELS[r]}
        </span>
      ))}
      {tags.map((t) => (
        <span key={t} className="rounded bg-background px-1.5 py-0.5 text-xs text-muted">
          #{t}
        </span>
      ))}
    </span>
  );
}
