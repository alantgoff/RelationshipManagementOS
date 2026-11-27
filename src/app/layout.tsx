import type { Metadata } from "next";
import type { ReactNode } from "react";
import { ClerkProvider } from "@clerk/nextjs";
import { Nav } from "@/components/Nav";
import type { FeatureFlags } from "@/domain/progression";
import { clerkEnabled, currentUserId } from "@/server/auth";
import { getProgressFor } from "@/server/queries/progress";
import "./globals.css";

export const metadata: Metadata = {
  title: "Relationship OS",
  description: "Keep the right people warm.",
};

/** The signed-in owner's unlocked features, for the nav; null when signed out or unavailable. */
async function navFeatures(): Promise<FeatureFlags | null> {
  try {
    const userId = await currentUserId();
    return userId ? (await getProgressFor(userId)).features : null;
  } catch (err) {
    console.error("[nav] progress unavailable", err);
    return null;
  }
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  const features = await navFeatures();
  const body = (
    <html lang="en">
      <body className="min-h-screen antialiased">
        <Nav clerkEnabled={clerkEnabled} features={features} />
        <main className="mx-auto w-full max-w-5xl px-4 py-6">{children}</main>
      </body>
    </html>
  );
  return clerkEnabled ? <ClerkProvider>{body}</ClerkProvider> : body;
}
