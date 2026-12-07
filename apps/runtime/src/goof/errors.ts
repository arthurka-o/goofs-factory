/** Thrown before any generation work is spent, so no partial work or cost is incurred. */
export class GenerationUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GenerationUnavailableError";
  }
}