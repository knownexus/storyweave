/** Error with a stable machine-readable code; messages never contain canon text or tokens. */
export class StoryError extends Error {
  constructor(code, message, details) {
    super(message);
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

export function fail(code, message, details) {
  throw new StoryError(code, message, details);
}
