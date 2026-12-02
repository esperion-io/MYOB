import type { RequestHandler, Router } from "express";

/**
 * Every route the server registers, with the rule on it (1.20).
 *
 * A route says who may use it at the route itself: can(...) for a permission,
 * open(...) for the few that need none (middleware.ts). A route with neither
 * would be open to anyone signed in, and nothing would show it: the page
 * would work. So the table is read back off the routers themselves, a test
 * pins it line by line, and index.ts calls assertRouteTable before it
 * listens: a route added without a rule stops the server from starting,
 * whether or not the build ran the tests.
 *
 * It reads what Express actually holds, not the source text, so a route
 * registered through a helper function is seen like any other.
 *
 * The same boot check asks one more thing of a router: that `protect` is
 * mounted ahead of its first can(...) route. can() itself only compares
 * permissions; it is protect that keeps the tooling key to reading and asks
 * a person's write for its token, so a router with every route tagged and
 * protect forgotten would look right here and be open in both those ways.
 */

/** The rule of a route that carries neither can(...) nor open(...). */
const UNTAGGED = "UNTAGGED";

/** The parts of Express 4's router internals this reads. */
interface Layer {
  /** Set on a layer that is a route; undefined on middleware mounted with use(). */
  route?: { path: unknown; stack: Layer[] };
  handle: RequestHandler & { permissions?: unknown; open?: unknown; stack?: unknown; protects?: unknown };
  /** On a route's own layers: the method the handler was registered for; undefined for all(). */
  method?: string;
  /** On middleware: `fast_slash` is set when it was mounted with no path, so it runs for every request the router gets. */
  regexp?: { fast_slash?: unknown };
}

/**
 * Checks mounted on a whole path, ahead of every router under it (index.ts
 * does this once for /api/admin, where two routers share them). Those
 * routers do not mount protect themselves, so the boot check is shown what
 * stands in front of them: the same list index.ts mounts from.
 */
export interface MountedAhead {
  base: string;
  handlers: RequestHandler[];
}

/**
 * The rule a route's handlers add up to: "open", or its permissions joined by
 * "|" (any one of them lets a login in). can() with nothing listed lets
 * nobody in but the tooling key, which is not a rule anyone meant: untagged.
 * Should a route ever carry two tags, both apply, and both are shown.
 */
function ruleOf(handlers: Layer["handle"][]): string {
  const tags: string[] = [];
  for (const handler of handlers) {
    if (typeof handler.open === "string") tags.push("open");
    else if (Array.isArray(handler.permissions)) tags.push(handler.permissions.length ? handler.permissions.join("|") : UNTAGGED);
  }
  return tags.length ? tags.join(" & ") : UNTAGGED;
}

/** `base` is where index.ts mounts the router; a route's own "/" adds nothing to it. */
function fullPath(base: string, path: unknown): string {
  return path === "/" ? base : `${base}${String(path)}`;
}

/**
 * One line per method and path, in the order the routes were registered
 * (which is the order Express tries them in), mount by mount.
 */
export function routeTable(mounts: { base: string; router: Router }[]): { method: string; path: string; rule: string }[] {
  const table: { method: string; path: string; rule: string }[] = [];
  for (const { base, router } of mounts) {
    for (const layer of (router as unknown as { stack: Layer[] }).stack) {
      const { route } = layer;
      if (!route) {
        // A router mounted inside this one: its routes are not walked, so it cannot be vouched for.
        if (Array.isArray(layer.handle.stack)) table.push({ method: "USE", path: `${base} (a router mounted inside it)`, rule: UNTAGGED });
        continue;
      }
      const methods = [...new Set(route.stack.map((handler) => handler.method ?? "all"))];
      for (const method of methods) {
        // A handler registered with all() runs for every method on the route.
        const handlers = route.stack.filter((handler) => handler.method === undefined || handler.method === method);
        table.push({
          method: method.toUpperCase(),
          path: fullPath(base, route.path),
          rule: ruleOf(handlers.map((handler) => handler.handle)),
        });
      }
    }
  }
  return table;
}

/** Is this handler `protect` (middleware.ts marks its own with `protects`)? */
const isProtect = (handler: RequestHandler & { protects?: unknown }): boolean => handler.protects === true;

/**
 * The mounts whose router has a can(...) route with no `protect` ahead of
 * it, each with the first such route. Ahead means: mounted on the router
 * itself, with no path, before that route; or mounted on the router's path
 * (or a path above it) before the router, as `ahead` lists.
 *
 * A router of open(...) routes only needs none: the session router answers
 * people who are not signed in yet.
 */
export function unprotectedMounts(mounts: { base: string; router: Router }[], ahead: MountedAhead[] = []): { base: string; route: string }[] {
  const found: { base: string; route: string }[] = [];
  for (const { base, router } of mounts) {
    let behindProtect = ahead.some(
      (checks) => (base === checks.base || base.startsWith(`${checks.base}/`)) && checks.handlers.some(isProtect),
    );
    for (const layer of (router as unknown as { stack: Layer[] }).stack) {
      if (behindProtect) break;
      const { route } = layer;
      if (!route) {
        // Mounted on part of the router only (use("/path", protect)), it does not cover the rest.
        if (isProtect(layer.handle) && layer.regexp?.fast_slash === true) behindProtect = true;
        continue;
      }
      const tagged = route.stack.find((handler) => Array.isArray(handler.handle.permissions));
      if (tagged) {
        found.push({ base, route: `${(tagged.method ?? "all").toUpperCase()} ${fullPath(base, route.path)}` });
        break;
      }
    }
  }
  return found;
}

/**
 * Throws, naming each one, when any route has no rule, or when a router with
 * can(...) routes is not behind `protect`. Called at boot, before the server
 * listens.
 */
export function assertRouteTable(mounts: { base: string; router: Router }[], ahead: MountedAhead[] = []): void {
  const untagged = routeTable(mounts).filter((row) => row.rule.includes(UNTAGGED));
  if (untagged.length) {
    throw new Error(
      `Every route must say who may use it, with can(...) or open(...). Missing on: ${untagged
        .map((row) => `${row.method} ${row.path}`)
        .join(", ")}.`,
    );
  }
  const unprotected = unprotectedMounts(mounts, ahead);
  if (unprotected.length) {
    throw new Error(
      `Every router with a can(...) route must mount protect ahead of its first route. Missing on: ${unprotected
        .map((row) => `${row.base} (${row.route})`)
        .join(", ")}.`,
    );
  }
}
