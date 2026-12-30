import Link from "next/link";
import { UserButton } from "@clerk/nextjs";
import type { FeatureFlags } from "@/domain/progression";

interface NavProps {
  clerkEnabled: boolean;
  features: FeatureFlags | null;
  /** The assistant is unlocked, or a model is connected (spec 0010). */
  assistant: boolean;
  phoneConnected: boolean;
}

/** Navigation grows with the guided ramp: Deals, Portfolio, Companies, Intelligence, Assistant, Import and Settings appear once unlocked (specs 0003, 0007, 0008, 0009). */
export function Nav({ clerkEnabled, features, assistant, phoneConnected }: NavProps) {
  const links = [
    { href: "/", label: "This week" },
    ...(features?.dealFlow ? [{ href: "/deals", label: "Deals" }] : []),
    ...(features?.portfolio ? [{ href: "/portfolio", label: "Portfolio" }] : []),
    { href: "/people", label: "People" },
    ...(features?.dealFlow ? [{ href: "/companies", label: "Companies" }, { href: "/intelligence", label: "Intelligence" }] : []),
    ...(assistant ? [{ href: "/assistant", label: "Assistant" }] : []),
    ...(features?.import ? [{ href: "/import", label: "Import" }] : []),
    // With a phone or a model connected, Settings stays reachable at any level, so Pause and Disconnect do too.
    ...(features?.settings || assistant || phoneConnected ? [{ href: "/settings", label: "Settings" }] : []),
  ];
  return (
    <header className="border-b border-border bg-card">
      {/* On a phone the links get a row of their own, which wraps onto a second when they outgrow it, so none is ever off the edge; from sm up it is one row. */}
      <nav className="mx-auto flex w-full max-w-5xl flex-wrap items-center gap-x-1 px-4 py-2" aria-label="Main">
        <Link href="/" className="mr-3 shrink-0 font-semibold tracking-tight">
          Relationship OS
        </Link>
        <span className="ml-auto flex shrink-0 items-center sm:order-last">
          {clerkEnabled ? <UserButton /> : <span className="text-xs text-muted">{process.env.NODE_ENV === "production" ? "On this computer" : "dev user"}</span>}
        </span>
        <div className="-mx-2 flex w-full flex-wrap items-center gap-x-1 sm:mx-0 sm:w-auto">
          {links.map((l) => (
            <Link
              key={l.href}
              href={l.href}
              className="shrink-0 rounded-md px-2 py-2 text-sm text-muted hover:text-foreground hover:bg-background sm:px-2.5"
            >
              {l.label}
            </Link>
          ))}
        </div>
      </nav>
    </header>
  );
}
