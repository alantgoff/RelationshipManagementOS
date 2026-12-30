import postgres from "postgres";

export const E2E_USER = "e2e-user";

/** Empty the e2e database so each run starts from the same state. */
export default async function globalSetup(): Promise<void> {
  const url = process.env.TEST_DATABASE_URL ?? "postgres://rmos:rmos@localhost:5432/rmos_test";
  const sql = postgres(url, { max: 1 });
  try {
    await sql`truncate table model_settings, binding_failures, notification_log, thread_summaries, memory_facts, pending_actions, agent_actions, agent_turns, channel_messages, channel_bindings, follow_ups, reminders, interactions, person_tags, tags, people, companies, user_settings restart identity cascade`;
    // The acceptance suite exercises every feature, so skip the guided ramp; guided-ramp.spec.ts turns it back on.
    await sql`insert into user_settings (user_id, show_all_features) values (${E2E_USER}, true)`;
  } finally {
    await sql.end();
  }
}
