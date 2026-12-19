/** Error with a stable machine-readable code; messages never contain canon text or tokens. */
export class StoryError extends Error {
  constructor(code, message, details, { retryable, retry_after_s } = {}) {
    super(message);
    this.code = code;
    if (details !== undefined) this.details = details;
    if (retryable) this.retryable = true;
    if (retry_after_s !== undefined) this.retry_after_s = retry_after_s;
  }
}

export function fail(code, message, details, options) {
  throw new StoryError(code, message, details, options);
}
