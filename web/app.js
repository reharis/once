import { createClient, requiresPassphrase, OnceLimitError } from "../sdks/typescript/src/index.ts";
import "./waves.js";

const $ = selector => document.querySelector(selector);
const form = $("form");
const text = $("textarea");
const lock = $("input[type=checkbox]");
const password = $("input[type=password]");
const error = $("#error");
const action = $("#action");
const receiving = location.pathname === "/s";
const token = location.hash.slice(1);
// Leave room for the envelope, padding, nonce and tag under the SDK's 1 MiB limit.
const maxBytes = 1000 * 1024;
const encode = new TextEncoder();
let client;
let protectedLink = false;

$("#help").onclick = () => $("dialog").showModal();
$("#close").onclick = () => $("dialog").close();
window.onpagehide = () => {
  form.reset();
  $("pre").textContent = "";
  $("#copy").onclick = null;
};
window.onhashchange = () => location.reload();
window.onpageshow = event => {
  if (event.persisted) location.reload();
};

function heading(title, description) {
  $("h1").textContent = title;
  $("#intro").textContent = description;
  $("h1").focus();
}

function updateSize() {
  const bytes = encode.encode(text.value).length;
  $("#size").textContent = Math.ceil(bytes / 1024) + " / 1000 KiB";
  error.textContent = bytes > maxBytes ? "Shorten your text to 1,000 KiB or less." : "";
  return bytes;
}

text.oninput = updateSize;
lock.onchange = () => {
  $("#password").hidden = !lock.checked;
  if (lock.checked) password.focus();
  else password.value = "";
};

function showResult(title, description, value) {
  form.reset();
  form.hidden = true;
  $("#result").hidden = false;
  heading(title, description);
  if (value === undefined) return;
  $("pre").hidden = false;
  $("pre").textContent = value;
  const copy = $("#copy");
  copy.hidden = false;
  const label = receiving ? "Copy secret" : "Copy link";
  copy.textContent = label;
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(value);
      copy.textContent = "Copied";
      setTimeout(() => copy.textContent = label, 2000);
    } catch {
      window.getSelection().selectAllChildren($("pre"));
      error.textContent = "Copy the selected text manually.";
    }
  };
}

async function create(passphrase) {
  const bytes = updateSize();
  if (!bytes) {
    error.textContent = "Enter a secret first.";
    return;
  }
  if (bytes > maxBytes) return;
  const { link } = await client.create({
    content: encode.encode(text.value),
    mimeType: "text/plain",
    passphrase,
  });
  showResult("Your link is ready", passphrase
    ? "Share this link privately. Send the passphrase separately."
    : "Anyone with this link can reveal the secret once.", link);
}

async function reveal(passphrase) {
  const { content, mimeType } = await client.retrieve(token, passphrase);
  history.replaceState(null, "", "/s");
  if (mimeType !== "text/plain") {
    showResult("Unsupported content", "This link has been used. Ask the sender to share the secret again as plain text.");
    return;
  }
  showResult("Secret revealed", "The link is used. Save your copy before leaving this page.",
    new TextDecoder("utf-8", { ignoreBOM: true }).decode(content));
}

function failure(err) {
  if (err.code === "invalid-passphrase") return "Use a passphrase of 1 to 1024 UTF-8 bytes without null characters.";
  if (err.code === "rate-limited") return "Too many requests. Wait before trying again.";
  if (err.code === "payload-too-large") return "This secret exceeds the server’s size limit.";
  if (err.code === "not-found") return protectedLink
    ? "Wrong passphrase or unavailable secret. Repeated wrong attempts can destroy it."
    : "This secret is unavailable. It may have expired or already been revealed.";
  if (err instanceof OnceLimitError || ["authentication-failure", "malformed-envelope"].includes(err.code))
    return "The secret was retrieved but could not be opened. Ask the sender for a new link.";
  return receiving ? "Could not confirm retrieval. The secret may already be gone."
    : "Could not confirm creation. The server may have received the encrypted secret.";
}

form.onsubmit = async event => {
  event.preventDefault();
  const fields = $("fieldset");
  if (fields.disabled || form.hidden) return;
  const needsPassword = receiving ? protectedLink : lock.checked;
  if (needsPassword && !password.value) {
    error.textContent = "Enter the passphrase.";
    password.focus();
    return;
  }
  error.textContent = "";
  fields.disabled = true;
  const label = action.textContent;
  action.textContent = receiving ? "Revealing…" : "Encrypting…";
  try {
    const passphrase = needsPassword ? password.value : undefined;
    await (receiving ? reveal(passphrase) : create(passphrase));
  } catch (err) {
    error.textContent = failure(err);
  } finally {
    fields.disabled = false;
    action.textContent = label;
  }
};

function start() {
  if (!crypto.subtle) {
    heading("Secure connection required", "Use HTTPS or a local loopback address.");
    return;
  }
  client = createClient({ origin: location.origin });
  if (receiving) {
    try {
      protectedLink = requiresPassphrase(token);
    } catch {
      showResult("Invalid link", "Ask the sender for the complete Once link.");
      return;
    }
    heading("A secret for you", "This page only displays plain text. Revealing any secret uses the link, even if the content cannot be displayed.");
    $("#editor").hidden = $("#lock").hidden = $("#chain").hidden = true;
    $("#password").hidden = !protectedLink;
    action.textContent = "Reveal secret";
  } else {
    updateSize();
  }
  form.hidden = false;
}
start();
