import crypto from "node:crypto";

/**
 * The two access keys (1.20). Neither is how a person gets in any more:
 * people sign in (auth/middleware.ts), and the shared-key guard that stood
 * here up to 1.19 is gone.
 *
 * TOOLING_ACCESS_KEY is Esperion's release tooling (stage-check): it reads
 * every figure under /api/insights and can do nothing else.
 *
 * DASHBOARD_ACCESS_KEY is the key every browser held up to 1.19. A request
 * that still carries it is a tab left open across the deploy. It is given no
 * data; it is only told the dashboard has changed, so the tab shows its
 * Reload banner.
 *
 * Both arrive in the `x-dashboard-key` header only. The `?key=` form is gone:
 * it put the key into addresses, and so into browser history and request
 * logs. The tooling key is not read when the request carries a session
 * cookie: a browser that is signed in is judged as that person alone. The
 * old key is the other way round: a request that carries it is a pre-1.20
 * tab whatever cookie comes with it, and is told to reload and nothing else
 * (auth/middleware.ts identify).
 */
export { legacyKey, toolingKey } from "../config.js";

/**
 * What the boot log says about the two keys on Render (index.ts), given each
 * as config.ts read it. Neither stops the boot when it is missing or cannot
 * be used, so without these lines a bad value shows only later: the release
 * tooling is refused once the release is already live, or a rollback to 1.19
 * finds no key set and is open to anyone. Says which state each is in, and
 * never the key.
 */
export function accessKeyLines(tooling: string | undefined, legacy: string | undefined): string[] {
  const lines = [
    tooling
      ? "Release tooling key: on"
      : "Release tooling key: off (TOOLING_ACCESS_KEY is not set, is under 32 characters, or is the same as DASHBOARD_ACCESS_KEY)",
  ];
  if (!legacy) lines.push("DASHBOARD_ACCESS_KEY is not set: a rollback to 1.19 would be open to anyone.");
  return lines;
}

/**
 * Is `provided` the key `expected`? False whenever either is missing: an
 * unset key opens nothing. (Up to 1.19 an unset key opened everything.)
 *
 * Compared without leaking the answer through how long it took. `===` on
 * strings returns at the first differing byte, so response time is a (noisy,
 * but real) oracle for how much of the key a guess got right. Hashing both
 * sides first keeps the compared buffers equal-length, so a wrong length
 * cannot short-circuit either.
 */
export function keyMatches(provided: string | undefined, expected: string | undefined): boolean {
  if (!provided || !expected) return false;
  const sent = crypto.createHash("sha256").update(provided).digest();
  const wanted = crypto.createHash("sha256").update(expected).digest();
  return crypto.timingSafeEqual(sent, wanted);
}
