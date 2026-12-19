/** A protocol error that becomes a non-2xx JSON response: `{ error, code, ...extra }`. */
export class SyncError extends Error {
  constructor(
    readonly status: 400 | 403 | 409,
    readonly code: string,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "SyncError";
  }

  body(): Record<string, unknown> {
    return { error: this.message, code: this.code, ...this.extra };
  }
}

/** A single mutation failed validation: it is skipped (and still counted), never fatal. */
export class InvalidMutation extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidMutation";
  }
}
