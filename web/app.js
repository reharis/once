import { createClient, requiresPassphrase, OnceLimitError } from "../sdks/typescript/src/index.ts";
import "./waves.js";

const $ = selector => document.querySelector(selector);
const form = $("form");
const text = $("textarea");
const lock = $("input[type=checkbox]");
const password = $("input[type=password]");
const error = $("#error");
const action = $("#action");
const receiving = location.pathname === "/s" || location.pathname === "/s.html";
const token = location.hash.slice(1);
// Leave room for the envelope, padding, nonce and tag under the SDK's 1 MiB limit.
const maxBytes = 1000 * 1024;
const encode = new TextEncoder();
let protectedLink = false;

// The expiry extension uses a separate endpoint so a v1-only server cannot
// silently accept a shorter lifetime and keep the secret for longer.
function writer(ttl) {
  return createClient({
    origin: location.origin,
    fetch(url, init) {
      if (url !== location.origin + "/api/v1/create") throw new Error("Unexpected operation");
      const headers = new Headers(init.headers);
      headers.set("Once-TTL", ttl);
      return fetch("/api/expiring/create", { ...init, headers });
    },
  });
}

$("#help").onclick = () => $("dialog").showModal();
$("#close").onclick = () => $("dialog").close();
window.onpagehide = () => {
  form.reset();
  $("pre").textContent = "";
  $("#copy").onclick = null;
};
if (receiving) window.onhashchange = () => location.reload();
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
  $("#size").textContent = bytes >= maxBytes * 0.9 ? Math.ceil(bytes / 1024) + " / 1000 KiB" : "";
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
  const choice = $("#ttl input:checked");
  const { link } = await writer(choice.value).create({
    content: encode.encode(text.value),
    mimeType: "text/plain",
    passphrase,
  });
  $("#lifetime").textContent = "Expires in " + choice.labels[0].textContent + " or on first reveal.";
  $("#lifetime").hidden = false;
  showResult("Your link is ready", passphrase
    ? "Anyone with this link and the passphrase can reveal your secret once. Send the passphrase separately."
    : "Anyone with this link can reveal your secret once.", link);
}

async function reveal(passphrase) {
  const client = createClient({ origin: location.origin });
  const { content, mimeType } = await client.retrieve(token, passphrase);
  history.replaceState(null, "", "/s");
  if (mimeType !== "text/plain") {
    showResult("Unsupported content", "This secret isn’t plain text. The link has been used. Ask the sender to share the secret again as plain text.");
    return;
  }
  showResult("Here’s your secret", "The server has deleted its copy. Save yours before leaving.",
    new TextDecoder("utf-8", { ignoreBOM: true }).decode(content));
}

function failure(err) {
  if (err.code === "invalid-passphrase") return "Use up to 1,024 bytes for the passphrase. Remove any null characters.";
  if (err.code === "rate-limited") return "Too many requests. Wait a moment and try again.";
  if (err.code === "payload-too-large") return "This secret is too large for the server. Shorten it and try again.";
  if (err.code === "not-found") return protectedLink
    ? "Wrong passphrase or secret unavailable. Check with the sender before trying again. Too many wrong attempts can delete the secret."
    : "This secret is unavailable. The link may have expired or been used. Ask the sender for a new link.";
  if (err instanceof OnceLimitError || ["authentication-failure", "malformed-envelope"].includes(err.code))
    return "The secret was retrieved but could not be opened. Ask the sender for a new link.";
  return receiving ? "We couldn’t open the secret. The link may have been used. Ask the sender for a new link."
    : "We couldn’t confirm that the link was created. The server may have saved the encrypted secret. Try creating a new link.";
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
  if (receiving) {
    try {
      protectedLink = requiresPassphrase(token);
    } catch {
      showResult("Invalid link", "Ask the sender for the complete Once link.");
      return;
    }
    heading("Someone shared a secret with you", "You can reveal it only once. Make sure you’re ready.");
    $("#warning").hidden = false;
    $(".primary").setAttribute("aria-describedby", "warning");
    $("#editor").hidden = $("#lock").hidden = true;
    $("#chain").setAttribute("hidden", "");
    $("#password").hidden = !protectedLink;
    action.textContent = "Reveal secret";
  } else {
    updateSize();
  }
  form.hidden = false;
}
start();
