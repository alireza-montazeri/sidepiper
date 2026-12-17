/** A refusal, with a message written for the user. Anything else that is thrown is a fault in the server. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
