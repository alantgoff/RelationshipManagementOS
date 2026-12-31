import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test, type Page } from "@playwright/test";
import { createPerson, e2eDb, uniq } from "./helpers";

/** Spec 0010 section 1, against a stand-in for a model provider: it passes the check, then drafts, then answers. */

interface Ask {
  messages: { role: string; content: string | null }[];
  tools?: { function: { name: string } }[];
}
let server: Server;
let address = "";
/** What the owner's person is called, so the stand-in can draft to them. */
let person = { id: "", name: "" };

const call = (name: string, args: object) => ({ role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name, arguments: JSON.stringify(args) } }] });

function answer({ messages, tools }: Ask): object {
  if (tools?.[0]?.function.name === "report_word") return call("report_word", { word: /The word is (\w+)/.exec(messages[0].content ?? "")?.[1] });
  const last = messages.at(-1)!;
  if (last.role === "tool") return { role: "assistant", content: "Here's a draft." };
  const hello = /hello (\w+)/.exec(last.content ?? "");
  if (hello) return { role: "assistant", content: `Hello from the stand-in, ${hello[1]}.` };
  return call("draft_message", { person_id: person.id, channel: "email", intent: "Send the deck", body: `Hi ${person.name}, here is the deck.` });
}

test.beforeAll(async () => {
  server = createServer(async (req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.headers.authorization !== "Bearer good-key") return void res.writeHead(401).end("{}");
    if (req.url === "/v1/models") return void res.end(JSON.stringify({ data: [{ id: "stand-in-1", created: 1 }] }));
    let body = "";
    for await (const chunk of req) body += chunk;
    res.end(JSON.stringify({ model: "stand-in-1", choices: [{ message: answer(JSON.parse(body) as Ask), finish_reason: "stop" }] }));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  address = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});
test.afterAll(async () => {
  server.close();
  // Other specs share this owner: a model still connected would keep Settings in the menu at level 1.
  const sql = e2eDb();
  await sql`delete from model_settings`;
  await sql.end();
});

const box = (page: Page) => page.getByRole("textbox", { name: "Message" });
/** Something the assistant said, wherever it is in the thread: a text another test sent may land after it. */
const said = (page: Page, words: string) => page.getByTestId("from-assistant").filter({ hasText: words }).last();

test("LA-1, LA-3, LA-4, LA-6: connect a model, ask, settle a draft, undo, disconnect", async ({ page }) => {
  const name = uniq("Priya");
  person = { id: await createPerson(page, name), name };

  await page.goto("/assistant");
  await page.getByLabel("Provider").selectOption({ label: "Another provider" });
  await page.getByLabel("Address").fill(address);
  await page.getByLabel("Key", { exact: true }).fill("bad-key");
  await page.getByRole("button", { name: "Find models" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "refused that key" })).toBeVisible();
  await page.getByLabel("Key", { exact: true }).fill("good-key");
  await page.getByRole("button", { name: "Find models" }).click();
  await expect(page.getByLabel("Model (newest first)")).toHaveValue("stand-in-1");
  await page.getByRole("button", { name: "Connect" }).click();
  await expect(page.getByRole("heading", { name: /Connect a model/ })).toHaveCount(0);
  await expect(page.getByText("stand-in-1")).toBeVisible();

  const token = uniq("token").replace(" ", "");
  await box(page).fill(`hello ${token}`);
  await box(page).press("Enter");
  await expect(said(page, `Hello from the stand-in, ${token}.`)).toBeVisible();
  await expect(box(page)).toHaveValue("");
  await box(page).fill(`draft an email to ${name}`);
  await page.getByRole("button", { name: "Send" }).click();
  const draft = said(page, `Draft: an email to ${name}`);
  await expect(draft).toContainText("here is the deck");
  await draft.getByRole("button", { name: "I sent it" }).click();
  await expect(draft).toContainText("Sent");
  await expect(said(page, `Logged as sent to ${name}.`)).toBeVisible();
  await page.goto(`/people/${person.id}`);
  await expect(page.getByText(`Sent: Hi ${name}, here is the deck.`)).toBeVisible();

  await page.goto("/assistant");
  await box(page).fill("undo");
  await box(page).press("Enter");
  await expect(draft.getByRole("button", { name: "I sent it" })).toBeVisible();

  await page.getByRole("link", { name: "Change" }).click();
  await expect(page.getByTestId("model-connected")).toContainText("stand-in-1");
  expect(await page.content()).not.toContain("good-key");
  await page.getByRole("button", { name: "Disconnect" }).first().click();
  await expect(page.getByRole("button", { name: "Find models" })).toBeVisible();
});

