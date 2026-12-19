/** Error categories from protocol v1, section 13. */
export type OnceErrorCode =
  | "invalid-token"
  | "unsupported-version"
  | "unsupported-cost-level"
  | "invalid-passphrase"
  | "unexpected-passphrase"
  | "invalid-mime-type"
  | "oversized-payload"
  | "authentication-failure"
  | "malformed-envelope";

export class OnceError extends Error {
  override readonly name = "OnceError";
  readonly code: OnceErrorCode;

  constructor(code: OnceErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}
