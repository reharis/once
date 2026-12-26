import { once } from "node:events";
import test from "node:test";
import assert from "node:assert/strict";
import { createClient } from "../sdks/typescript/src/index.ts";
import { chromium } from "playwright-core";
import { demo } from "./serve.js";

test("create and reveal plain text with and without a passphrase", async t => {
  const server = demo().listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const origin = "http://127.0.0.1:" + server.address().port;
  const browser = await chromium.launch({ channel: "chrome" });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1366, height: 850 } });
  page.setDefaultTimeout(5000);
  let retrieves = 0;
  page.on("request", req => {
    if (req.url().endsWith("/retrieve")) retrieves++;
  });
  const link = async () => {
    await page.click(".primary:visible");
    await page.waitForSelector("#copy");
    return page.textContent("pre");
  };
  await page.goto(origin);
  await page.waitForSelector("textarea");
  const message = "  <script>alert(1)</script>\n🔒 ";
  await page.fill("textarea", message);
  const url = await link();
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.click("#copy");
  await page.getByText("Copied", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), url);
  await page.goto(url);
  await page.waitForSelector("#action");
  assert.equal(retrieves, 0);
  await page.click("#action");
  await page.waitForSelector("pre");
  assert.equal(await page.textContent("pre"), message);
  assert.equal(retrieves, 1);
  await page.goto(url);
  await page.click("#action");
  await page.waitForSelector("#error");
  assert.match(await page.textContent("#error"), /unavailable/);

  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto(origin);
  await page.waitForSelector("textarea");
  assert.equal(await page.locator("input[type=file], a[download]").count(), 0);
  assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
  await page.fill("textarea", message);
  await page.check("input[type=checkbox]");
  await page.fill("input[type=password]", "sample");
  await page.goto(await link());
  await page.fill("input[type=password]", "wrong");
  await page.click("#action");
  await page.waitForSelector("#error");
  assert.match(await page.textContent("#error"), /Wrong passphrase/);
  await page.fill("input[type=password]", "sample");
  await page.click("#action");
  await page.waitForSelector("pre");
  assert.equal(await page.textContent("pre"), message);

  const binary = await createClient({ origin }).create({
    content: new Uint8Array([0, 255]), mimeType: "application/octet-stream",
  });
  await page.goto(binary.link);
  await page.getByText(/only displays plain text/).waitFor();
  await page.click("#action");
  await page.getByText("Unsupported content").waitFor();
  assert.equal(await page.isVisible("pre"), false);
  assert.equal(await page.isVisible("#copy"), false);
});
