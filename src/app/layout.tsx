import type { Metadata } from "next";
import type { ReactNode } from "react";
import { ClerkProvider } from "@clerk/nextjs";
import { ActionErrorToast } from "@/components/ActionError";
import { Nav } from "@/components/Nav";
import { RampFooter } from "@/components/RampFooter";
import { TimezoneAdopter } from "@/components/TimezoneAdopter";
import { clerkEnabled, currentUserId } from "@/server/auth";
import { getProgressFor, type Progress } from "@/server/queries/progress";
import { getTimezoneChoice } from "@/server/queries/settings";
import "./globals.css";

export const metadata: Metadata = {
  title: "Relationship OS",
  description: "Stay close to founders, keep deals moving and keep LPs warm.",
};

interface Chrome {
  progress: Progress;
  /** The timezone to offer the browser's against, while the owner has not picked one in Settings; null once they have. */
  adoptOver: string | null;
}

/** What the signed-in owner's chrome needs: progress for the nav and footer, and their timezone choice. Null when signed out or unavailable. */
async function chrome(): Promise<Chrome | null> {
  try {
    const userId = await currentUserId();
    if (!userId) return null;
    // Signed in, so the owner-scoped read resolves to the same owner and never redirects.
    const [progress, zone] = await Promise.all([getProgressFor(userId), getTimezoneChoice()]);
    return { progress, adoptOver: zone.chosen ? null : zone.timezone };
  } catch (err) {
    console.error("[nav] progress unavailable", err);
    return null;
  }
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  const owner = await chrome();
  const progress = owner?.progress ?? null;
  const guided = progress && !progress.showAll && progress.level < progress.maxLevel;
  const body = (
    <html lang="en">
      <body className="min-h-screen antialiased">
        {owner?.adoptOver != null && <TimezoneAdopter current={owner.adoptOver} />}
        <Nav clerkEnabled={clerkEnabled} features={progress?.features ?? null} assistant={progress?.assistant ?? false} phoneConnected={progress?.phoneConnected ?? false} />
        <main className="mx-auto w-full max-w-5xl px-4 py-6">{children}</main>
        {guided && <RampFooter level={progress.level} maxLevel={progress.maxLevel} levelName={progress.current.name} />}
        <ActionErrorToast />
      </body>
    </html>
  );
  return clerkEnabled ? <ClerkProvider>{body}</ClerkProvider> : body;
}
