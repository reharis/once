import { once } from "node:events";
import test from "node:test";
import assert from "node:assert/strict";
import { createClient, seal } from "../sdks/typescript/src/index.ts";
import { chromium } from "playwright-core";
import { demo } from "./serve.js";

// Use an isolated local Wrangler instance for end-to-end checks when requested.
async function browserOrigin(t) {
  const port = process.env.ONCE_WRANGLER_PORT;
  if (port) {
    assert.match(port, /^[0-9]{1,5}$/);
    return "http://127.0.0.1:" + port;
  }
  const server = demo().listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  return "http://127.0.0.1:" + server.address().port;
}

async function pageFor(t, options = {}) {
  const origin = await browserOrigin(t);
  const browser = await chromium.launch({ channel: "chrome" });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1366, height: 850 }, ...options });
  page.setDefaultTimeout(5000);
  return { origin, page };
}

async function createLink(page) {
  await page.click(".primary:visible");
  await page.waitForSelector("#copy");
  return page.textContent("pre");
}

async function waitForError(page) {
  await page.waitForFunction(() => document.querySelector("#error").textContent.trim() !== "");
  assert.ok((await page.textContent("#error")).trim().length > 0);
}

test("create and reveal plain text", async t => {
  const { origin, page } = await pageFor(t);
  await page.goto(origin);
  await page.waitForSelector("textarea");
  assert.equal(await page.inputValue("#ttl input:checked"), "604800");
  await page.focus("#ttl input:checked");
  await page.keyboard.press("ArrowLeft");
  assert.equal(await page.inputValue("#ttl input:checked"), "259200");
  await page.keyboard.press("ArrowRight");
  assert.equal(await page.inputValue("#ttl input:checked"), "604800");
  assert.equal(await page.isVisible("#size"), false);
  const full = "é".repeat(8192);
  await page.fill("#secret", full + "a");
  await page.click("#action");
  await waitForError(page);
  assert.equal(await page.isVisible("#result"), false);
  await page.fill("#secret", full);
  assert.ok(await page.isVisible("#size"));
  const fullUrl = await createLink(page);
  await page.goto(fullUrl);
  await page.click("#action");
  await page.waitForSelector("pre");
  assert.equal(await page.textContent("pre"), full);
});

test("copy the link and reveal once", async t => {
  const { origin, page } = await pageFor(t);
  let retrieves = 0;
  page.on("request", req => {
    if (req.url().endsWith("/retrieve")) retrieves++;
  });
  await page.goto(origin);
  await page.waitForSelector("textarea");
  const message = "  <script>alert(1)</script>\n🔒 ";
  await page.fill("#secret", message);
  await page.click("#help");
  await page.waitForFunction(() => {
    const top = document.querySelector("#about").getBoundingClientRect().top;
    return top >= 0 && top < 100;
  });
  assert.equal(await page.inputValue("#secret"), message);
  assert.equal(await page.isVisible("#size"), false);
  const url = await createLink(page);
  assert.ok(await page.isVisible("#lifetime"));
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.click("#copy");
  await page.waitForFunction(value => navigator.clipboard.readText().then(text => text === value), url);
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), url);
  await page.goto(url);
  await page.waitForSelector("#action");
  assert.equal(retrieves, 0);
  assert.equal(await page.getAttribute('meta[name="robots"]', "content"), "noindex, nofollow");
  await page.click("#action");
  await page.waitForSelector("pre");
  assert.equal(await page.textContent("pre"), message);
  assert.ok(await page.isVisible("#copy"));
  const [guide] = await Promise.all([page.waitForEvent("popup"), page.click("#help")]);
  await guide.waitForURL(origin + "/#about");
  await guide.close();
  assert.equal(await page.textContent("pre"), message);
  assert.equal(retrieves, 1);
  await page.goto(url);
  await page.waitForSelector("#action");
  await page.click("#action");
  await waitForError(page);
  assert.equal(await page.isVisible("pre"), false);
});

