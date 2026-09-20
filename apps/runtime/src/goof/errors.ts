/**
 * Thrown before anything is spent, so the screen can say why rather than showing a failure.
 *
 * Lives here, in its own module, so the runtime limits module can extend it without forming a
 * cycle through `goof/generation.ts` — the http layer catches both as `409 Not Available`,
 * and the streaming screen reads them as the same "try again later" shape.
 */
export class GenerationUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GenerationUnavailableError";
  }
}