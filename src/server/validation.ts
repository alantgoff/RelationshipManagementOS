import { z } from "zod";
import { ASK_KINDS, CANDIDATE_STATES, COMPANY_KINDS, DEAL_SOURCE_QUALITIES, DEAL_STAGES, INTERACTION_TYPES, LP_STAGES, ROLES, ROUNDS } from "@/domain/enums";
import { isValidTimeZone } from "@/lib/time";

const optionalText = z
  .string()
  .trim()
  .max(2000)
  .transform((s) => (s === "" ? null : s))
  .nullable()
  .optional();

export const personInput = z.object({
  fullName: z.string().trim().min(1, "Name is required").max(200),
  preferredName: optionalText,
  email: z
    .string()
    .trim()
    .toLowerCase()
    .max(320)
    .transform((s) => (s === "" ? null : s))
    .pipe(z.email().nullable())
    .nullable()
    .optional(),
  phone: optionalText,
  company: optionalText,
  title: optionalText,
  location: optionalText,
  howWeMet: optionalText,
  notes: z.string().trim().max(20_000).transform((s) => (s === "" ? null : s)).nullable().optional(),
  roles: z.array(z.enum(ROLES)).max(ROLES.length).default([]),
  tags: z.array(z.string().trim().min(1).max(60)).max(50).default([]),
  /** null or undefined = derive from roles */
  cadenceDays: z.coerce.number().int().min(1).max(3650).nullable().optional(),
  lpStage: z.enum(LP_STAGES).nullable().optional(),
  dealSourceQuality: z.enum(DEAL_SOURCE_QUALITIES).nullable().optional(),
  /**
   * On an edit that changes `company`: "rename" renames the company they are linked to, for
   * everyone there; "move" (or nothing) links them to the company of the new name. Never stored.
   */
  companyChange: z.enum(["rename", "move"]).optional(),
  /**
   * On an edit: the company name the form opened with. A form whose company was not touched leaves the
   * link alone, whatever has happened to it since; a rename applies only to the company it named. Never stored.
   */
  companyWas: optionalText,
});
export type PersonInput = z.input<typeof personInput>;
/** A new person has no company to rename, so what an edit says about one is dropped. */
export const newPersonInput = personInput.omit({ companyChange: true, companyWas: true });

/** The company form (spec 0007). The deal's stage, check-back date and pass reason move through the deal actions. */
export const companyInput = z.object({
  name: z.string().trim().min(1, "Name is required").max(200),
  kind: z.enum(COMPANY_KINDS).default("other"),
  domain: optionalText,
  sector: optionalText,
  round: z.enum(ROUNDS).nullable().optional(),
  location: optionalText,
  notes: z.string().trim().max(20_000).transform((s) => (s === "" ? null : s)).nullable().optional(),
  /** What they are raising, in whole US dollars. */
  raisingUsd: z.number().int("Use whole dollars").min(0).nullable().optional(),
  /** Who sent the deal: one of the owner's people. */
  sourcePersonId: z.uuid().nullable().optional(),
});
export type CompanyInput = z.input<typeof companyInput>;

export const dealStageInput = z.enum(DEAL_STAGES);

/** What can travel with a deal's move: the day to check back (tracking) and why it ended (passed, lost). */
export const dealStageOptions = z.object({
  revisitOn: z.iso.date("The check back date must be a real day, written YYYY-MM-DD").nullable().optional(),
  passReason: optionalText,
});

/** What a company needs (spec 0008): the title is the ask in a few words ("VP Sales"). */
export const askFields = z.object({
  kind: z.enum(ASK_KINDS),
  title: z.string().trim().min(1, "Say what they need, in a few words").max(200),
  detail: optionalText,
});
export const askInput = askFields.extend({ companyId: z.uuid() });
export type AskInput = z.input<typeof askInput>;
export type AskFields = z.input<typeof askFields>;

export const candidateStateInput = z.enum(CANDIDATE_STATES);
export const candidateNote = z.string().trim().max(500).transform((s) => (s === "" ? null : s)).nullable().optional();

export const followUpInput = z.object({
  description: z.string().trim().min(1).max(500),
  dueAt: z.coerce.date().nullable().optional(),
});

export const interactionInput = z.object({
  personId: z.uuid(),
  type: z.enum(INTERACTION_TYPES),
  occurredAt: z.coerce.date().optional(),
  summary: z.string().trim().min(1, "Summary is required").max(300),
  notes: z.string().trim().max(20_000).transform((s) => (s === "" ? null : s)).nullable().optional(),
  introducedPersonId: z.uuid().nullable().optional(),
  followUps: z.array(followUpInput).max(20).default([]),
});
export type InteractionInput = z.input<typeof interactionInput>;

