import type { Metadata } from "next";
import type { ReactNode } from "react";
import { ClerkProvider } from "@clerk/nextjs";
import { Nav } from "@/components/Nav";
import { RampFooter } from "@/components/RampFooter";
import { clerkEnabled, currentUserId } from "@/server/auth";
import { getProgressFor, type Progress } from "@/server/queries/progress";
import "./globals.css";

export const metadata: Metadata = {
  title: "Relationship OS",
  description: "Stay close to founders, keep deals moving and keep LPs warm.",
};

/** The signed-in owner's progress, for the nav and footer; null when signed out or unavailable. */
async function chromeProgress(): Promise<Progress | null> {
  try {
    const userId = await currentUserId();
    return userId ? await getProgressFor(userId) : null;
  } catch (err) {
    console.error("[nav] progress unavailable", err);
    return null;
  }
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  const progress = await chromeProgress();
  const guided = progress && !progress.showAll && progress.level < progress.maxLevel;
  const body = (
    <html lang="en">
      <body className="min-h-screen antialiased">
        <Nav clerkEnabled={clerkEnabled} features={progress?.features ?? null} settingsAlways={progress?.phoneConnected ?? false} />
        <main className="mx-auto w-full max-w-5xl px-4 py-6">{children}</main>
        {guided && <RampFooter level={progress.level} maxLevel={progress.maxLevel} levelName={progress.current.name} />}
      </body>
    </html>
  );
  return clerkEnabled ? <ClerkProvider>{body}</ClerkProvider> : body;
}