test("what the \"What happened?\" box can't read goes to the assistant, unsent", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("textbox", { name: "What happened?" }).fill("who should meet whom at the dinner?");
  await page.getByRole("textbox", { name: "What happened?" }).press("Enter");
  await page.getByRole("link", { name: "Ask your assistant" }).click();
  await expect(box(page)).toHaveValue("who should meet whom at the dinner?");
  await expect(page.getByText("Working on it…")).toHaveCount(0);
  await page.reload();
  await expect(box(page)).toHaveValue("");
});

test("what is typed while a message is on its way is kept, and so is a message that never got there", async ({ page }) => {
  await page.goto("/assistant");
  let online = true;
  await page.route("**/api/assistant", async (route) => {
    if (route.request().method() === "GET") return route.continue();
    await new Promise((done) => setTimeout(done, 400));
    return online ? route.continue() : route.abort();
  });
  const first = uniq("Note");
  await box(page).fill(first);
  await box(page).press("Enter");
  await box(page).pressSequentially("and Priya");
  await expect(page.getByTestId("from-you").filter({ hasText: first })).toBeVisible();
  await expect(box(page)).toHaveValue("and Priya");
  online = false;
  await box(page).press("Enter");
  await box(page).pressSequentially("later");
  await expect(page.getByRole("alert").filter({ hasText: "No connection" })).toBeVisible();
  await expect(box(page)).toHaveValue("and Priya\nlater");
  await expect(box(page)).toBeFocused();
});

test("a message whose answer got lost shows that it arrived, and sending it again does not say it twice", async ({ page }) => {
  await page.goto("/assistant");
  let lose = true;
  await page.route("**/api/assistant", async (route) => {
    if (route.request().method() === "GET" || !lose) return route.continue();
    lose = false;
    await route.fetch();
    await route.abort();
  });
  const note = uniq("Note");
  const shown = page.getByTestId("from-you").filter({ hasText: note });
  await box(page).fill(note);
  await box(page).press("Enter");
  await expect(page.getByRole("alert").filter({ hasText: "No connection" })).toBeVisible();
  await expect(shown).toHaveCount(1);
  await expect(box(page)).toHaveValue(note);
  await box(page).press("Enter");
  await expect(box(page)).toHaveValue("");
  await expect(page.getByRole("alert").filter({ hasText: "No connection" })).toHaveCount(0);
  await expect(shown).toHaveCount(1);
});

test("a long link stays inside the screen", async ({ page }) => {
  await page.goto("/assistant");
  await box(page).fill(`https://docs.example.com/document/d/${"a1B2c3".repeat(40)}/edit`);
  await box(page).press("Enter");
  await expect(page.getByTestId("from-you").filter({ hasText: "docs.example.com" }).last()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
});

test("an answer that arrives while older messages are being read says so, and leaves the page where it is", async ({ page }) => {
  const line = (n: number) => ({ id: `m${n}`, from: n % 2 ? "assistant" : "you", kind: "chat", body: `Line ${n}`, day: "Today", time: "9:00 AM", byPhone: false, undelivered: false });
  let answered = false;
  await page.route("**/api/assistant", (route) =>
    route.fulfill({ json: { messages: Array.from({ length: answered ? 42 : 41 }, (_, n) => line(n)), waiting: !answered, stalled: false, more: false } }),
  );
  await page.goto("/assistant");
  await expect(page.getByText("Working on it…")).toBeInViewport();
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(page.getByText("Line 1", { exact: true })).toBeInViewport();
  answered = true;
  const jump = page.getByRole("button", { name: "New message below" });
  await expect(jump).toBeVisible();
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await jump.click();
  await expect(page.getByText("Line 41", { exact: true })).toBeInViewport();
  await expect(jump).toHaveCount(0);
});

test("the conversation needs the app's own page: another site's request is refused", async ({ request }) => {
  const headers = { host: "evil.test", origin: "http://evil.test" };
  const res = await request.get("/api/assistant", { headers });
  expect(res.status()).toBe(403);
  expect(res.headers()["x-frame-options"]).toBe("DENY");
  // A page's actions also answer at paths that end like a file.
  for (const path of ["/assistant", "/people/x.csv", "/_next/x", "/sign-in/x.html"]) {
    const post = await request.post(path, { headers: { ...headers, "next-action": "0".repeat(42), "content-type": "text/plain" }, data: "[]" });
    expect(post.status(), path).toBe(403);
  }
  expect((await request.post("/api/assistant", { headers: { "content-type": "text/plain" }, data: '{"text":"help"}' })).status()).toBe(415);
});
