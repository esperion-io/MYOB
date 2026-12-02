import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Who a request is acting as (1.20).
 *
 * Until 1.20 every write was made by "dashboard": one shared key, no person.
 * Now each request is made by a signed-in person, and every write it causes
 * has to carry that person's name into platform_change_log. The writers sit
 * several calls below the route (cartWrite, logItems, the cart's SQL), and
 * threading a name through each of them is how one gets missed: a call site
 * that forgot would keep logging "dashboard" with no error.
 *
 * So the person rides with the request instead. The sign-in layer starts the
 * rest of the request inside runAsActor, and logChange (and anything else
 * that stamps a who-column) asks currentActor(). Nothing the browser sends is
 * ever read as a name.
 */

/** The person behind the current request. `userId` is null for a non-person such as "server settings". */
export interface Actor {
  userId: number | null;
  name: string;
}

const storage = new AsyncLocalStorage<Actor | undefined>();

/** Runs `fn`, and everything it awaits or starts, as `actor`. */
export function runAsActor<T>(actor: Actor, fn: () => T): T {
  return storage.run(actor, fn);
}

/**
 * Runs `fn`, and everything it starts, with no actor: for work a person set
 * off but did not do, such as the sync behind "Sync now", whose writes are
 * the system's own.
 *
 * This is run(undefined), deliberately not exit(): exit() is still marked
 * experimental in Node, and run() is the one whose behaviour across awaits
 * and timers is settled.
 */
export function runOutsideActor<T>(fn: () => T): T {
  return storage.run(undefined, fn);
}

/** The person behind this request, or undefined outside one (tests, the sync, boot). */
export function currentActor(): Actor | undefined {
  return storage.getStore();
}

/** The name to stamp on a who-column: the person's, or "dashboard" as before 1.20 when there is none. */
export function actorName(): string {
  return currentActor()?.name ?? "dashboard";
}
