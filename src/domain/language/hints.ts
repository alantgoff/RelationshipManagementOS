import type { FeatureFlags } from "@/domain/progression";

/** What to type, growing with what the owner's level has shown them (specs 0003 and 0006 section 3). */
export function captureHint(f: FeatureFlags, aboutSomeone = false): string {
  const said = aboutSomeone ? ["Coffee yesterday", "send them the memo by Friday"] : ["Coffee with Priya yesterday", "send her the memo by Friday"];
  const examples = [f.followUps ? said.join(", ") : said[0]];
  if (f.roles && !aboutSomeone) examples.push("Met Jane Kim, CEO of Acme, raising a seed");
  if (f.intros) examples.push(aboutSomeone ? "Introduced me to Sam at Halcyon" : "Paul introduced me to Sam at Halcyon");
  return `Try: ${examples.map((e) => `“${e}”`).join(" or ")}`;
}
