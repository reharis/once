const authority = /^(https?):\/\/(\[[0-9a-f:.]+\]|[a-z0-9.-]+)(?::([0-9]+))?\/?$/i;
const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

function validHost(host: string): boolean {
  // URL validates bracketed IPv6. Reject abbreviated, octal and hex IPv4
  // before URL can silently convert them to a different spelling.
  if (host.startsWith("[")) return true;
  const parts = host.split(".");
  if (/^(?:[0-9]+|0x[0-9a-f]*)$/i.test(parts.at(-1)!)) {
    return parts.length === 4 && parts.every(
      part => /^(0|[1-9][0-9]{0,2})$/.test(part) && Number(part) <= 255,
    );
  }
  return host.length <= 253 && parts.every(part => label.test(part));
}

export function serviceOrigin(value: string): string {
  const match = typeof value === "string" && authority.exec(value);
  if (match) {
    const host = match[2]!.toLowerCase();
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(host);
    if ((match[1]!.toLowerCase() === "https" || local) && validHost(host) &&
        (match[3] === undefined || Number(match[3]) > 0)) {
      try {
        return new URL(value).origin;
      } catch {
        // URL errors can include the supplied value.
      }
    }
  }
  throw new TypeError("Invalid Once service origin");
}