export const reminderInput = z.object({
  personId: z.uuid(),
  dueAt: z.coerce.date(),
  reason: z.string().trim().min(1).max(300),
});
export type ReminderInput = z.input<typeof reminderInput>;

export const settingsInput = z.object({
  timezone: z
    .string()
    .trim()
    .min(1, "Enter a timezone, like America/New_York")
    .max(64)
    .refine((tz) => isValidTimeZone(tz), "Unknown timezone; use an IANA name like America/New_York"),
  defaultCadences: z.partialRecord(z.enum(ROLES), z.coerce.number().int().min(1).max(3650)),
});
export type SettingsInput = z.input<typeof settingsInput>;

export const uuid = z.uuid();

/* ───────────── A confirmed sentence (spec 0006 section 3) ───────────── */

const refKey = z.string().min(1).max(200);
const dayInput = z.iso.date();
const spanInput = z.object({ start: z.number().int().min(0), end: z.number().int().min(0) });
const companyFacts = z.object({
  kind: z.enum(COMPANY_KINDS).optional(),
  round: z.enum(ROUNDS).optional(),
  sector: z.string().trim().min(1).max(200).optional(),
  raisingUsd: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
});
const confirmedItem = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("interaction"),
    who: refKey,
    type: z.enum(INTERACTION_TYPES),
    occurredOn: dayInput,
    summary: z.string().trim().min(1).max(300),
    notes: z.string().max(2_000).optional(),
    introducedWho: refKey.optional(),
    followUps: z.array(z.object({ description: z.string().trim().min(1).max(500), dueOn: dayInput.nullable() })).max(20),
    span: spanInput,
  }),
  z.object({ kind: z.literal("reminder"), who: refKey, flavor: z.enum(["promise", "reminder", "waiting_on"]), reason: z.string().trim().min(1).max(300), dueOn: dayInput, span: spanInput }),
  z.object({
    kind: z.literal("complete"),
    who: refKey,
    target: z.object({ table: z.enum(["follow_up", "reminder"]), id: z.uuid(), personId: z.uuid(), text: z.string().max(500), dueOn: dayInput.nullable() }),
    span: spanInput,
  }),
  z.object({ kind: z.literal("fact"), who: refKey, fact: z.string().trim().min(1).max(500), span: spanInput }),
  z.object({ kind: z.literal("company"), company: refKey, set: companyFacts, was: companyFacts, span: spanInput }),
  z.object({ kind: z.literal("employer"), who: refKey, company: refKey, span: spanInput }),
  z.object({
    kind: z.literal("deal"),
    company: refKey,
    stage: z.enum(DEAL_STAGES),
    from: z.enum(DEAL_STAGES).nullable(),
    revisitOn: dayInput.optional(),
    passReason: z.string().trim().min(1).max(2000).optional(),
    source: refKey.optional(),
    byIntro: z.boolean().optional(),
    span: spanInput,
  }),
]);

/** What the owner confirmed, checked again: the ids are resolved against their own records when it is saved. */
export const confirmedPlanInput = z
  .object({
    people: z
      .array(
        z
          .object({
            key: refKey,
            personId: z.uuid().optional(),
            create: z
              .object({
                fullName: z.string().trim().min(1, "Name is required").max(200),
                company: z.string().trim().min(1).max(200).optional(),
                title: z.string().trim().min(1).max(200).optional(),
                roles: z.array(z.enum(ROLES)).max(ROLES.length).optional(),
              })
              .optional(),
            label: z.string().max(400),
          })
          .refine((p) => (p.personId === undefined) !== (p.create === undefined), "Say who this is"),
      )
      .max(20),
    companies: z.array(z.object({ key: refKey, companyId: z.uuid().optional(), label: z.string().trim().min(1).max(200) })).max(20),
    items: z.array(confirmedItem).min(1, "There's nothing to save").max(20, "That's a lot at once. Try a few sentences at a time."),
  })
  .superRefine((plan, ctx) => {
    const people = new Set(plan.people.map((p) => p.key));
    const companies = new Set(plan.companies.map((c) => c.key));
    for (const i of plan.items) {
      const who = ["who" in i ? i.who : undefined, i.kind === "interaction" ? i.introducedWho : undefined, i.kind === "deal" ? i.source : undefined];
      if (who.some((k) => k !== undefined && !people.has(k)) || ("company" in i && !companies.has(i.company))) {
        ctx.addIssue({ code: "custom", message: "That didn't add up. Read it again and save." });
      }
    }
  });
