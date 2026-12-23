import Link from "next/link";
import { UserButton } from "@clerk/nextjs";
import type { FeatureFlags } from "@/domain/progression";

/** Navigation grows with the guided ramp: Deals, Companies, Import and Settings appear once unlocked (specs 0003, 0007). */
export function Nav({ clerkEnabled, features, settingsAlways = false }: { clerkEnabled: boolean; features: FeatureFlags | null; settingsAlways?: boolean }) {
  const links = [
    { href: "/", label: "This week" },
    ...(features?.dealFlow ? [{ href: "/deals", label: "Deals" }] : []),
    { href: "/people", label: "People" },
    ...(features?.dealFlow ? [{ href: "/companies", label: "Companies" }] : []),
    ...(features?.import ? [{ href: "/import", label: "Import" }] : []),
    // With a phone connected, Settings stays reachable at any level, so Pause and Disconnect do too.
    ...(features?.settings || features?.agent || settingsAlways ? [{ href: "/settings", label: "Settings" }] : []),
  ];
  return (
    <header className="border-b border-border bg-card">
      <nav className="mx-auto flex w-full max-w-5xl items-center gap-1 px-4 py-2 overflow-x-auto" aria-label="Main">
        <Link href="/" className="mr-3 shrink-0 font-semibold tracking-tight">
          Relationship OS
        </Link>
        {links.map((l) => (
          <Link
            key={l.href}
            href={l.href}
            className="shrink-0 rounded-md px-3 py-2 text-sm text-muted hover:text-foreground hover:bg-background"
          >
            {l.label}
          </Link>
        ))}
        <span className="ml-auto shrink-0 flex items-center">
          {clerkEnabled ? <UserButton /> : <span className="text-xs text-muted">dev user</span>}
        </span>
      </nav>
    </header>
  );
}