test("passphrase protected links work on mobile", async t => {
  const { origin, page } = await pageFor(t, { viewport: { width: 360, height: 740 } });
  await page.goto(origin);
  await page.waitForSelector("textarea");
  assert.equal(await page.locator("input[type=file], a[download]").count(), 0);
  assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
  const message = "  <script>alert(1)</script>\n🔒 ";
  await page.fill("#secret", message);
  await page.check('#ttl input[value="3600"]');
  await page.check("input[type=checkbox]");
  assert.ok(await page.isVisible("#passphrase-note"));
  await page.fill("input[type=password]", "sample");
  const sending = page.waitForRequest("**/api/expiring/create");
  const protectedUrl = await createLink(page);
  assert.equal((await sending).headers()["once-ttl"], "3600");
  assert.ok(await page.isVisible("#lifetime"));
  await page.goto(protectedUrl);
  assert.equal(await page.isVisible("#ttl"), false);
  const reveal = page.locator(".primary:visible");
  assert.equal(await reveal.getAttribute("aria-describedby"), "warning");
  assert.ok(await page.isVisible("#warning"));
  assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
  assert.ok(await page.isVisible("#passphrase-note"));
  await page.fill("input[type=password]", "wrong");
  await page.click("#action");
  await waitForError(page);
  assert.equal(await page.isVisible("pre"), false);
  await page.fill("input[type=password]", "sample");
  await page.click("#action");
  await page.waitForSelector("pre");
  assert.equal(await page.textContent("pre"), message);
});

test("binary secrets are not displayed", async t => {
  const { origin, page } = await pageFor(t);
  const binary = await createClient({ origin }).create({
    content: new Uint8Array([0, 255]), mimeType: "application/octet-stream",
  });
  await page.goto(binary.link);
  await page.waitForSelector("#action");
  assert.ok(await page.isVisible("#warning"));
  await page.click("#action");
  await page.waitForSelector("#result:not([hidden])");
  assert.equal(await page.isVisible("pre"), false);
  assert.equal(await page.isVisible("#copy"), false);
  assert.equal(await page.textContent("#error"), "");
});

test("pages work without scripts on mobile", async t => {
  const { origin, page } = await pageFor(t, { javaScriptEnabled: false, viewport: { width: 320, height: 700 } });
  for (const path of ["/", "/security", "/privacy", "/terms", "/contact"]) {
    const response = await page.goto(origin + path);
    assert.equal(response.status(), 200);
    assert.ok(await page.title());
    assert.ok(await page.getAttribute('meta[name="description"]', "content"));
    assert.equal(await page.getAttribute("footer a:last-child", "href"), "https://github.com/reharis/once");
    assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth), path);
    if (path === "/") {
      assert.ok(await page.isVisible("#open-source"));
      await page.locator("summary").first().click();
      assert.ok(await page.isVisible("details[open] p"));
    }
  }
  for (const mailbox of ["hi", "security"]) {
    assert.ok(await page.isVisible(`a[href="mailto:${mailbox}@reharis.com"]`));
  }
});

test("server enforces every lifetime and rejects missing or invalid choices", async t => {
  let now = 100000;
  const server = demo(() => now).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const origin = "http://127.0.0.1:" + server.address().port;
  const client = createClient({ origin });
  async function create(seconds, expected = 201) {
    const { token, lookupKey, verifier, blob } = await seal({
      content: new Uint8Array([65]), mimeType: "text/plain",
    });
    const headers = { "Content-Type": "application/octet-stream" };
    if (seconds !== undefined) headers["Once-TTL"] = String(seconds);
    const res = await fetch(origin + "/api/expiring/create", {
      method: "POST", headers, body: Buffer.concat([lookupKey, verifier, blob]),
    });
    assert.equal(res.status, expected);
    return token;
  }
  for (const seconds of [undefined, 0, 3599, 604801, "3600.0", "3600,86400"]) {
    await create(seconds, 400);
  }
  for (const seconds of [3600, 86400, 259200, 604800]) {
    const live = await create(seconds);
    const stale = await create(seconds);
    now += seconds * 1000 - 1;
    assert.equal((await client.retrieve(live)).content[0], 65);
    now++;
    await assert.rejects(client.retrieve(stale), { status: 404 });
  }
});
