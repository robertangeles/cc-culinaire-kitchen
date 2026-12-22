/**
 * When the sign-in on this phone ends: at the token clear, before the session or any screen has caught up.
 * The token store reports both ends; phone data owned by a sign-in asks here before it reads, writes or shows anything.
 */

let ends = 0;
let open = true;
const watchers = new Set<() => void>();

export function signInEnded(): void {
  ends++;
  open = false;
  watchers.forEach((w) => w());
}

/** Told at each end, so a screen that is still up can take down what it shows. */
export function onSignInEnded(watcher: () => void): () => void {
  watchers.add(watcher);
  return () => void watchers.delete(watcher);
}

export function signInStarted(): void {
  open = true;
}

/** How many sign-ins have ended: orders what one sign-in did against what a later one did. */
export const signInsEnded = () => ends;

/** A check, taken now, that is true only while this same sign-in lasts. Taken after it ended, it is never true. */
export function signInLease(): () => boolean {
  const taken = ends;
  const live = open;
  return () => live && taken === ends;
}
