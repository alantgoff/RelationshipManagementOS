import { describe, expect, it } from "vitest";
import { draftQuotedBy, HELP_TEXT, parseCommand, type CommandContext } from "@/agent/commands";
import { splitMessage } from "@/agent/text";

const leo = { id: "d-leo", body: "Subject: Acme\nHey Leo, want to co-invest in Acme's seed?" };
const sam = { id: "d-sam", body: "Sam, congrats on the launch! Coffee next week?" };

const LOGGED = "Logged coffee with Priya; deck reminder Friday.";
const idle: CommandContext = { drafts: [], shownDraft: null, lastOutboundAsked: false, recentOutbound: [] };
/** The agent's last message was the Leo draft. */
const justShown: CommandContext = { drafts: [leo], shownDraft: leo, lastOutboundAsked: false, recentOutbound: [leo.body] };
/** One draft waiting, but the conversation moved on since. */
const oneWaiting: CommandContext = { drafts: [leo], shownDraft: null, lastOutboundAsked: false, recentOutbound: [LOGGED, leo.body] };
/** Two drafts waiting, newest first, neither just shown. */
const twoWaiting: CommandContext = { drafts: [sam, leo], shownDraft: null, lastOutboundAsked: false, recentOutbound: [LOGGED, sam.body, leo.body] };
/** No drafts; the agent's last message asked a question. */
const asked: CommandContext = { drafts: [], shownDraft: null, lastOutboundAsked: true, recentOutbound: ["Want me to set a reminder?"] };

describe("parseCommand", () => {
  it("recognizes fixed commands regardless of case and punctuation", () => {
    expect(parseCommand("Help", idle)).toEqual({ kind: "help" });
    expect(parseCommand("?", idle)).toEqual({ kind: "help" });
    expect(parseCommand("STOP", idle)).toEqual({ kind: "stop" });
    expect(parseCommand("start", idle)).toEqual({ kind: "start" });
    expect(parseCommand("brief", idle)).toEqual({ kind: "brief" });
    expect(parseCommand("undo!", idle)).toEqual({ kind: "undo" });
    expect(parseCommand("why?", idle)).toEqual({ kind: "why" });
  });

  it("parses pause durations with a 2h default and a 14-day cap", () => {
    expect(parseCommand("pause", idle)).toEqual({ kind: "pause", minutes: 120 });
    expect(parseCommand("pause 2h", idle)).toEqual({ kind: "pause", minutes: 120 });
    expect(parseCommand("pause 30 min", idle)).toEqual({ kind: "pause", minutes: 30 });
    expect(parseCommand("pause for 3 days", idle)).toEqual({ kind: "pause", minutes: 3 * 24 * 60 });
    expect(parseCommand("snooze 1 week", idle)).toEqual({ kind: "pause", minutes: 7 * 24 * 60 });
    expect(parseCommand("pause 99 weeks", idle)).toEqual({ kind: "pause", minutes: 14 * 24 * 60 });
    expect(parseCommand("pause 3 fortnights", idle)).toBeNull();
  });

  it("does not treat normal sentences as commands", () => {
    expect(parseCommand("stop by Raj's office tomorrow", idle)).toBeNull();
    expect(parseCommand("why did Priya pass?", idle)).toBeNull();
    expect(parseCommand("help me draft a note to Leo", idle)).toBeNull();
    expect(parseCommand("   ", idle)).toBeNull();
  });
});

