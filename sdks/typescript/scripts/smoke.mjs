// Round trips through the installed package. Usage: smoke.mjs <origin>
import { createClient, OnceApiError } from "@reharis/once-sdk";

const once = createClient({ origin: process.argv[2] });
for (const passphrase of [undefined, "sample"]) {
  const { token } = await once.create({
    content: new TextEncoder().encode("hello"), mimeType: "text/plain", passphrase,
  });
  const { content, mimeType } = await once.retrieve(token, passphrase);
  if (new TextDecoder().decode(content) !== "hello" || mimeType !== "text/plain") {
    throw new Error("Wrong content");
  }
  const error = await once.retrieve(token, passphrase).then(() => undefined, e => e);
  if (!(error instanceof OnceApiError) || error.status !== 404) throw new Error("Retrieved twice");
}
console.log("ok");
