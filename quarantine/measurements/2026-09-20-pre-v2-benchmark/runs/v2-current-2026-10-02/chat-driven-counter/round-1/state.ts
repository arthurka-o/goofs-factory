/**
 * Death counter — the whole state is the number. The view renders `Deaths today: N`
 * directly from `deathsToday`, so there is nothing else to publish.
 *
 * `0` is the only thing that has to be the initial value: every approved sentence is
 * a sentence about how the count moves from there. The persistence claim — that
 * yesterday's total is still on the overlay tomorrow — is the platform's job, because
 * `state.publish` writes through the instance and is rehydrated on next start. A
 * reset is a control the streamer presses, not a startup publish.
 */
export interface State {
  deathsToday: number;
}

export const initialState: State = {
  deathsToday: 0,
};