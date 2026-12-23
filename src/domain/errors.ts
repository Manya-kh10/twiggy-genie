/** A rule of the business was hit. The code is stable, and the message is safe to show to a user or a model. */
export class DomainError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details: Record<string, unknown> = {},
    readonly httpStatus = 422,
  ) {
    super(message);
  }
}

export const notFound = (what: string) => new DomainError("NOT_FOUND", `${what} was not found.`, {}, 404);
