import Link from "next/link";
import { after } from "next/server";
import { answerInApp, appDeps } from "@/agent/app";
import { AssistantChat } from "@/components/AssistantChat";
import { ModelSettings } from "@/components/ModelSettings";
import { encryptionReady } from "@/lib/crypto";
import { requireUserId } from "@/server/auth";
import { getModelStatus, getThread } from "@/server/queries/assistant";

export const dynamic = "force-dynamic";
/** Room for the answer to what is said here, which is worked out after the response. */
export const maxDuration = 60;

export default async function AssistantPage({ searchParams }: { searchParams: Promise<{ ask?: string | string[] }> }) {
  const userId = await requireUserId();
  if (!encryptionReady()) {
    return (
      <div className="grid max-w-2xl gap-4">
        <h1 className="text-xl font-semibold">Assistant</h1>
        <p className="text-sm">What you say here is kept encrypted, and this copy of the app has no key to do that with. Set RMOS_ENCRYPTION_KEY and start it again.</p>
      </div>
    );
  }
  const [{ ask }, thread, model] = await Promise.all([searchParams, getThread(), getModelStatus()]);
  // The app was closed, or cut off, before it answered: pick it up again.
  if (thread.stalled) {
    after(() => answerInApp(appDeps(), userId).catch((err) => console.error("[agent] picking up a waiting message failed", err)));
  }
  const answering = model.saved?.model ?? model.fromEnv;
  return (
    <div className="mx-auto grid w-full max-w-2xl gap-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h1 className="text-xl font-semibold">Assistant</h1>
        {answering && (
          <p className="text-xs text-muted">
            {answering}
            {model.canConnect && <> · <Link href="/settings#assistant" className="underline">Change</Link></>}
          </p>
        )}
      </div>
      {!answering && (
        <section className="card grid gap-3" aria-labelledby="connect">
          <h2 id="connect" className="text-sm font-semibold">Connect a model to ask it anything</h2>
          <p className="text-sm text-muted">Without one it still saves a plain sentence like &ldquo;Lunch with Maya today&rdquo; and answers &ldquo;who needs me?&rdquo;.</p>
          <ModelSettings status={model} />
        </section>
      )}
      <AssistantChat initial={thread} opening={typeof ask === "string" ? ask.slice(0, 2_000) : ""} />
    </div>
  );
}
