import { AgentSettings } from "@/components/AgentSettings";
import { GuidedRampSettings } from "@/components/GuidedRampSettings";
import { SettingsForm } from "@/components/SettingsForm";
import type { Role } from "@/domain/enums";
import { getAgentStatus } from "@/server/queries/channel";
import { getProgress } from "@/server/queries/progress";
import { getSettings } from "@/server/queries/settings";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const [s, agent, progress] = await Promise.all([getSettings(), getAgentStatus(), getProgress()]);
  const f = progress.features;
  return (
    <div className="grid gap-6 max-w-2xl">
      <h1 className="text-xl font-semibold">Settings</h1>
      <section className="card grid gap-3" aria-labelledby="ramp">
        <h2 id="ramp" className="text-sm font-semibold">Guided ramp</h2>
        <GuidedRampSettings level={progress.level} maxLevel={progress.maxLevel} levelName={progress.current.name} showAll={progress.showAll} />
      </section>
      {f.settings && (
        <div className="card">
          <SettingsForm
            timezone={s.timezone}
            defaultCadences={s.defaultCadences as Partial<Record<Role, number>>}
            showCadences={f.customCadence && f.roles}
          />
        </div>
      )}
      {(f.agent || progress.phoneConnected) && (
        <section className="card grid gap-3" aria-labelledby="agent">
          <h2 id="agent" className="text-sm font-semibold">Agent</h2>
          <AgentSettings
            configured={agent.configured}
            line={agent.line}
            phoneMasked={agent.phoneMasked}
            connectedAt={agent.connectedAt?.toISOString() ?? null}
            prefs={{ ...agent.prefs, pausedUntil: agent.prefs.pausedUntil?.toISOString() ?? null }}
          />
        </section>
      )}
      {f.settings && (
        <section className="card grid gap-2" aria-labelledby="export">
          <h2 id="export" className="text-sm font-semibold">Export</h2>
          <p className="text-sm text-muted">Download everything you have entered.</p>
          <div className="flex flex-wrap gap-2">
            <a className="btn" href="/api/export?format=json">JSON</a>
            <a className="btn" href="/api/export?format=csv">People CSV</a>
            <a className="btn" href="/api/export?format=companies-csv">Companies CSV</a>
          </div>
        </section>
      )}
    </div>
  );
}
