export type ErrorCode =
  | "bad_request"
  | "validation_failed"
  | "unauthenticated"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "payload_too_large"
  | "unsupported_media_type"
  | "misdirected_request";

/** An error whose message is safe to show to the (local) client. */
export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
    readonly details?: readonly string[],
    readonly confirmToken?: string,
  ) {
    super(message);
    this.name = "AppError";
  }
}

export const notFound = (what: string): AppError =>
  new AppError(404, "not_found", `${what} not found`);
export const invalid = (message: string, details?: readonly string[]): AppError =>
  new AppError(400, "validation_failed", message, details);
