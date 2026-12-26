-- Message text belongs only in encrypted storage. Earlier versions kept draft_message arguments, and the raw
-- arguments of calls that failed validation or named an unknown tool (where text may sit under any key), in
-- the plaintext audit log: keep only ids, enums, a short draft intent, and the "[… not stored]" markers the
-- current code writes. (0003 scrubbed only draft bodies; it ships unchanged so databases that applied it run this.)
UPDATE "agent_actions" SET "input" = (
  SELECT coalesce(jsonb_object_agg("key", CASE
    WHEN "key" = 'intent' AND "tool" = 'draft_message' AND jsonb_typeof("value") = 'string' AND length("value" #>> '{}') <= 80 THEN "value"
    WHEN "key" <> 'body' AND jsonb_typeof("value") IN ('number', 'boolean', 'null') THEN "value"
    WHEN "key" <> 'body' AND jsonb_typeof("value") = 'string' AND length("value" #>> '{}') <= 40 AND ("value" #>> '{}') !~ '\s' THEN "value"
    WHEN jsonb_typeof("value") = 'string' AND ("value" #>> '{}') ~ '^\[(\d+ characters, )?not stored\]$' THEN "value"
    ELSE '"[redacted]"'::jsonb
  END), '{}'::jsonb)
  FROM jsonb_each("input")
)
WHERE jsonb_typeof("input") = 'object'
  AND ("tool" = 'draft_message' OR "summary" LIKE '%: invalid arguments' OR "summary" LIKE '%: invalid JSON' OR "summary" LIKE 'Unknown tool %');--> statement-breakpoint
-- A draft's summary ("Drafted a <channel> message to <name>: <intent>") kept the intent in plaintext even when
-- the audit input hid it as too long: drop intents over 80 characters, keeping who it was for.
UPDATE "agent_actions" SET "summary" = left("summary", strpos("summary", ': ') - 1)
WHERE "tool" = 'draft_message' AND "summary" LIKE 'Drafted a % message to %: %'
  AND length("summary") - strpos("summary", ': ') - 1 > 80;