describe("drafts", () => {
  it("👍 and 'sent' right after a draft log exactly that draft", () => {
    expect(parseCommand("👍", justShown)).toEqual({ kind: "approve", draftId: "d-leo" });
    expect(parseCommand("👍🏽", justShown)).toEqual({ kind: "approve", draftId: "d-leo" });
    expect(parseCommand("Sent", justShown)).toEqual({ kind: "approve", draftId: "d-leo" });
    expect(parseCommand("sent it!", justShown)).toEqual({ kind: "approve", draftId: "d-leo" });
    // The draft shown is the one resolved, even when a newer one is also waiting.
    expect(parseCommand("👍", { ...twoWaiting, shownDraft: leo })).toEqual({ kind: "approve", draftId: "d-leo" });
  });

  it("sends a bare 👍 or 'sent' to the model once the conversation moved on, so it can ask which", () => {
    for (const ctx of [oneWaiting, twoWaiting]) {
      expect(parseCommand("👍", ctx)).toBeNull();
      expect(parseCommand("sent", ctx)).toBeNull();
      expect(parseCommand("skip", ctx)).toBeNull();
      expect(parseCommand("👎", ctx)).toBeNull();
    }
  });

  it("leaves wording feedback ('yes', 'looks good', 'no') to the model", () => {
    for (const ctx of [justShown, oneWaiting]) {
      expect(parseCommand("yes", ctx)).toBeNull();
      expect(parseCommand("looks good", ctx)).toBeNull();
      expect(parseCommand("no", ctx)).toBeNull();
      expect(parseCommand("done", ctx)).toBeNull();
    }
  });

  it("skip/👎 discard the draft just shown; with no draft, words go to the model and emoji are reactions", () => {
    expect(parseCommand("skip", justShown)).toEqual({ kind: "reject", draftId: "d-leo" });
    expect(parseCommand("👎", justShown)).toEqual({ kind: "reject", draftId: "d-leo" });
    expect(parseCommand("sent", idle)).toBeNull();
    expect(parseCommand("skip", idle)).toBeNull();
    expect(parseCommand("👍", idle)).toEqual({ kind: "reaction" });
    expect(parseCommand("👎", idle)).toEqual({ kind: "reaction" });
  });

  it("an emoji answering the agent's question goes to the model", () => {
    expect(parseCommand("👍", asked)).toBeNull();
    expect(parseCommand("🙏", asked)).toBeNull();
    expect(parseCommand("👍", { ...justShown, lastOutboundAsked: true })).toEqual({ kind: "approve", draftId: "d-leo" });
  });

  it("a tapback resolves the draft it quotes, wherever it is in the list", () => {
    expect(parseCommand("Liked “Hey Leo, want to co-invest in Acme's seed?”", twoWaiting)).toEqual({ kind: "approve", draftId: "d-leo" });
    expect(parseCommand("Liked “Subject: Acme Hey Leo, want to co-invest…”", twoWaiting)).toEqual({ kind: "approve", draftId: "d-leo" });
    expect(parseCommand('Loved "Sam, congrats on the launch!…"', twoWaiting)).toEqual({ kind: "approve", draftId: "d-sam" });
    expect(parseCommand("Disliked “Sam, congrats on the launch! Coffee next week?”", twoWaiting)).toEqual({ kind: "reject", draftId: "d-sam" });
    expect(parseCommand("Reacted 👍 to “Hey Leo, want to co-invest”", twoWaiting)).toEqual({ kind: "approve", draftId: "d-leo" });
  });

  it("any other tapback, an un-tap, or one on a non-draft message is a reaction that needs no reply", () => {
    expect(parseCommand(`Liked “${LOGGED}”`, twoWaiting)).toEqual({ kind: "reaction" });
    expect(parseCommand("Emphasized “Logged coffee with Priya…”", twoWaiting)).toEqual({ kind: "reaction" });
    expect(parseCommand("Reacted 👍 to “Want me to set a reminder?”", asked)).toEqual({ kind: "reaction" });
    expect(parseCommand("Laughed at “Hey Leo, want to co-invest”", twoWaiting)).toEqual({ kind: "reaction" });
    expect(parseCommand("Removed a like from “Logged coffee with Priya; deck reminder Friday.”", twoWaiting)).toEqual({ kind: "reaction" });
    expect(parseCommand("Removed an exclamation from “Hey Leo”", idle)).toEqual({ kind: "reaction" });
    expect(parseCommand("❤️", idle)).toEqual({ kind: "reaction" });
    expect(parseCommand("🙏", oneWaiting)).toEqual({ kind: "reaction" });
  });

  it("a message that only starts like a tapback is a request for the model", () => {
    expect(parseCommand('Loved "Sapiens" - Dana recommended it, remind me to thank her Friday', idle)).toBeNull();
    expect(parseCommand("Liked 'the pitch' from Acme today, log a meeting with Sam", idle)).toBeNull();
    expect(parseCommand("Liked “Hey Leo, want to co-invest", twoWaiting)).toBeNull();
  });

  it("text shaped like a tapback that quotes nothing the agent sent is the owner's own words, for the model", () => {
    for (const words of [
      "Loved ‘Sapiens’",
      "Liked 'the pitch'",
      "Liked “the pitch from Acme today…",
      "Emphasized “anything”",
      "Loved “Sapiens” and “Thinking, Fast and Slow”",
      'Liked "the deck Dana sent…"',
      "Questioned “why Halcyon passed”",
      "Reacted 👍 to “Dana's intro to Sam…”",
    ]) {
      expect(parseCommand(words, twoWaiting), words).toBeNull();
      expect(parseCommand(words, idle), words).toBeNull();
    }
  });

  it("a tapback on the agent's own text that quotes something is a reaction", () => {
    const PAUSED = 'Paused for 2 hours. I won\'t message you first until then; text "start" to resume early.';
    const WELCOME = 'You\'re connected. Text me what happened with people ("coffee with Priya, send her the deck Friday") or ask "who\'s going cold?". Text "help" for commands.';
    const sent: CommandContext = { ...oneWaiting, recentOutbound: [PAUSED, HELP_TEXT, WELCOME, leo.body] };
    for (const body of [PAUSED, HELP_TEXT, WELCOME]) {
      expect(parseCommand(`Liked “${body}”`, sent), body).toEqual({ kind: "reaction" });
      expect(parseCommand(`Loved "${body}"`, sent), body).toEqual({ kind: "reaction" });
      expect(parseCommand(`Reacted 😂 to “${body.slice(0, 40)}…”`, sent), body).toEqual({ kind: "reaction" });
      expect(parseCommand(`Laughed at “${body.slice(0, 25)}…”`, sent), body).toEqual({ kind: "reaction" });
      // Nothing the agent sent, nothing to react to.
      expect(parseCommand(`Liked “${body}”`, idle), body).toBeNull();
    }
    // Still the draft it quotes when it opens one.
    expect(parseCommand("Liked “Hey Leo, want to co-invest”", sent)).toEqual({ kind: "approve", draftId: "d-leo" });
  });

  it("a short quote must be a whole message the agent sent", () => {
    const ctx: CommandContext = { ...idle, recentOutbound: ["Done.", "Logged it."] };
    expect(parseCommand("Liked “Done.”", ctx)).toEqual({ kind: "reaction" });
    expect(parseCommand("Liked “Logg…”", ctx)).toBeNull();
    expect(parseCommand("Liked “Logged…”", ctx)).toEqual({ kind: "reaction" });
    expect(parseCommand("Liked “Do”", ctx)).toBeNull();
  });
});

