/**
 * Hub strikes: the moment a dispatch particle reaches the Ops hub.
 *
 * The flight layer (dispatch-flight-deck.tsx) calls `strikeHub()` when a
 * particle arrives; the PRAXIS CHAT trace in the hub (chat-session-core.tsx)
 * reads the count and draws one beat per strike. A count, not a flag, so two
 * strikes in a row are two beats.
 */

let strikes = 0;
const listeners = new Set<() => void>();

export function strikeHub(): void {
  strikes += 1;
  for (const listener of [...listeners]) listener();
}

export function subscribeHubStrikes(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function hubStrikeCount(): number {
  return strikes;
}
