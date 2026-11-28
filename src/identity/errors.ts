export type IdentityErrorCode = "JOIN_FAILED" | "INVALID_PAIRING_CODE" | "PAIRING_TIMEOUT" | "PAIRING_REJECTED" | "PAIRING_INVALID_DELEGATION";

/** Same `code`/`message`/`details` contract as mistai's MistaiError for pairing failures. */
export class IdentityError extends Error {
  readonly code: IdentityErrorCode;
  readonly details?: Record<string, unknown>;
  constructor(code: IdentityErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "IdentityError";
    this.code = code;
    this.details = details;
  }
}
