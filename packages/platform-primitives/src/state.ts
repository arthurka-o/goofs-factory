/**
 * A goof's working copy of its own state. The platform holds it, versions it, persists it,
 * and broadcasts it — and never reads inside it. `TState` is the goof's own type; from this
 * file's point of view it is an opaque record.
 */
export class GoofStateHandle<TState> {
  private current: TState;

  constructor(
    initial: TState,
    private readonly onChange: (next: TState) => void | Promise<void>
  ) {
    this.current = initial;
  }

  get(): TState {
    return this.current;
  }

  /**
   * Shallow **top-level** merge: every key in `patch` replaces the existing value outright.
   *
   * This is deliberately not a deep merge, and the difference is the whole reason bingo is
   * a contract test. A goof publishing `{ marked: [...] }` means "the marked list is now
   * this" — a deep merge would try to index-merge the two arrays and quietly produce a
   * board that is neither the old one nor the new one. Flat-scalar goofs like the spotlight
   * could never surface that bug, which is exactly why one goof was not enough.
   */
  async publish(patch: Partial<TState>): Promise<void> {
    this.current = { ...this.current, ...patch };
    await this.onChange(this.current);
  }

  /** Platform-only: used by "reset state" and by rehydration. Not reachable from a goof. */
  async replace(next: TState): Promise<void> {
    this.current = next;
    await this.onChange(this.current);
  }
}