describe("draftQuotedBy", () => {
  it("matches truncated quotes and ignores very short ones", () => {
    expect(draftQuotedBy("Hey Leo, want to…", [sam, leo])).toBe(leo);
    expect(draftQuotedBy("Hey", [sam, leo])).toBeNull();
    expect(draftQuotedBy("Something unrelated entirely", [sam, leo])).toBeNull();
  });
  it("needs the quote to open the draft, one of its lines or one of its bubbles, not just appear in it", () => {
    expect(draftQuotedBy("Coffee next week?", [sam, leo])).toBeNull();
    expect(draftQuotedBy("congrats on the launch", [sam, leo])).toBeNull();
    // A long draft goes out as several bubbles; a tapback on the second quotes its start.
    const long = { id: "d-long", body: `${"Portfolio update. ".repeat(70)}Closing thoughts on the fund.` };
    const [, second] = splitMessage(long.body);
    expect(draftQuotedBy(`${second.slice(0, 30)}…`, [sam, long])).toBe(long);
  });
  it("is ambiguous when the quote opens several drafts", () => {
    const a = { id: "d-a", body: "Subject: LP dinner Oct 12\nHi Leo, join us?" };
    const b = { id: "d-b", body: "Subject: LP dinner Oct 12\nHi Sam, join us?" };
    expect(draftQuotedBy("Subject: LP dinner Oct 12…", [a, b])).toBe("ambiguous");
    const both: CommandContext = { drafts: [a, b], shownDraft: null, lastOutboundAsked: false, recentOutbound: [a.body, b.body] };
    expect(parseCommand("Liked “Subject: LP dinner Oct 12…”", both)).toBeNull();
    expect(parseCommand("Disliked “Subject: LP dinner Oct 12…”", both)).toBeNull();
    // A tapback that resolves nothing needs no answer, however many drafts it could be.
    expect(parseCommand("Emphasized “Subject: LP dinner Oct 12…”", both)).toEqual({ kind: "reaction" });
    expect(draftQuotedBy("Hi Sam, join", [a, b])).toBe(b);
  });
});
