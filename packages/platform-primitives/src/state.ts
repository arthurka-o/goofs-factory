/** TState is the goof's own type and is opaque to the platform, which never inspects its contents. */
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
   * Shallow top-level merge: every key in `patch` replaces the existing value outright.
   * Arrays are replaced wholesale, never index-merged with the previous value.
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
