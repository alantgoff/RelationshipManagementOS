"use client";

import { useState } from "react";
import type { ModelChoice } from "@/agent/model";
import { act } from "@/lib/act";
import { connectModel, disconnectModel, findModels } from "@/server/actions/assistant";
import type { ModelStatus } from "@/server/queries/assistant";
import { Field, SelectField, useFormAction } from "./FormParts";

interface Provider {
  id: string;
  label: string;
  baseUrl: string;
  /** Where the owner gets a key; none when the model runs on this computer. */
  keys?: string;
  /** Which of its models to offer first, when one is a safe pick for this work. */
  prefer?: RegExp;
}

const PROVIDERS: Provider[] = [
  { id: "anthropic", label: "Anthropic (Claude)", baseUrl: "https://api.anthropic.com/v1", keys: "https://platform.claude.com/keys/api-keys", prefer: /sonnet/ },
  { id: "openai", label: "OpenAI", baseUrl: "https://api.openai.com/v1", keys: "https://platform.openai.com/api-keys" },
  { id: "openrouter", label: "OpenRouter (many providers)", baseUrl: "https://openrouter.ai/api/v1", keys: "https://openrouter.ai/settings/keys" },
  { id: "ollama", label: "On this computer (Ollama)", baseUrl: "http://localhost:11434/v1" },
  { id: "other", label: "Another provider", baseUrl: "" },
];
const providerFor = (baseUrl: string) => PROVIDERS.find((p) => p.baseUrl === baseUrl) ?? PROVIDERS.at(-1)!;

/** Connect the model that answers (spec 0010): choose a provider, paste a key, pick a model. The key goes to the server and never comes back. */
export function ModelSettings({ status }: { status: ModelStatus }) {
  const { saved, fromEnv, canConnect } = status;
  const [editing, setEditing] = useState(false);
  const { pending, error, run } = useFormAction("Something went wrong. Try again.");

  if (!canConnect) return <p className="text-sm text-muted">{fromEnv ? `Answers come from ${fromEnv}, set on the server.` : "No model is set on the server yet, so the assistant only saves what it can read for certain."}</p>;
  if (saved && !editing) {
    const provider = providerFor(saved.baseUrl);
    return (
      <div className="grid gap-2 text-sm">
        <p data-testid="model-connected">
          Connected to <strong className="font-medium">{saved.model}</strong> {provider.id === "ollama" ? "on this computer" : `at ${provider.id === "other" ? new URL(saved.baseUrl).host : provider.label}`}.
        </p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn" disabled={pending} onClick={() => setEditing(true)}>Change model</button>
          <button type="button" className="btn" disabled={pending} onClick={() => run(() => act(disconnectModel))}>Disconnect</button>
        </div>
        {error && <p role="alert" className="text-red-700">{error}</p>}
      </div>
    );
  }
  return (
    <div className="grid gap-3">
      {fromEnv && !saved && <p className="text-sm text-muted">Using {fromEnv}, set when the app was started. One you connect here is used instead.</p>}
      <ConnectForm saved={saved} onDone={() => setEditing(false)} onCancel={editing ? () => setEditing(false) : undefined} />
    </div>
  );
}

function ConnectForm({ saved, onDone, onCancel }: { saved: ModelStatus["saved"]; onDone: () => void; onCancel?: () => void }) {
  const [provider, setProvider] = useState(saved ? providerFor(saved.baseUrl) : PROVIDERS[0]);
  const [baseUrl, setBaseUrl] = useState(saved?.baseUrl ?? PROVIDERS[0].baseUrl);
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState(saved?.model ?? "");
  /** Null until asked for; empty when the provider lists none, and the name is typed. */
  const [models, setModels] = useState<ModelChoice[] | null>(null);
  /** Why it listed none. */
  const [problem, setProblem] = useState<string>();
  const { pending, error, setError, run } = useFormAction("Something went wrong. Try again.");
  const keySaved = Boolean(saved?.hasKey && saved.baseUrl === baseUrl);

  /** Another provider or key may offer other models. */
  const startOver = () => {
    setModels(null);
    setError(null);
  };
  const find = () =>
    run(async () => {
      const { models: found, problem: why } = await act(findModels, { baseUrl, apiKey });
      setModels(found);
      setProblem(why);
      if (!found.some((m) => m.id === model)) setModel((provider.prefer && found.find((m) => provider.prefer!.test(m.id))?.id) || (found.length === 1 ? found[0].id : ""));
    });
  const connect = () =>
    run(async () => {
      await act(connectModel, { baseUrl, apiKey, model });
      setApiKey("");
      onDone();
    });

  return (
    <form
      className="grid gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!pending) (models ? connect : find)();
      }}
    >
      <SelectField
        id="model-provider"
        label="Provider"
        value={provider.id}
        disabled={pending}
        onChange={(id) => {
          const next = PROVIDERS.find((p) => p.id === id)!;
          setProvider(next);
          setBaseUrl(next.baseUrl);
          // A key for one provider is never sent to another.
          setApiKey("");
          setModel("");
          startOver();
        }}
      >
        {PROVIDERS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
      </SelectField>
      {!provider.keys && (
        <Field id="model-address" label="Address" value={baseUrl} disabled={pending} placeholder="https://…/v1" autoComplete="off" spellCheck={false} onChange={(v) => { setBaseUrl(v); startOver(); }} />
      )}
      {provider.id !== "ollama" && (
        <div className="grid gap-1">
          <Field
            id="model-key"
            label="Key"
            type="password"
            value={apiKey}
            disabled={pending}
            autoComplete="off"
            placeholder={keySaved ? "Saved. Leave empty to keep it." : provider.keys ? "Paste your key" : "Paste your key, if it needs one"}
            onChange={(v) => { setApiKey(v); startOver(); }}
          />
          {provider.keys && <a className="w-fit text-xs text-muted underline" href={provider.keys} target="_blank" rel="noreferrer">Get a key from {provider.label.replace(/ \(.*/, "")}</a>}
        </div>
      )}
      {models && models.length > 0 && (
        <SelectField id="model-name" label="Model (newest first)" value={model} disabled={pending} onChange={setModel}>
          <option value="">Pick one</option>
          {models.map((m) => <option key={m.id} value={m.id}>{m.name ?? m.id}</option>)}
        </SelectField>
      )}
      {models?.length === 0 && (
        <div className="grid gap-1">
          <p role="status" className="text-sm">{problem ?? "This provider lists no models for that key."} If you know the model&apos;s name, type it here.</p>
          <Field id="model-name" label="Model name" value={model} disabled={pending} autoComplete="off" spellCheck={false} onChange={setModel} />
        </div>
      )}
      <p className="text-xs text-muted">
        {provider.id === "ollama"
          ? "Nothing you ask leaves this computer. Smaller models make more mistakes, so check what they save."
          : "What you ask, and the records needed to answer, go to this provider and nowhere else. Your key is kept encrypted on this computer."}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" className="btn btn-primary" disabled={pending || !baseUrl.trim() || (models !== null && !model.trim())}>
          {models ? (pending ? "Checking it works…" : "Connect") : pending ? "Looking…" : "Find models"}
        </button>
        {onCancel && <button type="button" className="btn" disabled={pending} onClick={onCancel}>Cancel</button>}
      </div>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    </form>
  );
}
