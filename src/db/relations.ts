import { relations } from "drizzle-orm";
import { followUps, interactions, people, personTags, reminders, tags } from "./schema";

/** How the tables join, for `db.query`. The tables themselves are in schema.ts. */

export const peopleRelations = relations(people, ({ many }) => ({
  interactions: many(interactions, { relationName: "personInteractions" }),
  personTags: many(personTags),
  reminders: many(reminders),
}));

export const tagsRelations = relations(tags, ({ many }) => ({ personTags: many(personTags) }));

export const personTagsRelations = relations(personTags, ({ one }) => ({
  person: one(people, { fields: [personTags.personId], references: [people.id] }),
  tag: one(tags, { fields: [personTags.tagId], references: [tags.id] }),
}));

export const interactionsRelations = relations(interactions, ({ one, many }) => ({
  person: one(people, {
    fields: [interactions.personId],
    references: [people.id],
    relationName: "personInteractions",
  }),
  introducedPerson: one(people, {
    fields: [interactions.introducedPersonId],
    references: [people.id],
    relationName: "introducedPerson",
  }),
  followUps: many(followUps),
}));

export const followUpsRelations = relations(followUps, ({ one }) => ({
  interaction: one(interactions, { fields: [followUps.interactionId], references: [interactions.id] }),
}));

export const remindersRelations = relations(reminders, ({ one }) => ({
  person: one(people, { fields: [reminders.personId], references: [people.id] }),
}));
