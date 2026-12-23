"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { ROLE_LABELS, ROLE_ORDER, type Role } from "@/domain/enums";
import { DEFAULT_CADENCE_DAYS } from "@/domain/health";
import { updateSettings } from "@/server/actions/settings";
import { act } from "@/lib/act";
import { reportActionError } from "./ActionError";

export function SettingsForm({
  timezone,
  defaultCadences,
  showCadences = true,
}: {
  timezone: string;
  defaultCadences: Partial<Record<Role, number>>;
  /** Per-role default cadences, once roles and custom cadences are unlocked. */
  showCadences?: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [tz, setTz] = useState(timezone);
  // The zone on file can change under an open form: the browser's is taken on the first page of a session.
  // The box follows it unless the owner has typed over it, so Save never puts back a zone they did not pick.
  const [onFile, setOnFile] = useState(timezone);
  if (onFile !== timezone) {
    setOnFile(timezone);
    if (tz === onFile) setTz(timezone);
  }
  const [cad, setCad] = useState<Record<string, string>>(
    Object.fromEntries(ROLE_ORDER.map((r) => [r, defaultCadences[r]?.toString() ?? ""])),
  );
  const [saved, setSaved] = useState(false);

  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const overrides: Record<string, number> = {};
          for (const r of ROLE_ORDER) if (cad[r]) overrides[r] = Number(cad[r]);
          try {
            await act(updateSettings, { timezone: tz, defaultCadences: overrides as Record<Role, number> });
            setSaved(true);
            router.refresh();
          } catch (err) {
            setSaved(false);
            reportActionError(err);
          }
        });
      }}
    >
      <div>
        <label className="label" htmlFor="tz">Timezone</label>
        <input id="tz" className="input max-w-xs" value={tz} onChange={(e) => setTz(e.target.value)} placeholder="America/New_York" />
      </div>
      {showCadences && (
      <fieldset>
        <legend className="label">Default cadence per role (days)</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {ROLE_ORDER.map((r) => (
            <label key={r} className="flex items-center justify-between gap-2 text-sm">
              <span>{ROLE_LABELS[r]}</span>
              <input
                className="input w-28"
                type="number"
                min={1}
                inputMode="numeric"
                placeholder={DEFAULT_CADENCE_DAYS[r]?.toString() ?? "none"}
                value={cad[r]}
                onChange={(e) => setCad({ ...cad, [r]: e.target.value })}
              />
            </label>
          ))}
        </div>
      </fieldset>
      )}
      <div className="flex items-center gap-3">
        <button type="submit" className="btn btn-primary" disabled={pending}>{pending ? "Saving…" : "Save settings"}</button>
        {saved && <span className="text-sm text-muted">Saved</span>}
      </div>
    </form>
  );
}
