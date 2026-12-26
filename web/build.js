import { cpSync, copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { build } from "esbuild";

cpSync("public", "dist", { recursive: true });
const font = "node_modules/@fontsource-variable/space-grotesk";
copyFileSync(font + "/files/space-grotesk-latin-wght-normal.woff2", "dist/space.woff2");
copyFileSync(font + "/LICENSE", "dist/font-license.txt");
await build({ entryPoints: ["app.js"], bundle: true, outfile: "dist/app.js", format: "esm" });

const layout = readFileSync("pages/layout.html", "utf8");
const tool = readFileSync("pages/tool.html", "utf8");
function page(name, title, description, content, extra = "") {
  const values = { title, description, content, extra };
  writeFileSync("dist/" + name + ".html", layout.replace(/{{(\w+)}}/g, (_, key) => values[key]));
}

const script = '<script type="module" src="/app.js"></script>';
page("index", "Once — Share secrets with one-time links",
  "Send passwords, API keys and private text with a one-time link. Once encrypts the text on your device. Add a passphrase for extra protection.",
  tool + readFileSync("pages/home.html", "utf8"), script);
page("s", "Reveal a secret — Once", "Reveal a one-time secret on this device.",
  tool, script + '\n  <meta name="robots" content="noindex, nofollow">');

for (const [name, title, description] of [
  ["security", "Security", "How Once encrypts text, what the server sees and what one-time access means."],
  ["privacy", "Privacy policy", "What the Once demo collects, where data goes and when it is deleted."],
  ["terms", "Terms of use", "Guidelines for using the Once demo and the limits of one-time sharing."],
  ["contact", "Contact", "Get help with Once or report a security concern."],
]) {
  const body = readFileSync("pages/" + name + ".html", "utf8");
  page(name, title + " — Once", description, `
  <header>
    <a href="/"><img src="/once.svg" width="108" height="26" alt="Once"></a>
    <a href="/">Share a secret ↗</a>
  </header>
  <main class="article">
    <h1>${title}</h1>
    ${body}
  </main>`);
}
