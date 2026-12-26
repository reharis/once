const codes = {
  400: "bad-request",
  404: "not-found",
  405: "method-not-allowed",
  409: "conflict",
  413: "payload-too-large",
  415: "unsupported-media-type",
  429: "rate-limited",
  500: "internal-server-error",
  503: "service-unavailable",
} as const;

export type OnceApiErrorCode =
  | (typeof codes)[keyof typeof codes]
  | "unexpected-status"
  | "outcome-unknown";

export class OnceApiError extends Error {
  override readonly name = "OnceApiError";
  readonly code: OnceApiErrorCode;
  /**
   * Null when transport failed and the operation may already have committed.
   * A 5xx status, such as one from a proxy, does not prove that it did not.
   */
  readonly status: number | null;
  /** Delay in seconds. Never replay a request automatically. */
  readonly retryAfterSeconds: number | undefined;

  constructor(response: Pick<Response, "status" | "headers"> | null, options?: ErrorOptions) {
    const status = response?.status ?? null;
    super(status === null ? "Once request outcome unknown" : `Once API returned HTTP ${status}`, options);
    this.status = status;
    this.code = status === null
      ? "outcome-unknown"
      : codes[status as keyof typeof codes] ?? "unexpected-status";
    this.retryAfterSeconds = retryAfter(response?.headers.get("Retry-After"));
  }
}

function retryAfter(value: string | null | undefined): number | undefined {
  if (!value) return undefined;
  if (/^\d+$/.test(value)) {
    const seconds = Number(value);
    return Number.isSafeInteger(seconds) ? seconds : undefined;
  }
  if (!/^[A-Za-z]{3}/.test(value)) return undefined;
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, Math.ceil((date - Date.now()) / 1000)) : undefined;
}
