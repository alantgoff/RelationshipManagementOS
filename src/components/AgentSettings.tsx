"use client";

import { useState } from "react";
import { disconnectPhone, startPhoneBinding, updateAgentSettings } from "@/server/actions/channel";
import { act } from "@/lib/act";
import { Field, useFormAction } from "./FormParts";

interface Props {
  /** Whether to offer texting at all. */
  texting: boolean;
  configured: boolean;
  line: string | null;
  phoneMasked: string | null;
  connectedAt: string | null;
  prefs: { briefTime: string; quietStart: string; quietEnd: string; proactiveEnabled: boolean; dailyUnpromptedLimit: number; pausedUntil: string | null };
}

export function AgentSettings({ texting, configured, line, phoneMasked, connectedAt, prefs }: Props) {
  const { pending, error, run } = useFormAction("Something went wrong");
  const [code, setCode] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [p, setP] = useState({ ...prefs, dailyUnpromptedLimit: String(prefs.dailyUnpromptedLimit) });

  return (
    <div className="grid gap-5">
      {texting && (
        <div className="grid gap-2">
          <h3 className="text-sm font-medium">iMessage line</h3>
          {!configured && (
            <p className="text-sm text-muted">The messaging provider isn&apos;t configured on the server yet (Sendblue keys).</p>
          )}
          {phoneMasked ? (
            <div className="flex flex-wrap items-center gap-3 text-sm">
              <span data-testid="agent-connected">
                Connected to {phoneMasked}
                {connectedAt ? ` since ${new Date(connectedAt).toLocaleDateString()}` : ""}.
              </span>
              <button type="button" className="btn" disabled={pending} onClick={() => run(() => act(disconnectPhone))}>
                Disconnect
              </button>
            </div>
          ) : (
            <div className="grid gap-2 text-sm">
              <p className="text-muted">Connect your phone so you can text the assistant and get your morning brief there.</p>
              {code ? (
                <p data-testid="binding-code">
                  Text <strong className="font-mono text-base">{code}</strong> to {line ?? "the assistant's line"} from your iPhone within 15
                  minutes.
                </p>
              ) : null}
              <button
                type="button"
                className="btn btn-primary w-fit"
                disabled={pending || !configured}
                onClick={() => run(async () => setCode((await act(startPhoneBinding)).code))}
              >
                {code ? "New code" : "Connect my phone"}
              </button>
            </div>
          )}
        </div>
      )}

      <form
        className="grid gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          run(async () => {
            await act(updateAgentSettings, { ...p, dailyUnpromptedLimit: Number(p.dailyUnpromptedLimit) });
            setSaved(true);
          });
        }}
      >
        <h3 className="text-sm font-medium">When it may message you first</h3>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={p.proactiveEnabled} onChange={(e) => setP({ ...p, proactiveEnabled: e.target.checked })} />
          Morning brief and nudges
        </label>
        {p.pausedUntil && new Date(p.pausedUntil) > new Date() && (
          <p className="text-xs text-muted">Paused until {new Date(p.pausedUntil).toLocaleString()}. Saving with this on resumes now.</p>
        )}
        <div className="grid gap-3 sm:grid-cols-4">
          <Field id="briefTime" label="Brief time" type="time" value={p.briefTime} onChange={(x) => setP({ ...p, briefTime: x })} />
          <Field id="quietStart" label="Quiet from" type="time" value={p.quietStart} onChange={(x) => setP({ ...p, quietStart: x })} />
          <Field id="quietEnd" label="Quiet until" type="time" value={p.quietEnd} onChange={(x) => setP({ ...p, quietEnd: x })} />
          <Field id="dailyLimit" label="Max per day" type="number" min={0} max={10} value={p.dailyUnpromptedLimit} onChange={(x) => setP({ ...p, dailyUnpromptedLimit: x })} />
        </div>
        <div className="flex items-center gap-3">
          <button type="submit" className="btn btn-primary" disabled={pending}>Save assistant settings</button>
          {saved && <span className="text-sm text-muted">Saved</span>}
        </div>
      </form>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    </div>
  );
}
