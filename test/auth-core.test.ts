/**
 * The sign-in core (1.20, src/auth): permissions, codes and passwords, the
 * wrong-code count, sessions, and who a change is logged against. Run with
 * `npm test`.
 *
 * Until 1.20 one shared key opened everything. These rules are what stands
 * in its place, and each one here is a rule whose failure would not show on
 * screen: a staff login that can reach an admin's count, a right code that
 * quietly forgives a stranger's four guesses, a code typed in the name box
 * landing in the activity log, a session that never goes idle.
 *
 * No database and nothing from the environment: the pure rules take the time
 * and the secret as arguments, and the sign-in sequence runs whole against
 * the in-memory store in test/support. So this file reads the same under
 * `npm test` here and in Render's build, where RENDER, AUTH_SECRET and the
 * keys are really set. The Postgres store is checked through a fake pool that
 * records the SQL it is sent; nothing connects to anything.
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { actorName, currentActor, runAsActor, runOutsideActor } from "../src/auth/actor.js";
import {
  allows,
  cleanGrants,
  effectiveCan,
  GRANT_INFO,
  GRANTABLE,
  TEMPLATES,
  type Role,
} from "../src/auth/permissions.js";
import {
  CODE_TOO_EASY,
  codeProblem,
  createSecretSlots,
  dummyVerify,
  hashSecret,
  passwordProblem,
  randomCode,
  secretFingerprint,
  SIGN_IN_BUSY,
  SignInBusyError,
  verifySecret,
} from "../src/auth/secrets.js";
import {
  cleanAddress,
  clearedSessionCookie,
  cookieSecure,
  csrfMatches,
  csrfToken,
  cutUserAgent,
  isTryValue,
  newSessionValue,
  newTryValue,
  readCookie,
  reportedAddress,
  sessionCookie,
  sessionShape,
  sessionState,
  shouldTouch,
  tokenHash,
  tryCookie,
  tryMark,
  type SessionTimes,
} from "../src/auth/sessions.js";
import {
  ADMIN_MISMATCH,
  afterRightSecret,
  afterWrongSecret,
  attemptSignIn,
  changeOwnPassword,
  cleanEmail,
  cleanName,
  createFloodBudget,
  createPasswordTries,
  emailProblem,
  FORGIVE_WINDOW_SECONDS,
  lockStatus,
  nameKey,
  nameProblem,
  parseSignIn,
  RESERVED_NAMES,
  signOut,
  STAFF_LOCKED,
  STAFF_MISMATCH,
  unlocked,
  wrongCodes,
  wrongSoFar,
  type LockFields,
  type SignInDeps,
  type SignInInput,
  type SignInRequest,
} from "../src/auth/signIn.js";
import { createPgAuthStore, LoginTakenError, publicUser, type AuthStore, type AuthTx } from "../src/auth/store.js";
import { authSecret, authSecretReplaced, bootstrapAdmin, legacyKey, toolingKey } from "../src/config.js";
import { logChange, NO_ACTOR } from "../src/insights/changeLog.js";
import { release } from "../src/release.js";
import { createMemoryAuthStore, type LoggedRow, type MemoryAuthStore } from "./support/memoryAuthStore.js";

/** Stands in for AUTH_SECRET. Every hash and token below is made with it, whatever the environment holds. */
const PEPPER = "a-pepper-for-these-tests-only-0123456789";

const T0 = new Date("2026-12-15T02:00:00.000Z");
const after = (seconds: number, from: Date = T0) => new Date(from.getTime() + seconds * 1000);
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");

/* ---------- permissions ---------- */

test("templates: a new staff or warehouse login opens Inventory and nothing else", () => {
  for (const role of ["staff", "warehouse"] as const) {
    assert.deepEqual(TEMPLATES[role], {
      inventory: true,
      overview: false,
      products: false,
      suppliers: false,
      purchasing: false,
      item_edits: false,
      tags: false,
      approve_counts: false,
      approve_moves: false,
    });
    assert.deepEqual(effectiveCan(role, {}), { admin: false, ...TEMPLATES[role] });
    // Whatever the column holds when nobody has ticked anything.
    for (const nothing of [null, undefined, "", [], 7]) assert.deepEqual(effectiveCan(role, nothing), { admin: false, ...TEMPLATES[role] });
  }
});

test("a person's own ticks override the template, on or off, and never reach admin", () => {
  const can = effectiveCan("staff", { tags: true, purchasing: true, inventory: false, admin: true });
  assert.equal(can.tags, true);
  assert.equal(can.purchasing, true);
  assert.equal(can.inventory, false, "a tick can turn the template's page off");
  assert.equal(can.overview, false, "untouched keys keep the template");
  assert.equal(can.admin, false, "no grant makes a staff login an admin");
  // The approver ticks are stored and read now, though nothing asks for them until counts ship.
  assert.equal(effectiveCan("warehouse", { approve_counts: true }).approve_counts, true);
});

test("an admin can do everything, whatever its grants hold; an unknown role can do nothing", () => {
  const admin = effectiveCan("admin", { inventory: false, tags: false });
  assert.equal(admin.admin, true);
  for (const key of GRANTABLE) assert.equal(admin[key], true, key);
  const stray = effectiveCan("owner" as Role, { inventory: true, tags: true });
  assert.deepEqual(Object.values(stray), Object.values(stray).map(() => false));
  assert.equal(Object.keys(stray).length, GRANTABLE.length + 1);
});

test("cleanGrants keeps known keys with a true or false, and nothing else", () => {
  assert.deepEqual(cleanGrants({ tags: true, inventory: false, admin: true, signed_in: true, nope: true, overview: "yes", products: 1 }), {
    tags: true,
    inventory: false,
  });
  for (const junk of [null, undefined, "tags", 5, ["tags"], true]) assert.deepEqual(cleanGrants(junk), {});
  // An inherited key is not a grant.
  assert.deepEqual(cleanGrants(Object.create({ tags: true })), {});
  assert.deepEqual(cleanGrants(JSON.parse('{"__proto__": {"tags": true}, "suppliers": true}')), { suppliers: true });
});

test("allows is any-of: signed_in always passes, an empty list never does", () => {
  const staff = effectiveCan("staff", { purchasing: true });
  assert.equal(allows(staff, ["inventory"]), true);
  assert.equal(allows(staff, ["overview"]), false);
  assert.equal(allows(staff, ["overview", "purchasing"]), true, "any one of them is enough");
  assert.equal(allows(staff, ["admin"]), false);
  assert.equal(allows(staff, ["signed_in"]), true);
  assert.equal(allows(effectiveCan("staff", { inventory: false }), ["signed_in"]), true);
  assert.equal(allows(effectiveCan("admin", {}), ["admin"]), true);
  assert.equal(allows(effectiveCan("admin", {}), []), false, "a route tagged with nothing lets nobody in");
});

test("GRANT_INFO lists every tick once, in the Users page's groups and words", () => {
  assert.deepEqual(GRANT_INFO.map((g) => g.key), [...GRANTABLE]);
  assert.deepEqual(
    GRANT_INFO.map((g) => `${g.group}: ${g.label}`),
    [
      "tab: Inventory",
      "tab: Overview",
      "tab: Products & BOM",
      "tab: Suppliers",
      "tab: Purchasing",
      "action: Edit suppliers and kit settings on item pages",
      "action: Add and remove tags",
      "approver: Approves stock counts",
      "approver: Approves stock moves",
    ],
  );
  for (const g of GRANT_INFO) {
    assert.equal(g.hint, g.group === "approver" ? "Used once counts and moves are released" : undefined, g.key);
  }
});

/* ---------- codes and passwords ---------- */

test("a hash round trip with an explicit pepper: only the same secret under the same pepper matches", async () => {
  const stored = await hashSecret("4821", PEPPER);
  // The settings, a 16-byte salt and a 32-byte key, and nothing else: no room in it for the code. (It is not
  // also searched for "4821": salt and key are new on every run, and about once in 280,000 they spell it.)
  assert.match(stored, /^scrypt\$15\$8\$1\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{43}$/, "the stored value is the cost, a salt and a key, and nothing else");
  assert.equal(await verifySecret("4821", stored, PEPPER), true);
  assert.equal(await verifySecret("4822", stored, PEPPER), false);
  assert.equal(await verifySecret("4821", stored, `${PEPPER}x`), false, "a different AUTH_SECRET makes every code wrong");
  // Salted: the same code twice is two different stored values.
  assert.notEqual(await hashSecret("4821", PEPPER), stored);
  // Something this release did not write is never a match, and never throws.
  for (const damaged of ["", "4821", "scrypt$15$8$1$short$short", stored.replace("scrypt$15", "scrypt$14"), `${stored}A`]) {
    assert.equal(await verifySecret("4821", damaged, PEPPER), false, damaged);
  }
  assert.equal(await dummyVerify(PEPPER), false);
  await assert.rejects(hashSecret("4821", ""), /AUTH_SECRET/);
});

test("hashing limit: two at once, sixteen waiting, the next one is turned away with the busy answer", async () => {
  const slots = createSecretSlots(2, 16);
  let running = 0;
  let peak = 0;
  const gates: (() => void)[] = [];
  const order: number[] = [];
  const job = (n: number) =>
    slots.run(async () => {
      running += 1;
      peak = Math.max(peak, running);
      order.push(n);
      await new Promise<void>((open) => gates.push(open));
      running -= 1;
    });
  const jobs = Array.from({ length: 18 }, (_, n) => job(n));
  await tick();
  assert.equal(running, 2, "only two have started");
  await assert.rejects(
    slots.run(async () => "never"),
    (err: unknown) => err instanceof SignInBusyError && err.busy === true && err.message === SIGN_IN_BUSY,
  );
  assert.equal(SIGN_IN_BUSY, "Sign-in is busy. Try again in a moment.");
  while (gates.length) {
    gates.shift()?.();
    await tick();
  }
  await Promise.all(jobs);
  assert.equal(peak, 2, "never more than two at once");
  assert.deepEqual(order, Array.from({ length: 18 }, (_, n) => n), "the queue is served in order");
  // All slots are back: a new one starts at once.
  assert.equal(await slots.run(async () => "ran"), "ran");
});

test("hashing limit: work inside a slot shares it, and a slot that was given back is not reused", async () => {
  const one = createSecretSlots(1, 0);
  // A hash inside a sign-in attempt must not queue behind its own attempt.
  assert.equal(await one.run(() => one.run(async () => 7)), 7);
  // A slot's failure gives it back.
  await assert.rejects(one.run(async () => Promise.reject(new Error("boom"))), /boom/);
  assert.equal(await one.run(async () => "free again"), "free again");
  // Work that outlives its attempt has to take a slot of its own.
  let late: Promise<unknown> | undefined;
  let open: (() => void) | undefined;
  await one.run(async () => {
    setImmediate(() => {
      late = one.run(() => new Promise<void>((resolve) => (open = resolve)));
    });
  });
  await tick();
  await assert.rejects(one.run(async () => "no room"), SignInBusyError);
  open?.();
  await late;
});

test("codes: exactly four digits, and none of the ones a stranger tries first", () => {
  for (const notACode of ["", "123", "12345", "12a4", "12 4", " 1234", "１２３４", 1234, null, undefined, ["1", "2", "3", "4"]]) {
    assert.equal(codeProblem(notACode), "A code is exactly 4 digits.", String(notACode));
  }
  const easy = [
    "0000", "7777", "9999", // four the same
    "0123", "1234", "4567", "6789", // runs up
    "9876", "5432", "3210", // runs down
    "1212", "9090", "0101", "6464", // a pair repeated
    "2580", "0852", // the keypad column
    "1930", "1975", "1999", "2000", "2026", "2029", // years
  ];
  for (const code of easy) assert.equal(codeProblem(code), CODE_TOO_EASY, code);
  assert.equal(CODE_TOO_EASY, "That code is too easy to guess. Use the suggested one or pick another.");
  for (const fine of ["4821", "1929", "2030", "0134", "7890", "8025", "1213", "5791"]) assert.equal(codeProblem(fine), null, fine);
  // The whole space: 215 refused, 9,785 left.
  let allowed = 0;
  for (let n = 0; n < 10_000; n++) if (codeProblem(String(n).padStart(4, "0")) === null) allowed += 1;
  assert.equal(allowed, 9_785);
});

test("randomCode suggests only allowed codes, and not the same few", () => {
  const seen = new Set<string>();
  for (let i = 0; i < 400; i++) {
    const code = randomCode();
    assert.match(code, /^[0-9]{4}$/);
    assert.equal(codeProblem(code), null, code);
    seen.add(code);
  }
  // 400 draws from 9,785 codes: fewer than 350 different ones would mean the draw is not spread out.
  assert.ok(seen.size > 350, `only ${seen.size} different codes in 400`);
});

test("passwords: 12 to 200 characters, and not built on the person's own name or email", () => {
  const paul = { email: "paul.w@alliedfastenings.example", name: "Paul Whitfield" };
  assert.equal(passwordProblem("elevenchars", paul), "A password needs at least 12 characters.");
  assert.equal(passwordProblem("twelve-chars", paul), null);
  assert.equal(passwordProblem("x".repeat(200), paul), null);
  assert.equal(passwordProblem("x".repeat(201), paul), "A password can be at most 200 characters.");
  for (const notOne of [undefined, null, 123456789012, ["x".repeat(12)]]) assert.ok(passwordProblem(notOne, paul), "anything that is not a text is refused as a password");
  // Characters as a person counts them: six emoji are six, not twelve.
  assert.ok(passwordProblem("😀😀😀😀😀😀", paul), "six emoji are six characters, which is too short");
  // The part of the email before the @, and the name, in any case.
  assert.equal(passwordProblem("my-PAUL.W-password", paul), "A password can't contain your name or email address.");
  assert.equal(passwordProblem("xx paul whitfield xx", paul), "A password can't contain your name or email address.");
  assert.equal(passwordProblem("whitfield-is-not-the-whole-name", paul), null);
  // Under four characters they are skipped: "al" is inside half the dictionary.
  assert.equal(passwordProblem("totally-normal-words", { email: "al@allied.example", name: "Al" }), null);
  assert.equal(passwordProblem("nothing to compare", { email: null, name: null }), null);
  assert.equal(passwordProblem("nothing to compare", {}), null);
});

test("passwords: nothing the sign-in form would turn away (a tab, a line break, any control character)", () => {
  // The sign-in form refuses these outright (parseSignIn), so one chosen here could never be typed in again.
  for (const hidden of ["\u0000", "\t", "\n", "\r", "\u001b", "\u007f", "\u0085", "\u009f"]) {
    assert.equal(
      passwordProblem(`long-enough${hidden}password`, {}),
      "A password can't contain tabs, line breaks or other hidden characters.",
      `U+${hidden.codePointAt(0)?.toString(16).padStart(4, "0")}`,
    );
  }
  // Spaces, accents and symbols are ordinary characters.
  assert.equal(passwordProblem("spaces are fine é ñ ü ✓ 😀", {}), null);
});

/* ---------- names and emails ---------- */

test("names are matched on a normalised key: NFKC, trimmed, single spaces, lower case", () => {
  assert.equal(nameKey("Gwen"), "gwen");
  assert.equal(nameKey("  gWEN \t  smith  "), "gwen smith");
  assert.equal(nameKey("Ｇｗｅｎ"), "gwen", "full-width letters are the same name");
  assert.equal(nameKey("Zoë"), nameKey("Zoë"), "an accent typed as a separate mark is the same name");
  assert.equal(nameKey("Gwen Smith"), "gwen smith", "a no-break space is a space");
  assert.equal(cleanName("  Gwen \n Smith "), "Gwen Smith", "the shown name keeps its capitals");
});

test("names: 1 to 40 characters from letters, digits, space, apostrophe, hyphen and full stop", () => {
  for (const fine of ["Gwen", "O'Brien", "'Ofa", "Anne-Marie", "J.R. Smith", "Zoë", "Sam 2", "Mānia", "7", "x".repeat(40)]) {
    assert.equal(nameProblem(fine), null, fine);
  }
  // Letters of the Latin alphabet with their accents, however they were typed.
  for (const fine of ["Māui", "Tūī Ngā", "Zoë", "Ｇｗｅｎ", "Søren", "Łukasz", "Nguyễn", "Straße", "Þór"]) {
    assert.equal(nameProblem(fine), null, fine);
  }
  for (const marksOnly of ["...", "-", "' - '", "'"]) assert.equal(nameProblem(marksOnly), "A name needs at least one letter or digit.", marksOnly);
  for (const empty of ["", "   ", "\t\n", undefined, null, 42]) assert.equal(nameProblem(empty), "Enter a name.", String(empty));
  assert.equal(nameProblem("x".repeat(41)), "A name can be at most 40 characters.");
  for (const odd of ["Gwen<b>", "a@b", "Sam_1", "1234;", 'Sam "the man"', "Sam/Gwen", "=SUM(A1)", "Sam,Gwen"]) {
    assert.match(nameProblem(odd) ?? "", /^A name can use letters/, odd);
  }
});

test("names: no other alphabet and no invisible mark; letters that only look alike are still different names", () => {
  // Each of these looked like "Paul" (or like nothing) on the Users page and in Activity, and was a different login.
  // What the rule keeps out is other alphabets and marks that show as nothing. It does not promise that two
  // names which read the same are the same login: see the end of this test.
  const lookAlikes: [string, string][] = [
    ["Paul͏", "an invisible joiner after the name"],
    ["Paul️", "an invisible variation selector"],
    ["Pa​ul", "a zero-width space"],
    ["Раul", "Cyrillic letters that look Latin"],
    ["Ρaul", "a Greek capital rho"],
    ["ᅠ", "a Hangul filler: a name that shows as nothing"],
    ["Paulㅤ", "the other Hangul filler"],
    ["x̄", "a combining mark with no letter of its own to join"],
    ["́", "a bare combining mark"],
    ["李雷", "another script"],
    ["١٢٣", "digits of another script"],
    ["Sam Ⅷ", "a Roman numeral sign is turned into letters, which is fine"],
    ["ↀ", "a Latin-script sign that is not a letter"],
    ["Gw\u0000en", "a NUL"],
  ];
  for (const [name, what] of lookAlikes) {
    if (name === "Sam Ⅷ") {
      assert.equal(nameProblem(name), null, what);
      assert.equal(nameKey(name), "sam viii");
      continue;
    }
    assert.match(nameProblem(name) ?? "", /^A name can use letters/, what);
  }
  // A reserved name cannot be imitated with another alphabet or an invisible mark either: what is left after
  // cleaning is the reserved word itself, or is refused.
  assert.equal(nameProblem("ｄａｓｈｂｏａｒｄ"), "That name is reserved. Choose another.");
  assert.equal(nameProblem("Server Settings"), "That name is reserved. Choose another.");
  for (const imitation of ["Dashboard͏", "dаshboard", "dashboard️", "sys​tem"]) {
    assert.match(nameProblem(imitation) ?? "", /^A name can use letters/, JSON.stringify(imitation));
  }
  // What the rule does not do. Letters of the allowed alphabet that merely look alike are different names,
  // and so different logins: a capital I for a small l, a rare Latin letter drawn like a common one, a full
  // stop added. Only an admin can add or rename a login, and each such change is in Activity under their name.
  const stillDifferent: [string, string, string][] = [
    ["Bill", "BiIl", "a capital I for a small l"],
    ["Scott", "S\u1d04\u1d0ftt", "small capitals c and o, which are Latin letters"],
    ["Unknown", "Unknown.", "a reserved name with a full stop added"],
  ];
  for (const [real, lookAlike, what] of stillDifferent) {
    assert.equal(nameProblem(lookAlike), null, `accepted: ${what}`);
    assert.notEqual(nameKey(lookAlike), nameKey(real), `a different login: ${what}`);
  }
});

test("reserved names cannot be taken, however they are spaced or capitalised", () => {
  assert.deepEqual([...RESERVED_NAMES], [
    "dashboard", "system", "allied", "unknown", "server settings", "supplier-rollback.mjs", "esperion tool",
  ]);
  for (const reserved of RESERVED_NAMES) {
    assert.equal(nameProblem(reserved), "That name is reserved. Choose another.", reserved);
    assert.equal(nameProblem(`  ${reserved.toUpperCase().replace(" ", "   ")} `), "That name is reserved. Choose another.", reserved);
  }
  assert.equal(nameProblem("Esperion support"), null, "the support login's own name is not reserved");
  assert.equal(nameProblem("Allied Gwen"), null);
});

test("emails are trimmed and lower-cased, must look like an address, and are at most 200 characters", () => {
  assert.equal(cleanEmail("  Paul@AlliedFastenings.Example "), "paul@alliedfastenings.example");
  assert.equal(emailProblem("  Paul@AlliedFastenings.Example "), null);
  for (const empty of ["", "  ", undefined, null, 5]) assert.equal(emailProblem(empty), "Enter an email address.");
  for (const odd of ["paul", "paul@", "@allied.example", "paul@allied", "a b@allied.example", "paul@@allied.example"]) {
    assert.equal(emailProblem(odd), "That doesn't look like an email address.", odd);
  }
  const domain = "@allied.example";
  assert.equal(emailProblem("x".repeat(200 - domain.length) + domain), null);
  assert.equal(emailProblem("x".repeat(201 - domain.length) + domain), "An email address can be at most 200 characters.");
  // No control character anywhere (Postgres refuses a NUL outright), and no white space of any kind.
  for (const hidden of ["\u0000", "\u0008", "\u001b", "\u007f", "\u0085", "\u009f", "\t", "\n", " ", " "]) {
    for (const email of [`pa${hidden}ul@allied.example`, `paul@all${hidden}ied.example`, `paul@allied.exam${hidden}ple`]) {
      assert.equal(emailProblem(email), "That doesn't look like an email address.", JSON.stringify(email));
    }
  }
  // White space around it is only trimmed, as before.
  assert.equal(emailProblem("paul@allied.example\r\n"), null);
});

test("emails: no invisible format character, which would make an address its owner can never type", () => {
  // Pasted along with an address, each of these shows as nothing on the Users page; the login would be
  // made, and the person's own typing would never match it.
  const hidden: [string, string][] = [
    ["\u200b", "a zero-width space"],
    ["\u2060", "a word joiner"],
    ["\u00ad", "a soft hyphen"],
  ];
  for (const [mark, what] of hidden) {
    for (const email of [`pa${mark}ul@allied.example`, `paul@all${mark}ied.example`, `paul@allied.exam${mark}ple`, `paul@allied.example${mark}`, `${mark}paul@allied.example`]) {
      assert.equal(emailProblem(email), "That doesn't look like an email address.", `${what}: ${JSON.stringify(email)}`);
      // And nobody can sign in with one: no login can have been made with it.
      assert.deepEqual(
        parseSignIn({ kind: "admin", email, password: "long-enough-password" }),
        { ok: false, error: "Enter your email and password." },
        `sign-in, ${what}: ${JSON.stringify(email)}`,
      );
    }
  }
  // Nothing a real address contains is turned away by it.
  for (const fine of ["paul@allied.example", "first.last+orders@mail.allied.example", "o'brien_j-r@allied-fastenings.example"]) {
    assert.equal(emailProblem(fine), null, fine);
    assert.deepEqual(
      parseSignIn({ kind: "admin", email: fine, password: "long-enough-password" }),
      { ok: true, input: { kind: "admin", email: fine, password: "long-enough-password", remember: false } },
      fine,
    );
  }
});

/* ---------- the 400s: what a sign-in form may send ---------- */

test("sign-in input limits: refused by shape alone, before anything costly, without repeating what was sent", () => {
  assert.deepEqual(parseSignIn({ kind: "staff", name: "  Gwen ", code: "4821" }), {
    ok: true,
    input: { kind: "staff", name: "Gwen", code: "4821" },
  });
  const staffBad: unknown[] = [
    { kind: "staff", name: "", code: "4821" },
    { kind: "staff", name: "   ", code: "4821" },
    { kind: "staff", name: "x".repeat(41), code: "4821" },
    { kind: "staff", name: "Gwen", code: "482" },
    { kind: "staff", name: "Gwen", code: "48211" },
    { kind: "staff", name: "Gwen", code: "abcd" },
    { kind: "staff", name: "Gwen", code: 4821 },
    { kind: "staff", name: "Gwen" },
    { kind: "staff", code: "4821" },
    { kind: "staff", name: ["Gwen"], code: "4821" },
  ];
  for (const body of staffBad) {
    assert.deepEqual(parseSignIn(body), { ok: false, error: "Enter your name and your 4-digit code." }, JSON.stringify(body));
  }
  assert.equal(parseSignIn({ kind: "staff", name: "x".repeat(40), code: "0000" }).ok, true, "40 characters, and any 4 digits, get as far as the check");

  assert.deepEqual(parseSignIn({ kind: "admin", email: " Paul@Allied.Example ", password: " spaces kept ", remember: true }), {
    ok: true,
    input: { kind: "admin", email: "paul@allied.example", password: " spaces kept ", remember: true },
  });
  // The tick is on only when it is exactly true.
  for (const remember of [undefined, false, "true", 1, "on"]) {
    const parsed = parseSignIn({ kind: "admin", email: "paul@allied.example", password: "p", remember });
    assert.ok(parsed.ok && parsed.input.kind === "admin" && parsed.input.remember === false, String(remember));
  }
  const adminBad: unknown[] = [
    { kind: "admin", email: "", password: "long-enough-password" },
    { kind: "admin", email: "x".repeat(201), password: "long-enough-password" },
    { kind: "admin", email: "paul@allied.example", password: "" },
    { kind: "admin", email: "paul@allied.example", password: "x".repeat(201) },
    { kind: "admin", email: "paul@allied.example" },
    { kind: "admin", password: "long-enough-password" },
    { kind: "admin", email: 5, password: {} },
  ];
  for (const body of adminBad) {
    assert.deepEqual(parseSignIn(body), { ok: false, error: "Enter your email and password." }, JSON.stringify(body).slice(0, 80));
  }
  assert.equal(parseSignIn({ kind: "admin", email: "x".repeat(200), password: "x".repeat(200) }).ok, true);

  for (const body of [null, undefined, "staff", 7, [], {}, { kind: "owner", name: "Gwen", code: "4821" }, { name: "Gwen", code: "4821" }]) {
    assert.deepEqual(parseSignIn(body), { ok: false, error: "That sign-in wasn't understood. Reload the page and try again." });
  }
  // A code typed in the name box must not come back in the answer.
  const echoed = JSON.stringify([
    parseSignIn({ kind: "staff", name: "x".repeat(41) + "SECRET-9137", code: "9137" }),
    parseSignIn({ kind: "admin", email: "", password: "SECRET-9137" }),
    parseSignIn({ kind: "SECRET-9137" }),
  ]);
  assert.ok(!echoed.includes("9137"), "no refusal repeats what was typed");
});

test("sign-in input: a control character in any box is a 400 like any other malformed input", () => {
  // A NUL would otherwise reach Postgres, which refuses it: a 500 and a stack trace for anyone who asks.
  const controls = ["\u0000", "\u0001", "\u0008", "\u001b", "\u001f", "\u007f", "\u0080", "\u0085", "\u009f"];
  for (const c of controls) {
    const code = `U+${c.codePointAt(0)?.toString(16).padStart(4, "0")}`;
    for (const name of [`Gw${c}en`, `${c}Gwen`, `Gwen${c}`]) {
      assert.deepEqual(parseSignIn({ kind: "staff", name, code: "4821" }), { ok: false, error: "Enter your name and your 4-digit code." }, `name ${code}`);
    }
    for (const digits of [`482${c}`, `${c}4821`, `4821${c}`]) {
      assert.deepEqual(parseSignIn({ kind: "staff", name: "Gwen", code: digits }), { ok: false, error: "Enter your name and your 4-digit code." }, `code ${code}`);
    }
    for (const email of [`pa${c}ul@allied.example`, `paul@allied.exa${c}mple`]) {
      assert.deepEqual(parseSignIn({ kind: "admin", email, password: "long-enough-password" }), { ok: false, error: "Enter your email and password." }, `email ${code}`);
    }
    for (const password of [`long-enough${c}password`, `${c}long-enough-password`, `long-enough-password${c}`]) {
      assert.deepEqual(parseSignIn({ kind: "admin", email: "paul@allied.example", password }), { ok: false, error: "Enter your email and password." }, `password ${code}`);
    }
  }
  // A tab or a line break in a password is refused too: it is typed as it is stored, and none can be stored (passwordProblem).
  for (const c of ["\t", "\n", "\r"]) {
    assert.equal(parseSignIn({ kind: "admin", email: "paul@allied.example", password: `long-enough${c}password` }).ok, false);
    assert.equal(parseSignIn({ kind: "staff", name: "Gwen", code: `4821${c}` }).ok, false);
  }
  // White space in or around a NAME is still only tidied, as it always was: a tab or a line
  // break that came along with a pasted name is a space, and never gets as far as the database.
  assert.deepEqual(parseSignIn({ kind: "staff", name: "\tGwen\t \n Smith\r\n", code: "4821" }), {
    ok: true,
    input: { kind: "staff", name: "Gwen Smith", code: "4821" },
  });
  assert.deepEqual(parseSignIn({ kind: "admin", email: " Paul@Allied.Example\r\n", password: "p" }), {
    ok: true,
    input: { kind: "admin", email: "paul@allied.example", password: "p", remember: false },
  });
  // Whatever gets through carries no control character at all.
  for (const body of [{ kind: "staff", name: "Gwen\u000bSmith\u000c", code: "4821" }, { kind: "staff", name: "x".repeat(40), code: "0000" }]) {
    const parsed = parseSignIn(body);
    assert.ok(parsed.ok && parsed.input.kind === "staff", "it is read as a staff sign-in");
    assert.doesNotMatch(parsed.input.name + nameKey(parsed.input.name), /\p{Cc}/u);
  }
});

/**
 * Runs `work` and says what it did with the text it was handed: how many times any text was
 * normalised, and the longest text any pattern was run on (with RegExp.prototype.exec replaced,
 * test(), replace() and match() all go through it). Both are put back whatever `work` does.
 */
function watching<T>(work: () => T): { result: T; normalizeCalls: number; longestMatched: number } {
  const realNormalize = String.prototype.normalize;
  const realExec = RegExp.prototype.exec;
  let normalizeCalls = 0;
  let longestMatched = 0;
  String.prototype.normalize = function (this: string, form?: string) {
    normalizeCalls += 1;
    return realNormalize.call(this, form);
  } as typeof realNormalize;
  RegExp.prototype.exec = function (this: RegExp, text: string) {
    longestMatched = Math.max(longestMatched, String(text).length);
    return realExec.call(this, text);
  };
  try {
    const result = work();
    return { result, normalizeCalls, longestMatched };
  } finally {
    String.prototype.normalize = realNormalize;
    RegExp.prototype.exec = realExec;
  }
}

test("a text too long to be a name, an email or a password is refused before anything is done with it", () => {
  // 98 kB of accents in the wrong order, about the most one request can carry. NFKC sorts them one at
  // a time: cleaning this "name" before measuring it held the server's one thread for seconds, for anybody.
  const junk = "\u0301".repeat(24_500) + "\u0316".repeat(24_500);
  const staffRefusal = { ok: false, error: "Enter your name and your 4-digit code." };
  const adminRefusal = { ok: false, error: "Enter your email and password." };

  // The watch itself works: an ordinary name is cleaned and matched.
  const ordinary = watching(() => parseSignIn({ kind: "staff", name: " Gwen ", code: "4821" }));
  assert.equal(ordinary.result.ok, true, "an ordinary sign-in is read");
  assert.equal(ordinary.normalizeCalls > 0 && ordinary.longestMatched > 0, true, "and the watch sees its name being cleaned and matched");

  const signIn = watching(() => parseSignIn({ kind: "staff", name: junk, code: "4821" }));
  assert.deepEqual(signIn.result, staffRefusal);
  assert.deepEqual([signIn.normalizeCalls, signIn.longestMatched], [0, 0], "sign-in: the long name was never cleaned or matched");
  const created = watching(() => nameProblem(junk));
  assert.equal(created.result, "A name can be at most 40 characters.");
  assert.deepEqual([created.normalizeCalls, created.longestMatched], [0, 0], "a new login's name: never cleaned or matched");

  // An email is only trimmed and lower-cased, and a password only searched. At this length the email is
  // not touched at all, and the password is counted and nothing more.
  const longEmail = watching(() => parseSignIn({ kind: "admin", email: `${junk}@allied.example`, password: "long-enough-password" }));
  assert.deepEqual(longEmail.result, adminRefusal);
  assert.deepEqual([longEmail.normalizeCalls, longEmail.longestMatched], [0, 0], "sign-in: the long email was never matched");
  const newEmail = watching(() => emailProblem(`${junk}@allied.example`));
  assert.equal(newEmail.result, "An email address can be at most 200 characters.");
  assert.deepEqual([newEmail.normalizeCalls, newEmail.longestMatched], [0, 0], "a new login's email: never matched");
  const longPassword = watching(() => parseSignIn({ kind: "admin", email: "paul@allied.example", password: junk }));
  assert.deepEqual(longPassword.result, adminRefusal);
  assert.equal(longPassword.longestMatched, "paul@allied.example".length, "sign-in: the password is counted before it is searched; only the email was matched");
  const newPassword = watching(() => passwordProblem(junk, { email: "paul@allied.example", name: "Paul" }));
  assert.equal(newPassword.result, "A password can be at most 200 characters.");
  assert.equal(newPassword.longestMatched, 0, "a new password: counted before it is searched");
  // A code needs no limit of its own: its one pattern stops at the fifth character.
  assert.equal(codeProblem(junk), "A code is exactly 4 digits.");
  assert.deepEqual(parseSignIn({ kind: "staff", name: "Gwen", code: junk }), staffRefusal);

  // The limit is on the text as it arrives: 160 UTF-16 units, four for each of a name's 40 characters.
  // A Vietnamese letter typed as a letter and two separate accents is three; forty of them, with the
  // spaces a paste brings along, still sign in and can still be a login's name.
  const typed = "e\u0323\u0302".repeat(40);
  assert.equal(typed.length, 120);
  const padded = `${" ".repeat(20)}${typed}${" ".repeat(20)}`;
  assert.equal(padded.length, 160);
  assert.deepEqual(parseSignIn({ kind: "staff", name: padded, code: "4821" }), {
    ok: true,
    input: { kind: "staff", name: "\u1ec7".repeat(40), code: "4821" },
  });
  assert.equal(nameProblem(padded), null, "160 units that clean to 40 letters are a name");
  // Three separate accents on one letter exist only outside the Latin alphabet (Greek here). The sign-in
  // form counts characters and leaves the alphabet to nameProblem, so 40 such letters get as far as the check.
  const threeAccents = "\u03b1\u0314\u0301\u0345".repeat(40);
  assert.equal(threeAccents.length, 160);
  assert.equal(parseSignIn({ kind: "staff", name: threeAccents, code: "4821" }).ok, true, "40 letters, each typed with three separate accents");
  // One unit more is not looked at, even when cleaning it would have left an ordinary name.
  for (const name of [`${padded} `, `Gwen${" ".repeat(157)}`]) {
    assert.equal(name.length, 161);
    assert.deepEqual(parseSignIn({ kind: "staff", name, code: "4821" }), staffRefusal, "161 units at sign-in");
    assert.equal(nameProblem(name), "A name can be at most 40 characters.", "161 units as a new name");
  }
  assert.equal(nameProblem(`Gwen${" ".repeat(156)}`), null, "160 units, mostly spaces");

  // The same for an email at four times its 200 characters.
  const address = "paul@allied.example";
  const emailAt = (units: number) => `${address}${" ".repeat(units - address.length)}`;
  assert.equal(emailProblem(emailAt(800)), null, "800 units that trim to an address");
  assert.equal(emailProblem(emailAt(801)), "An email address can be at most 200 characters.");
  assert.equal(parseSignIn({ kind: "admin", email: emailAt(800), password: "p" }).ok, true, "800 units at sign-in");
  assert.deepEqual(parseSignIn({ kind: "admin", email: emailAt(801), password: "p" }), adminRefusal);
});

/* ---------- the wrong-code count (pure) ---------- */

const login = (role: Role, over: Partial<LockFields> = {}): LockFields => ({
  role,
  failedAttempts: 0,
  failedLog: [],
  lockedAt: null,
  lockedUntil: null,
  ...over,
});
/** The login after `n` wrong tries from one browser, a minute apart. */
function wrongTimes(user: LockFields, n: number, mark: string | null, start: Date = T0): LockFields {
  let now = user;
  for (let i = 0; i < n; i++) now = { ...now, ...lockPatch(afterWrongSecret(now, after(60 * i, start), { mark, address: "203.0.113.7" })) };
  return now;
}
function lockPatch({ failedAttempts, failedLog, lockedAt, lockedUntil }: LockFields | ReturnType<typeof afterWrongSecret> | ReturnType<typeof afterRightSecret>) {
  return { failedAttempts, failedLog, lockedAt, lockedUntil };
}
/** What a right code left on the count, and how many it forgave. */
const lockPatchAndForgiven = (patch: ReturnType<typeof afterRightSecret>) => [patch.failedAttempts, patch.forgiven];

test("staff lockout: four wrong from elsewhere, then the right code, then one typo: locked", () => {
  let gwen = wrongTimes(login("staff"), 4, null);
  assert.equal(gwen.failedAttempts, 4);
  assert.deepEqual(lockStatus(gwen, T0), { locked: false });
  // The right code, from a browser with no mark of its own, forgives nothing.
  const { forgiven, ...kept } = afterRightSecret(gwen, null, after(200));
  assert.equal(forgiven, 0);
  gwen = { ...gwen, ...kept };
  assert.equal(gwen.failedAttempts, 4, "a correct code does not clear a stranger's guesses");
  assert.equal(wrongCodes(gwen), 4, "and the person is told how many there were");
  const fifth = afterWrongSecret(gwen, after(3600), { mark: "mine", address: null });
  assert.equal(fifth.attempts, 5);
  assert.equal(fifth.lockedNow, true);
  assert.deepEqual(fifth.lockedAt, after(3600));
  assert.deepEqual(lockStatus({ ...gwen, ...lockPatch(fifth) }, after(3601)), { locked: true, until: null, retryAfterSeconds: null });
});

test("staff lockout: four typos from one browser, then the right code from that browser straight after: the count is back to none", () => {
  const typos = wrongTimes(login("warehouse"), 4, "M");
  assert.deepEqual(typos.failedLog.map((e) => e.mark), ["M", "M", "M", "M"]);
  assert.equal(typos.failedLog[0].at, T0.toISOString());
  assert.equal(typos.failedLog[0].address, "203.0.113.7");
  const cleared = afterRightSecret(typos, "M", after(200));
  assert.deepEqual(cleared, { failedAttempts: 0, failedLog: [], lockedAt: null, lockedUntil: null, forgiven: 4 });
});

test("staff lockout: the right code forgives only its own browser's wrong codes", () => {
  let darren = wrongTimes(login("staff"), 2, "stranger");
  darren = wrongTimes(darren, 1, "M");
  darren = wrongTimes(darren, 1, null);
  const kept = afterRightSecret(darren, "M", after(200));
  assert.deepEqual(kept.failedLog.map((e) => e.mark), ["stranger", "stranger", null]);
  assert.equal(kept.failedAttempts, 3);
  assert.equal(kept.forgiven, 1);
  // No mark on the request never matches the entries that have none.
  assert.deepEqual([afterRightSecret(darren, null, after(200)).failedAttempts, afterRightSecret(darren, null, after(200)).forgiven], [4, 0]);
  // The rules never change the row they were given.
  assert.equal(darren.failedLog.length, 4);
});

test("staff lockout: the same browser is not the same person: only wrong codes from the last ten minutes are forgiven", () => {
  assert.equal(FORGIVE_WINDOW_SECONDS, 600);
  // On a shared PC everyone's wrong codes carry one mark. Four typed at 0, 1, 2 and 3 minutes:
  const four = wrongTimes(login("warehouse"), 4, "shared-pc");
  // ten minutes after the first, to the second, all four are still "just before";
  assert.deepEqual(lockPatchAndForgiven(afterRightSecret(four, "shared-pc", after(600))), [0, 4]);
  // a second later the first has aged out, and stays on the count;
  const late = afterRightSecret(four, "shared-pc", after(601));
  assert.deepEqual(lockPatchAndForgiven(late), [1, 3]);
  assert.deepEqual(late.failedLog, [{ at: T0.toISOString(), mark: "shared-pc", address: "203.0.113.7" }]);
  // and when the owner comes back later than that, nothing is forgiven: the fifth wrong code locks the login.
  const nextMorning = afterRightSecret(four, "shared-pc", after(180 + 601));
  assert.deepEqual(lockPatchAndForgiven(nextMorning), [4, 0]);
  assert.equal(wrongCodes({ ...four, ...nextMorning }), 4, "and the owner is told about all four");
  assert.equal(afterWrongSecret({ ...four, ...nextMorning }, after(900), { mark: "shared-pc", address: null }).lockedNow, true);

  // A time that cannot be read, is missing, or is still to come is never "just before".
  const entry = (at: unknown) => ({ at: at as string, mark: "M", address: null });
  const odd = login("staff", {
    failedAttempts: 5,
    failedLog: [entry("not a time"), entry(""), entry(undefined), entry(null), entry(after(1).toISOString()), entry(after(-1).toISOString())],
  });
  const result = afterRightSecret(odd, "M", T0);
  assert.equal(result.forgiven, 1, "only the one typed a second ago");
  assert.equal(result.failedLog.length, 5);
  assert.equal(result.failedAttempts, 5);
  // Typed at the very moment of the right code (the clock had not moved on): forgiven.
  assert.equal(afterRightSecret(login("staff", { failedLog: [entry(T0.toISOString())] }), "M", T0).forgiven, 1);
  // A lock is never lifted by a right code, whatever is forgiven (a locked login is refused before this is reached).
  assert.deepEqual(afterRightSecret({ ...four, lockedAt: T0 }, "shared-pc", after(200)).lockedAt, T0);
});

test("staff lockout: the fifth wrong code locks, and only an admin's unlock opens it again", () => {
  const four = wrongTimes(login("staff"), 4, "a");
  assert.equal(afterWrongSecret(wrongTimes(login("staff"), 3, "a"), T0, { mark: "a", address: null }).lockedNow, false);
  const locked = { ...four, ...lockPatch(afterWrongSecret(four, T0, { mark: "b", address: null })) };
  assert.equal(locked.failedAttempts, 5);
  assert.deepEqual(locked.lockedAt, T0);
  // Time does not unlock a staff login: five guesses per name until an admin acts, not five a day.
  for (const later of [after(15 * 60), after(86_400), after(365 * 86_400)]) {
    assert.equal(lockStatus(locked, later).locked, true);
  }
  assert.equal(wrongSoFar(locked, T0), 5);
  const opened = { ...locked, ...unlocked() };
  assert.deepEqual(lockStatus(opened, T0), { locked: false });
  assert.equal(opened.failedAttempts, 0);
  assert.deepEqual(opened.failedLog, []);
  // Each unlock allows five more.
  assert.equal(afterWrongSecret(opened, T0, { mark: null, address: null }).attempts, 1);
});

test("admin lockout: five wrong passwords in a row pause the login for 15 minutes, then it opens by itself", () => {
  const four = wrongTimes(login("admin"), 4, null);
  assert.equal(four.failedAttempts, 4);
  assert.deepEqual(four.failedLog, [], "an admin's wrong passwords are counted, not listed");
  assert.deepEqual(lockStatus(four, T0), { locked: false });
  const fifth = afterWrongSecret(four, T0, { mark: null, address: null });
  assert.equal(fifth.lockedNow, true);
  assert.deepEqual(fifth.lockedUntil, after(15 * 60));
  assert.equal(fifth.lockedAt, null);
  const paused = { ...four, ...lockPatch(fifth) };
  assert.deepEqual(lockStatus(paused, T0), { locked: true, until: after(15 * 60), retryAfterSeconds: 900 });
  assert.deepEqual(lockStatus(paused, after(14 * 60 + 59.5)), { locked: true, until: after(15 * 60), retryAfterSeconds: 1 });
  assert.equal(wrongSoFar(paused, after(60)), 5);
  // When it has passed, it is open and the count starts again from none.
  assert.deepEqual(lockStatus(paused, after(15 * 60)), { locked: false });
  assert.equal(wrongSoFar(paused, after(15 * 60)), 0);
  const again = afterWrongSecret(paused, after(15 * 60 + 1), { mark: null, address: null });
  assert.equal(again.attempts, 1);
  assert.equal(again.lockedNow, false);
  assert.equal(again.lockedUntil, null);
  assert.equal(wrongCodes(paused), 0, "the wrong-code note is for staff logins");
});

test("admin lockout: the right password puts the count back to none", () => {
  const three = wrongTimes(login("admin"), 3, null);
  // `forgiven` is about wrong codes typed on a shared computer: always none for an admin.
  assert.deepEqual(afterRightSecret(three, null, after(200)), { failedAttempts: 0, failedLog: [], lockedAt: null, lockedUntil: null, forgiven: 0 });
  // So four wrong, right, four wrong never pauses it.
  const afterRight = { ...three, ...lockPatch(afterRightSecret(three, null, after(200))) };
  assert.equal(wrongTimes(afterRight, 4, null).lockedUntil, null);
});

/* ---------- failures that are not always logged ---------- */

test("the budget for a stranger's failures: 30 rows a window, then counted, then one total", () => {
  const budget = createFloodBudget();
  assert.equal(budget.roll(T0), null, "nothing to close before anything happened");
  for (let i = 0; i < 30; i++) assert.equal(budget.take(after(i)), true, `row ${i + 1}`);
  for (let i = 0; i < 7; i++) assert.equal(budget.take(after(60 + i)), false);
  assert.equal(budget.roll(after(15 * 60 - 1)), null, "the window has not ended");
  assert.deepEqual(budget.roll(after(15 * 60)), { count: 7, from: T0, to: after(15 * 60) });
  assert.equal(budget.roll(after(15 * 60 + 1)), null, "reported once");
  // A new window, with its own 30.
  assert.equal(budget.take(after(3600)), true);
  // A window that stayed inside its budget leaves nothing to report.
  assert.equal(budget.roll(after(3600 + 15 * 60)), null);
});

/* ---------- sessions (pure) ---------- */

test("cookies: what is set, and how a Cookie header is read", () => {
  assert.equal(sessionCookie("VALUE", { secure: true, maxAgeSeconds: null }), "af_session=VALUE; Path=/; HttpOnly; SameSite=Strict; Secure");
  assert.equal(sessionCookie("VALUE", { secure: false, maxAgeSeconds: null }), "af_session=VALUE; Path=/; HttpOnly; SameSite=Strict");
  assert.equal(
    sessionCookie("VALUE", { secure: true, maxAgeSeconds: 2_592_000 }),
    "af_session=VALUE; Path=/; HttpOnly; SameSite=Strict; Secure; Max-Age=2592000",
  );
  assert.equal(clearedSessionCookie({ secure: true }), "af_session=; Path=/; HttpOnly; SameSite=Strict; Secure; Max-Age=0");
  // The wrong-code mark goes back only to the sign-in route, for 12 hours.
  assert.equal(tryCookie("MARK", { secure: false }), "af_try=MARK; Path=/api/session; HttpOnly; SameSite=Strict; Max-Age=43200");
  assert.equal(tryCookie("MARK", { secure: true }), "af_try=MARK; Path=/api/session; HttpOnly; SameSite=Strict; Secure; Max-Age=43200");

  assert.equal(readCookie(undefined, "af_session"), null);
  assert.equal(readCookie("", "af_session"), null);
  assert.equal(readCookie("theme=dark; af_session=abc-_123; af_try=xyz", "af_session"), "abc-_123");
  assert.equal(readCookie("theme=dark; af_session=abc-_123; af_try=xyz", "af_try"), "xyz");
  assert.equal(readCookie("theme=dark", "af_session"), null);
  // Present but empty is still "carries the cookie": it must be a 401, never a fall-through to a key.
  assert.equal(readCookie("af_session=", "af_session"), "");
  assert.equal(readCookie("xaf_session=1; af_session_old=2", "af_session"), null, "a longer name is another cookie");
  assert.equal(readCookie("af_session=first; af_session=second", "af_session"), "first");
  assert.equal(readCookie("af_session=a=b=c", "af_session"), "a=b=c");

  // Secure on Render, and anywhere the dashboard's own address is https; not on plain localhost.
  assert.equal(cookieSecure(true, "http://localhost:3112"), true);
  assert.equal(cookieSecure(false, "https://dashboard.example"), true);
  assert.equal(cookieSecure(false, "http://localhost:3112"), false);
});

test("session values are random and only their SHA-256 is ever stored", () => {
  const a = newSessionValue();
  assert.match(a, /^[A-Za-z0-9_-]{43}$/, "32 random bytes, base64url");
  assert.notEqual(newSessionValue(), a);
  assert.equal(tokenHash(a), crypto.createHash("sha256").update(a).digest("hex"));
  assert.match(tokenHash(a), /^[0-9a-f]{64}$/);
  const mark = newTryValue();
  assert.match(mark, /^[A-Za-z0-9_-]{22}$/, "16 random bytes, base64url");
  assert.equal(tryMark(mark), crypto.createHash("sha256").update(mark).digest("hex"));
  assert.equal(isTryValue(mark), true);
  for (const not of [null, undefined, "", "short", `${mark}x`, "has spaces in it, 22 ch."]) assert.equal(isTryValue(not), false);
});

test("session shape: 15 idle minutes and 12 hours for everyone, 30 days only for an admin who ticked the box", () => {
  const short = { expiresAt: after(12 * 3600), idleSeconds: 900, cookieMaxAgeSeconds: null };
  assert.deepEqual(sessionShape("staff", false, T0), short);
  assert.deepEqual(sessionShape("warehouse", false, T0), short);
  assert.deepEqual(sessionShape("admin", false, T0), short, "an admin who did not tick the box is signed in like staff");
  assert.deepEqual(sessionShape("admin", true, T0), {
    expiresAt: after(30 * 86_400),
    idleSeconds: null,
    cookieMaxAgeSeconds: 30 * 86_400,
  });
  // The tick means nothing from anyone else.
  assert.deepEqual(sessionShape("staff", true, T0), short);
  assert.deepEqual(sessionShape("warehouse", true, T0), short);
});

test("session state: ok, expired, idle (15 minutes plus a minute's grace), ended", () => {
  const live: SessionTimes = { lastActiveAt: T0, expiresAt: after(12 * 3600), idleSeconds: 900, endedAt: null, endedReason: null };
  assert.equal(sessionState(live, T0), "ok");
  assert.equal(sessionState(live, after(900)), "ok", "the browser signs out at 15 minutes; the server waits a minute more");
  assert.equal(sessionState(live, after(960)), "ok");
  assert.equal(sessionState(live, after(960.001)), "idle");
  assert.equal(sessionState({ ...live, lastActiveAt: after(12 * 3600 - 10) }, after(12 * 3600 - 1)), "ok");
  assert.equal(sessionState({ ...live, lastActiveAt: after(12 * 3600) }, after(12 * 3600)), "expired", "the 12 hours end it however busy");
  assert.equal(sessionState(live, after(13 * 3600)), "expired", "expired is said before idle");
  // No idle limit: the 30-day session of an admin who ticked the box.
  const kept: SessionTimes = { ...live, idleSeconds: null, expiresAt: after(30 * 86_400) };
  assert.equal(sessionState(kept, after(29 * 86_400)), "ok");
  assert.equal(sessionState(kept, after(30 * 86_400)), "expired");
  // Ended, with the reason a second tab is told.
  assert.equal(sessionState({ ...live, endedAt: after(5), endedReason: "manual" }, after(6)), "ended");
  assert.equal(sessionState({ ...live, endedAt: after(5), endedReason: "switch" }, after(6)), "ended");
  assert.equal(sessionState({ ...live, endedAt: after(5), endedReason: "deactivated" }, after(6)), "ended");
  assert.equal(sessionState({ ...live, endedAt: after(5), endedReason: null }, after(6)), "ended");
  assert.equal(sessionState({ ...live, endedAt: after(905), endedReason: "idle" }, after(906)), "idle");
  assert.equal(sessionState({ ...live, endedAt: after(5), endedReason: "expired" }, after(6)), "expired");
});

test("last-active refresh: not for the page's own idle poll, and at most every 30 seconds", () => {
  const session = { lastActiveAt: T0 };
  assert.equal(shouldTouch(session, after(29), undefined), false);
  assert.equal(shouldTouch(session, after(30), undefined), true);
  assert.equal(shouldTouch(session, after(600), undefined), true);
  // x-idle: 1 is the minute poll of a page nobody has touched: it never keeps a session alive.
  assert.equal(shouldTouch(session, after(600), "1"), false);
  assert.equal(shouldTouch(session, after(600), " 1 "), false);
  // Only that exact value means idle.
  assert.equal(shouldTouch(session, after(600), "0"), true);
  assert.equal(shouldTouch(session, after(600), ""), true);
  assert.equal(shouldTouch(session, after(10), "0"), false);
});

test("the write token is derived from the secret and the session cookie, and compared whole", () => {
  const cookie = newSessionValue();
  const token = csrfToken(PEPPER, cookie);
  assert.equal(token, crypto.createHmac("sha256", PEPPER).update(`csrf:${cookie}`).digest("base64url"));
  assert.notEqual(csrfToken(PEPPER, newSessionValue()), token, "another session, another token");
  assert.notEqual(csrfToken(`${PEPPER}x`, cookie), token, "another secret, another token");
  assert.equal(csrfMatches(PEPPER, cookie, token), true);
  assert.equal(csrfMatches(PEPPER, cookie, undefined), false);
  assert.equal(csrfMatches(PEPPER, cookie, ""), false);
  assert.equal(csrfMatches(PEPPER, cookie, token.slice(0, -1)), false);
  assert.equal(csrfMatches(PEPPER, cookie, `${token}A`), false);
  assert.equal(csrfMatches(PEPPER, newSessionValue(), token), false, "the previous person's tab cannot write as the new one");
});

test("the reported address keeps the end the proxies wrote: the last three entries, never the caller's padding", () => {
  // The left of X-Forwarded-For is whatever the caller sent; each proxy adds the address it really saw on the right.
  const padding = Array.from({ length: 12 }, () => "10.0.0.1").join(", ");
  assert.equal(cleanAddress(`${padding}, 203.0.113.77, 172.71.0.9`), "10.0.0.1, 203.0.113.77, 172.71.0.9");
  assert.equal(cleanAddress(`${"1.1.1.1, ".repeat(200)}198.51.100.9`), "1.1.1.1, 1.1.1.1, 198.51.100.9");
  // Three or fewer are kept whole, and a single address is itself.
  assert.equal(cleanAddress("198.51.100.9,10.1.2.3, 172.71.0.9"), "198.51.100.9, 10.1.2.3, 172.71.0.9");
  assert.equal(cleanAddress("198.51.100.9"), "198.51.100.9");
  // Empty entries are not entries: they cannot be used to push the real ones out either.
  assert.equal(cleanAddress("9.9.9.9, 203.0.113.77, , ,, 172.71.0.9,, "), "9.9.9.9, 203.0.113.77, 172.71.0.9");
  assert.equal(cleanAddress("x, <>, ,"), null);
  // Still at most 100 characters, and what is cut is the left: three full-length IPv6 addresses lose the start of the first.
  const v6 = (n: number) => Array.from({ length: 8 }, () => `${n}abc`).join(":");
  const long = cleanAddress(`${v6(1)}, ${v6(2)}, ${v6(3)}`);
  assert.equal(long?.length, 100);
  assert.ok(long?.endsWith(`, ${v6(2)}, ${v6(3)}`), "the cut keeps the right-hand end, where the proxies wrote");
  // A cut that lands on a separator leaves no stray comma in front.
  assert.equal(cleanAddress(`${"a".repeat(30)}, ${"b".repeat(47)}, ${"c".repeat(49)}`), `${"b".repeat(47)}, ${"c".repeat(49)}`);
  // Cleaning what was already cleaned changes nothing (attemptSignIn cleans again whatever it is handed).
  for (const once of [long, cleanAddress(`${padding}, 203.0.113.77, 172.71.0.9`), cleanAddress("9".repeat(300))]) {
    assert.equal(cleanAddress(once), once);
  }
  // On Render that is what gets recorded.
  assert.equal(
    reportedAddress({ onRender: true, forwardedFor: `${padding}, 203.0.113.77, 172.71.0.9`, socketAddress: "10.0.0.5" }),
    "10.0.0.1, 203.0.113.77, 172.71.0.9",
  );
});

test("the reported address keeps only what an address can contain, cut to 100 characters", () => {
  assert.equal(cleanAddress("203.0.113.7"), "203.0.113.7");
  assert.equal(cleanAddress(" 203.0.113.7, 10.0.0.1 "), "203.0.113.7, 10.0.0.1");
  assert.equal(cleanAddress("2001:DB8::ff00:42:8329"), "2001:DB8::ff00:42:8329");
  assert.equal(cleanAddress("::ffff:127.0.0.1"), "::ffff:127.0.0.1");
  for (const nothing of [null, undefined, "", "   ", "unknown", "<>;'\"/\\"]) assert.equal(cleanAddress(nothing), null);
  // Whatever is sent in the header, nothing but address characters survives.
  for (const forged of ['<script>alert("x")</script>', "Gwen 4821'; DROP TABLE platform_users;--", "1.2.3.4\r\nSet-Cookie: x=y", "x".repeat(500)]) {
    assert.match(cleanAddress(forged) ?? "", /^[0-9a-fA-F.:, ]*$/, forged);
  }
  assert.equal(cleanAddress("12.3.4.5, ".repeat(50)), "12.3.4.5, 12.3.4.5, 12.3.4.5", "the last three entries, not the first hundred characters");
  assert.equal(cleanAddress("9".repeat(300))?.length, 100);

  // On Render the socket is only Render's proxy; anywhere else the header is not believed.
  const from = { forwardedFor: "198.51.100.9, 10.1.2.3", socketAddress: "::ffff:10.0.0.5" };
  assert.equal(reportedAddress({ onRender: true, ...from }), "198.51.100.9, 10.1.2.3");
  assert.equal(reportedAddress({ onRender: false, ...from }), "::ffff:10.0.0.5");
  assert.equal(reportedAddress({ onRender: true, forwardedFor: undefined, socketAddress: "10.0.0.5" }), "10.0.0.5");
  assert.equal(reportedAddress({ onRender: true, forwardedFor: "not an address!", socketAddress: "10.0.0.5" }), "a adde", "junk is reduced to hex letters, not trusted");
  assert.equal(reportedAddress({ onRender: false, forwardedFor: undefined, socketAddress: undefined }), null);

  assert.equal(cutUserAgent("x".repeat(500))?.length, 200);
  assert.equal(cutUserAgent("  Mozilla/5.0  "), "Mozilla/5.0");
  for (const nothing of [null, undefined, "", "  "]) assert.equal(cutUserAgent(nothing), null);
});

/* ---------- who a change is logged against ---------- */

function capture() {
  const rows: { changedBy: unknown; detail: unknown }[] = [];
  const db = {
    query: async (_text: string, params: unknown[]) => {
      rows.push({ changedBy: params[6], detail: JSON.parse(params[5] as string) });
      return { rows: [] };
    },
  };
  return { rows, db: db as never };
}
const STAMP = { release: release.version, commit: release.commit };
const change = { entity: "min_stock", itemUid: "U1", action: "set_manual", before: [], after: [] } as const;

test("logChange with no actor writes exactly what it wrote before 1.20", async () => {
  const { rows, db } = capture();
  assert.equal(currentActor(), undefined);
  assert.equal(actorName(), "dashboard");
  await logChange(db, { ...change });
  await logChange(db, { ...change, changedBy: null });
  await logChange(db, { ...change, changedBy: "supplier-rollback.mjs", detail: { minLevel: 600 } });
  assert.deepEqual(rows, [
    { changedBy: "dashboard", detail: STAMP },
    { changedBy: "dashboard", detail: STAMP },
    { changedBy: "supplier-rollback.mjs", detail: { minLevel: 600, ...STAMP } },
  ]);
});

test("logChange inside a request names the person signed in, whatever the caller passed, with their id in detail", async () => {
  const { rows, db } = capture();
  await runAsActor({ userId: 3, name: "Paul" }, async () => {
    assert.deepEqual(currentActor(), { userId: 3, name: "Paul" });
    assert.equal(actorName(), "Paul");
    await logChange(db, { ...change, changedBy: "dashboard", detail: { minLevel: 600 } });
    await logChange(db, { ...change });
    // The id is the actor's even if a detail came with one of its own.
    await logChange(db, { ...change, detail: { userId: 99, subjectUserId: 4 } });
    // A detail that is not a plain object is never reshaped.
    await logChange(db, { ...change, detail: ["x"] });
    // Work a person set off but did not do carries nobody.
    await runOutsideActor(async () => {
      assert.equal(currentActor(), undefined);
      await logChange(db, { ...change, changedBy: "dashboard" });
    });
    assert.equal(actorName(), "Paul", "and the request is still theirs afterwards");
  });
  assert.deepEqual(rows, [
    { changedBy: "Paul", detail: { minLevel: 600, ...STAMP, userId: 3 } },
    { changedBy: "Paul", detail: { ...STAMP, userId: 3 } },
    { changedBy: "Paul", detail: { subjectUserId: 4, ...STAMP, userId: 3 } },
    { changedBy: "Paul", detail: ["x"] },
    { changedBy: "dashboard", detail: STAMP },
  ]);
  assert.equal(currentActor(), undefined);
});

test("logChange: an actor with no id is a name only, and NO_ACTOR stores no name at all", async () => {
  const { rows, db } = capture();
  await runAsActor({ userId: null, name: "server settings" }, () => logChange(db, { ...change, detail: { subjectUserId: 1 } }));
  await logChange(db, { ...change, changedBy: NO_ACTOR, detail: { reason: "unknown_login" } });
  // Even inside somebody's request: a row with nobody behind it must not pick that person up.
  await runAsActor({ userId: 3, name: "Paul" }, () => logChange(db, { ...change, changedBy: NO_ACTOR }));
  assert.deepEqual(rows, [
    { changedBy: "server settings", detail: { subjectUserId: 1, ...STAMP } },
    { changedBy: null, detail: { reason: "unknown_login", ...STAMP } },
    { changedBy: null, detail: STAMP },
  ]);
});

/* ---------- settings ---------- */

test("AUTH_SECRET: required and 32+ characters on Render, a fixed stand-in anywhere else", () => {
  const long = "s".repeat(32);
  assert.equal(authSecret({ AUTH_SECRET: long }, true), long);
  assert.equal(authSecret({ AUTH_SECRET: `  ${long}  ` }, true), long);
  for (const env of [{}, { AUTH_SECRET: "" }, { AUTH_SECRET: "   " }, { AUTH_SECRET: "s".repeat(31) }]) {
    assert.throws(() => authSecret(env, true), /AUTH_SECRET must be set to at least 32 characters\. Set it on the Render service/);
  }
  // The refusal never repeats the value it refused.
  assert.throws(() => authSecret({ AUTH_SECRET: "too-short-to-use" }, true), (err: Error) => !err.message.includes("too-short-to-use"));
  // Off Render a development copy needs no setup, and gets the same value every time.
  const standIn = authSecret({}, false);
  assert.ok(standIn.length >= 32, "the stand-in is 32 characters or more");
  assert.equal(authSecret({ AUTH_SECRET: "" }, false), standIn);
  assert.equal(authSecret({ AUTH_SECRET: "mine" }, false), "mine");
});

test("AUTH_SECRET's fingerprint: safe to store, the same for the same secret, different for any other", () => {
  const secret = "s".repeat(40);
  const print = secretFingerprint(secret);
  assert.equal(print, crypto.createHmac("sha256", secret).update("auth-secret-check").digest("hex"));
  assert.match(print, /^[0-9a-f]{64}$/);
  assert.equal(secretFingerprint(secret), print, "the same at every boot");
  assert.notEqual(secretFingerprint(`${secret}x`), print, "one character different is a different secret");
  assert.notEqual(secretFingerprint(`${"s".repeat(39)}S`), print);
  assert.ok(!print.includes(secret), "the fingerprint does not carry the secret");
  // Not the hash of anything else made from the secret: neither a write token nor a support-login mark.
  assert.notEqual(print, crypto.createHmac("sha256", secret).update("csrf:auth-secret-check").digest("hex"));
  // No secret, no fingerprint: one must never be written for "nothing".
  assert.throws(() => secretFingerprint(""), /AUTH_SECRET/);
});

test("AUTH_SECRET_REPLACED: only the word yes says the secret was changed on purpose", () => {
  assert.equal(authSecretReplaced({ AUTH_SECRET_REPLACED: "yes" }), true);
  assert.equal(authSecretReplaced({ AUTH_SECRET_REPLACED: "  yes \n" }), true);
  for (const notYes of [undefined, "", "  ", "YES", "Yes", "true", "1", "on", "no", "yes please", "y"]) {
    assert.equal(authSecretReplaced({ AUTH_SECRET_REPLACED: notYes }), false, String(notYes));
  }
  assert.equal(authSecretReplaced({}), false);
  // Read only when asked, like the other sign-in settings, and never at import.
  const src = read("src/config.ts");
  assert.match(src, /\nexport function authSecretReplaced\(env: Env = process\.env\): boolean \{/);
  assert.doesNotMatch(src, /process\.env\.AUTH_SECRET_REPLACED|optional\("AUTH_SECRET_REPLACED"\)|required\("AUTH_SECRET_REPLACED"\)/);
});

test("the tooling key: unset unless it is its own value, and 32+ characters on Render", () => {
  const long = "t".repeat(32);
  assert.equal(toolingKey({}, true), undefined);
  assert.equal(toolingKey({}, false), undefined);
  assert.equal(toolingKey({ TOOLING_ACCESS_KEY: "  " }, false), undefined);
  assert.equal(toolingKey({ TOOLING_ACCESS_KEY: long }, true), long);
  assert.equal(toolingKey({ TOOLING_ACCESS_KEY: long, DASHBOARD_ACCESS_KEY: "old-shared-key" }, true), long);
  assert.equal(toolingKey({ TOOLING_ACCESS_KEY: "t".repeat(31) }, true), undefined, "a short one fails closed on Render");
  // The preview's key is short, and that is fine off Render.
  assert.equal(toolingKey({ TOOLING_ACCESS_KEY: "local-preview-key", DASHBOARD_ACCESS_KEY: "" }, false), "local-preview-key");
  // Equal to the old shared key, which every browser holds: no tooling access, anywhere.
  assert.equal(toolingKey({ TOOLING_ACCESS_KEY: long, DASHBOARD_ACCESS_KEY: long }, true), undefined);
  assert.equal(toolingKey({ TOOLING_ACCESS_KEY: long, DASHBOARD_ACCESS_KEY: ` ${long} ` }, true), undefined);
  assert.equal(toolingKey({ TOOLING_ACCESS_KEY: "same", DASHBOARD_ACCESS_KEY: "same" }, false), undefined);

  assert.equal(legacyKey({}), undefined);
  assert.equal(legacyKey({ DASHBOARD_ACCESS_KEY: "  " }), undefined);
  assert.equal(legacyKey({ DASHBOARD_ACCESS_KEY: " old-shared-key " }), "old-shared-key");
});

test("the support login is asked for only when both its email and password are set", () => {
  assert.equal(bootstrapAdmin({}), null);
  assert.equal(bootstrapAdmin({ BOOTSTRAP_ADMIN_EMAIL: "support@esperion.example" }), null);
  assert.equal(bootstrapAdmin({ BOOTSTRAP_ADMIN_PASSWORD: "a-long-enough-password" }), null);
  assert.equal(bootstrapAdmin({ BOOTSTRAP_ADMIN_EMAIL: " ", BOOTSTRAP_ADMIN_PASSWORD: "a-long-enough-password" }), null);
  assert.deepEqual(bootstrapAdmin({ BOOTSTRAP_ADMIN_EMAIL: " support@esperion.example ", BOOTSTRAP_ADMIN_PASSWORD: "a-long-enough-password" }), {
    email: "support@esperion.example",
    password: "a-long-enough-password",
    name: "Esperion support",
  });
  assert.equal(
    bootstrapAdmin({ BOOTSTRAP_ADMIN_EMAIL: "a@b.example", BOOTSTRAP_ADMIN_PASSWORD: "p", BOOTSTRAP_ADMIN_NAME: " Anthony " })?.name,
    "Anthony",
  );
});

test("config.ts reads the sign-in settings only when asked, and still settles onRender before .env", () => {
  const src = read("src/config.ts");
  // Nothing new is evaluated at import: each name appears only inside its own function.
  for (const name of ["AUTH_SECRET", "TOOLING_ACCESS_KEY", "BOOTSTRAP_ADMIN_EMAIL", "BOOTSTRAP_ADMIN_PASSWORD", "BOOTSTRAP_ADMIN_NAME"]) {
    assert.doesNotMatch(src, new RegExp(`process\\.env\\.${name}|optional\\("${name}"\\)|required\\("${name}"\\)`), name);
    assert.match(src, new RegExp(`env\\.${name}\\?\\.trim\\(\\)`), name);
  }
  for (const fn of ["authSecret", "toolingKey", "legacyKey", "bootstrapAdmin"]) assert.match(src, new RegExp(`\\nexport function ${fn}\\(env: Env = process\\.env`), fn);
  // The two whose rule is stricter on Render apply it there without being asked: the app calls both with
  // no arguments, so this default is all that stands between Render and the development stand-in for
  // AUTH_SECRET, or a short tooling key.
  for (const signature of [
    "\nexport function authSecret(env: Env = process.env, render: boolean = onRender): string {\n",
    "\nexport function toolingKey(env: Env = process.env, render: boolean = onRender): string | undefined {\n",
  ]) {
    assert.ok(src.includes(signature), `config.ts keeps the line ${signature.trim()}`);
  }
  assert.ok(src.indexOf("export const onRender = isRender(process.env);") < src.indexOf("dotenv.config();"), "onRender is settled before .env is loaded");
});

/* ---------- the schema ---------- */

test("the new tables are appended as additive DDL, in order, and are not backed-up tables", () => {
  const schema = read("src/sync/schema.ts");
  const ddl = schema.slice(schema.indexOf("const DDL: string[] = ["), schema.indexOf("\n];\n"));
  const order = [
    "CREATE TABLE IF NOT EXISTS platform_cart_pick_ack (",
    "CREATE TABLE IF NOT EXISTS platform_users (",
    "CREATE UNIQUE INDEX IF NOT EXISTS platform_users_name_key ON platform_users (name_key)",
    "CREATE UNIQUE INDEX IF NOT EXISTS platform_users_email ON platform_users (email) WHERE email IS NOT NULL",
    "CREATE TABLE IF NOT EXISTS platform_sessions (",
    "CREATE INDEX IF NOT EXISTS platform_sessions_user ON platform_sessions (user_id)",
    "CREATE TABLE IF NOT EXISTS platform_auth_meta (",
    "CREATE INDEX IF NOT EXISTS idx_change_log_changed_at ON platform_change_log (changed_at DESC, id DESC)",
  ].map((statement) => ddl.indexOf(statement));
  for (let i = 0; i < order.length; i++) assert.ok(order[i] > (order[i - 1] ?? 0), `statement ${i} is present and in order`);
  assert.equal(ddl.trimEnd().endsWith("ON platform_change_log (changed_at DESC, id DESC)`,"), true, "the change-log index is the last statement");

  const column = (table: string) => {
    const from = ddl.indexOf(`CREATE TABLE IF NOT EXISTS ${table} (`);
    return ddl.slice(from, ddl.indexOf(")`", from));
  };
  for (const line of [
    "id BIGSERIAL PRIMARY KEY,", "role TEXT NOT NULL,", "name TEXT NOT NULL,", "name_key TEXT NOT NULL,", "email TEXT,",
    "secret_hash TEXT NOT NULL,", "must_change_secret BOOLEAN NOT NULL DEFAULT FALSE,", "grants JSONB NOT NULL DEFAULT '{}'::jsonb,",
    "active BOOLEAN NOT NULL DEFAULT TRUE,", "failed_attempts INTEGER NOT NULL DEFAULT 0,", "failed_log JSONB NOT NULL DEFAULT '[]'::jsonb,",
    "locked_at TIMESTAMPTZ,", "locked_until TIMESTAMPTZ,", "last_sign_in_at TIMESTAMPTZ,", "bootstrap_mark TEXT,", "created_by TEXT,",
    "created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),", "updated_by TEXT,", "updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()",
  ]) assert.ok(column("platform_users").includes(`\n    ${line}`), `platform_users: ${line}`);
  for (const line of [
    "token_hash TEXT PRIMARY KEY,", "user_id BIGINT NOT NULL,", "created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),",
    "last_active_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),", "expires_at TIMESTAMPTZ NOT NULL,", "idle_seconds INTEGER,",
    "ended_at TIMESTAMPTZ,", "ended_reason TEXT,", "address TEXT,", "user_agent TEXT",
  ]) assert.ok(column("platform_sessions").includes(`\n    ${line}`), `platform_sessions: ${line}`);
  // One row per fact about the sign-in set-up; the first is the fingerprint of AUTH_SECRET (C7).
  assert.equal(
    column("platform_auth_meta").replace(/\s+/g, " "),
    "CREATE TABLE IF NOT EXISTS platform_auth_meta ( key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW() ",
  );
  // The session column must keep "token" in its name: the local refresh script stops on it (see the comment in schema.ts).
  assert.match(column("platform_sessions"), /\btoken_hash\b/);
  // Only ever CREATE ... IF NOT EXISTS: 1.19 must still run on this database after a rollback.
  assert.doesNotMatch(ddl.slice(order[1]), /\b(ALTER|DROP|TRUNCATE|DELETE|UPDATE)\b/);
  // Not backed up: adding a table there marks every existing backup as broken.
  const backups = schema.slice(schema.indexOf("export const BACKUP_TABLES"), schema.indexOf("};", schema.indexOf("export const BACKUP_TABLES")));
  assert.deepEqual(
    [...backups.matchAll(/"(platform_[a-z_]+)"/g)].map((m) => m[1]),
    ["platform_item_suppliers", "platform_item_no_supplier", "platform_purchase_cart", "platform_cart_pick_ack", "platform_cart_item_off"],
  );
  assert.doesNotMatch(schema, /no user identity behind the shared dashboard key, so changed_by\s+\*?\s*records the route/);
});

/* ---------- what may leave the server ---------- */

const STAFF_CODE = "4821";
const ADMIN_PASSWORD = "correct horse battery";
const STAFF_HASH = await hashSecret(STAFF_CODE, PEPPER);
const ADMIN_HASH = await hashSecret(ADMIN_PASSWORD, PEPPER);

test("the public view of a login carries no hash and no wrong-code marks", () => {
  const store = createMemoryAuthStore();
  const gwen = store.addUser({
    role: "staff",
    name: "Gwen",
    secretHash: STAFF_HASH,
    grants: { tags: true },
    createdBy: "Paul",
    at: T0,
    failedAttempts: 2,
    failedLog: [
      { at: after(-120).toISOString(), mark: "MARK-ONE", address: "198.51.100.9" },
      { at: after(-60).toISOString(), mark: "MARK-TWO", address: "203.0.113.7" },
    ],
    lastSignInAt: after(-3600),
  });
  const view = publicUser(gwen, T0, gwen.id);
  assert.deepEqual(view, {
    id: gwen.id,
    name: "Gwen",
    role: "staff",
    email: null,
    active: true,
    locked: false,
    lockedUntil: null,
    failedAttempts: 2,
    lastFailedAt: after(-60).toISOString(),
    lastFailedAddress: "203.0.113.7",
    mustChangeSecret: false,
    grants: { tags: true },
    can: { admin: false, ...TEMPLATES.staff, tags: true },
    lastSignInAt: after(-3600).toISOString(),
    createdAt: T0.toISOString(),
    createdBy: "Paul",
    isYou: true,
  });
  // For a log row's before/after: the same whoever is looking.
  assert.equal("isYou" in publicUser(gwen, T0), false);
  assert.equal(publicUser(gwen, T0, 999).isYou, false);
  const sent = JSON.stringify([view, publicUser(gwen, T0)]);
  for (const secret of [STAFF_HASH, "scrypt$", "MARK-ONE", "MARK-TWO", "secretHash", "failedLog", "mark", "nameKey", "bootstrapMark"]) {
    assert.ok(!sent.includes(secret), secret);
  }

  // Locks as the Users page shows them.
  const lockedStaff = store.addUser({ role: "warehouse", name: "Darren", secretHash: STAFF_HASH, lockedAt: T0 });
  assert.deepEqual([publicUser(lockedStaff, after(86_400)).locked, publicUser(lockedStaff, after(86_400)).lockedUntil], [true, null]);
  const pausedAdmin = store.addUser({
    role: "admin",
    name: "Paul",
    email: "paul@allied.example",
    secretHash: ADMIN_HASH,
    mustChangeSecret: true,
    failedAttempts: 5,
    lockedUntil: after(900),
  });
  const during = publicUser(pausedAdmin, after(60));
  assert.deepEqual([during.locked, during.lockedUntil, during.failedAttempts], [true, after(900).toISOString(), 5]);
  const afterwards = publicUser(pausedAdmin, after(900));
  assert.deepEqual([afterwards.locked, afterwards.lockedUntil, afterwards.failedAttempts], [false, null, 0]);
  assert.equal(during.mustChangeSecret, true);
  assert.equal(during.can.admin, true);
});

/* ---------- the sign-in sequence, against the in-memory store ---------- */

/** A store with one staff login (Gwen), one warehouse login (Darren) and one admin (Paul). */
function allied(): MemoryAuthStore {
  const store = createMemoryAuthStore();
  store.addUser({ role: "staff", name: "Gwen", secretHash: STAFF_HASH });
  store.addUser({ role: "warehouse", name: "Darren", secretHash: STAFF_HASH });
  store.addUser({ role: "admin", name: "Paul", email: "paul@allied.example", secretHash: ADMIN_HASH });
  return store;
}
/** Each test gets its own budget, so one test's failed sign-ins never use up another's log rows. */
const deps = (store: MemoryAuthStore, over: Partial<SignInDeps> = {}): SignInDeps => ({
  store,
  pepper: PEPPER,
  flood: createFloodBudget(),
  ...over,
});
const request = (over: Partial<SignInRequest> = {}): SignInRequest => ({
  now: T0,
  address: "203.0.113.7",
  userAgent: "TestBrowser/1.0",
  tryCookie: null,
  sessionCookie: null,
  ...over,
});
const staff = (name: string, code: string): SignInInput => ({ kind: "staff", name, code });
const admin = (email: string, password: string, remember = false): SignInInput => ({ kind: "admin", email, password, remember });
const user = (store: MemoryAuthStore, name: string) => {
  const found = store.users.find((u) => u.name === name);
  assert.ok(found, `${name} is in the store`);
  return found;
};
/**
 * Log rows as one text, to search for something that must not be in them, without the commit each
 * row is stamped with. On Render that is seven hex digits, and now and then seven hex digits spell a
 * four-digit code: the search would then fail on every run of that build, with no code in the log.
 */
const logText = (rows: readonly LoggedRow[]): string =>
  JSON.stringify(rows.map((row) => ({ ...row, detail: { ...(row.detail as Record<string, unknown>), commit: undefined } })));

test("a right code signs in: a session stored by its hash, the log row, and nothing secret kept", async () => {
  const store = allied();
  const result = await attemptSignIn(deps(store), staff("  gWEN ", STAFF_CODE), request({ address: "203.0.113.7 <b>", userAgent: "U".repeat(300) }));
  assert.ok(result.ok, "the right code signs in, however the name is spaced or capitalised");
  assert.equal(result.user.name, "Gwen");
  assert.deepEqual(result.user.lastSignInAt, T0);
  assert.equal(result.cookieMaxAgeSeconds, null, "a session cookie");
  assert.match(result.cookieValue, /^[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(store.sessions, [
    {
      tokenHash: tokenHash(result.cookieValue),
      userId: result.user.id,
      createdAt: T0,
      lastActiveAt: T0,
      expiresAt: after(12 * 3600),
      idleSeconds: 900,
      endedAt: null,
      endedReason: null,
      address: "203.0.113.7 b",
      userAgent: "U".repeat(200),
    },
  ]);
  assert.deepEqual(result.session, store.sessions[0]);
  assert.deepEqual(store.logged, [
    {
      entity: "session",
      itemUid: null,
      action: "sign_in",
      before: null,
      after: null,
      changedBy: "Gwen",
      detail: { userId: result.user.id, kind: "staff", address: "203.0.113.7 b", items: [], ...STAMP },
    },
  ]);
  // The cookie value exists only in the answer, and the code nowhere. Both are looked for in everything
  // kept except three values that are hex or base64 by design, where any four digits turn up by chance:
  // each login's hash and the session's hash (new on every run: the session's alone spelt "4821" about
  // once in a thousand runs) and the commit the log rows are stamped with (logText). Those two hashes
  // are held by their shape instead; the stamp is held by the comparison above.
  const kept = JSON.stringify([
    store.users.map((login) => ({ ...login, secretHash: undefined })),
    store.sessions.map((session) => ({ ...session, tokenHash: undefined })),
  ]) + logText(store.logged);
  assert.ok(kept.includes('"name":"Gwen"') && kept.includes('"userAgent"') && kept.includes('"action":"sign_in"'), "the search covers the logins, the session and the log");
  assert.ok(!kept.includes(result.cookieValue), "the cookie value is not kept anywhere");
  assert.ok(!kept.includes(STAFF_CODE), "the code is not kept anywhere");
  assert.match(store.sessions[0].tokenHash, /^[0-9a-f]{64}$/, "the session is kept as a SHA-256 in hex, and nothing else");
  for (const login of store.users) {
    assert.match(login.secretHash, /^scrypt\$15\$8\$1\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{43}$/, `${login.name}'s code or password is kept as a salted hash, and nothing else`);
  }
  // What the session found for that cookie is the person.
  assert.equal((await store.findSession(tokenHash(result.cookieValue)))?.user.name, "Gwen");
});

test("a wrong code is counted against the login with the browser's mark; the same browser's right code forgives it", async () => {
  const store = allied();
  const first = await attemptSignIn(deps(store), staff("Gwen", "4822"), request());
  assert.deepEqual({ ...first, tryCookie: undefined }, { ok: false, status: 401, error: STAFF_MISMATCH, tryCookie: undefined });
  assert.ok(!first.ok && isTryValue(first.tryCookie), "the browser had no mark, so it is given one");
  assert.equal(STAFF_MISMATCH, "That name and code don't match.");
  assert.deepEqual(user(store, "Gwen").failedLog, [{ at: T0.toISOString(), mark: tryMark(first.tryCookie), address: "203.0.113.7" }]);
  assert.equal(user(store, "Gwen").failedAttempts, 1);
  assert.equal(store.sessions.length, 0);
  assert.deepEqual(store.logged.at(-1), {
    entity: "session",
    itemUid: null,
    action: "sign_in_failed",
    before: null,
    after: null,
    changedBy: "Gwen",
    detail: { userId: user(store, "Gwen").id, kind: "staff", reason: "wrong_secret", attempts: 1, address: "203.0.113.7", items: [], ...STAMP },
  });

  // The same browser again: its mark is used, and no new one is sent.
  const second = await attemptSignIn(deps(store), staff("Gwen", "4823"), request({ now: after(10), tryCookie: first.tryCookie }));
  assert.ok(!second.ok && second.status === 401 && second.tryCookie === undefined, "a second wrong code from that browser is a 401, and no new mark is sent");
  assert.equal(user(store, "Gwen").failedAttempts, 2);
  assert.deepEqual(new Set(user(store, "Gwen").failedLog.map((e) => e.mark)), new Set([tryMark(first.tryCookie)]));

  // A stranger's guess from another browser, then the person gets it right from theirs.
  await attemptSignIn(deps(store), staff("Gwen", "0001"), request({ now: after(20), address: "198.51.100.9" }));
  assert.equal(user(store, "Gwen").failedAttempts, 3);
  const right = await attemptSignIn(deps(store), staff("Gwen", STAFF_CODE), request({ now: after(30), tryCookie: first.tryCookie }));
  assert.ok(right.ok, "the right code from the person's own browser signs in");
  assert.equal(right.user.failedAttempts, 1, "their own two typos are forgiven; the stranger's guess stays");
  assert.equal(wrongCodes(right.user), 1);
  assert.equal(right.user.failedLog[0].address, "198.51.100.9");
  // What was forgiven is said, to the person (the route sends it on) and in the log, so it is never silent.
  assert.equal(right.forgivenCodes, 2);
  assert.deepEqual(store.logged.at(-1)?.action, "sign_in");
  assert.deepEqual(store.logged.at(-1)?.detail, { userId: right.user.id, kind: "staff", forgiven: 2, address: "203.0.113.7", items: [], ...STAMP });
  assert.ok(!("forgiven" in right.user), "the count of forgiven codes is not a column of the login");
  // A mark that is not one of ours is replaced, never stored.
  const forged = await attemptSignIn(deps(store), staff("Gwen", "0002"), request({ now: after(40), tryCookie: "<script>" }));
  assert.ok(!forged.ok && isTryValue(forged.tryCookie), "a mark that is not ours is answered with a new one");
  assert.ok(!JSON.stringify(store.users).includes("<script>"), "the forged mark is not stored on the login");
});

test("four wrong codes from elsewhere, the right one, then a typo: locked, and it stays locked for the right code too", async () => {
  const store = allied();
  for (let i = 0; i < 4; i++) {
    const guess = await attemptSignIn(deps(store), staff("Darren", `900${i}`), request({ now: after(i), address: "198.51.100.9" }));
    assert.ok(!guess.ok && guess.status === 401, "each of the four wrong codes is a 401");
  }
  const mine = newTryValue();
  const right = await attemptSignIn(deps(store), staff("Darren", STAFF_CODE), request({ now: after(60), tryCookie: mine }));
  assert.ok(right.ok, "the right code still signs in after four wrong ones");
  assert.equal(wrongCodes(right.user), 4, "the right code did not clear the stranger's four");

  const typo = await attemptSignIn(deps(store), staff("Darren", "4812"), request({ now: after(3600), tryCookie: mine }));
  assert.deepEqual(typo, { ok: false, status: 423, error: STAFF_LOCKED });
  assert.equal(STAFF_LOCKED, "This login is locked after five wrong codes. Ask an admin to unlock it.");
  assert.deepEqual(user(store, "Darren").lockedAt, after(3600));
  assert.deepEqual((store.logged.at(-1)?.detail as Record<string, unknown>).lockedNow, true);
  assert.deepEqual((store.logged.at(-1)?.detail as Record<string, unknown>).attempts, 5);

  // Locked: the right code is refused too, a day later as well, and nothing more is counted.
  const before = structuredClone(user(store, "Darren"));
  const stillLocked = await attemptSignIn(deps(store), staff("Darren", STAFF_CODE), request({ now: after(86_400), tryCookie: mine }));
  assert.deepEqual(stillLocked, { ok: false, status: 423, error: STAFF_LOCKED });
  assert.deepEqual(user(store, "Darren"), before);
  assert.deepEqual(store.logged.at(-1)?.changedBy, "Darren");
  assert.deepEqual(store.logged.at(-1)?.detail, { userId: before.id, kind: "staff", reason: "locked", address: "203.0.113.7", items: [], ...STAMP });
  assert.equal(store.sessions.filter((s) => s.endedAt === null).length, 1, "the session from before the lock keeps working");

  // An admin's unlock (the patch the Users page writes) lets the right code in again.
  await store.transaction((tx) => tx.updateUser(before.id, unlocked()));
  assert.equal((await attemptSignIn(deps(store), staff("Darren", STAFF_CODE), request({ now: after(86_460) }))).ok, true);
});

test("a shared PC: a colleague's wrong codes are not wiped by the owner's next sign-in there, and what is forgiven is told", async () => {
  const store = createMemoryAuthStore();
  store.addUser({ role: "warehouse", name: "Phil", secretHash: STAFF_HASH });
  store.addUser({ role: "warehouse", name: "Noel", secretHash: STAFF_HASH });
  // One browser, so one af_try value for everybody who types at it.
  const shared = newTryValue();
  const guess = (code: string, now: Date) => attemptSignIn(deps(store), staff("Phil", code), request({ now, tryCookie: shared }));
  const phil = (now: Date) => attemptSignIn(deps(store), staff("Phil", STAFF_CODE), request({ now, tryCookie: shared }));

  // Noel types Phil's name and four codes while Phil is away. Phil is back an hour later.
  for (let i = 0; i < 4; i++) assert.equal((await guess(`300${i}`, after(i))).ok, false);
  const back = await phil(after(3600));
  assert.ok(back.ok, "Phil's right code signs in an hour later");
  assert.equal(back.forgivenCodes, 0, "an hour-old wrong code is nobody's typo");
  assert.equal(wrongCodes(back.user), 4, "all four are still on the count, and Phil is told");
  assert.equal("forgiven" in (store.logged.at(-1)?.detail as object), false);
  // So Noel's next guess is the fifth, and locks the login: five per name until an admin acts.
  assert.deepEqual(await guess("3004", after(3700)), { ok: false, status: 423, error: STAFF_LOCKED });
  assert.deepEqual(await phil(after(3800)), { ok: false, status: 423, error: STAFF_LOCKED });

  // An admin unlocks. Now Noel guesses just before Phil signs in: inside ten minutes they are forgiven,
  // because the server cannot tell them from Phil's own typos, but Phil is told how many there were.
  await store.transaction((tx) => tx.updateUser(back.user.id, unlocked()));
  for (let i = 0; i < 3; i++) assert.equal((await guess(`310${i}`, after(7200 + i))).ok, false);
  const soon = await phil(after(7200 + 300));
  assert.ok(soon.ok, "Phil's right code signs in after the unlock");
  assert.equal(soon.forgivenCodes, 3);
  assert.equal(wrongCodes(soon.user), 0);
  const row = store.logged.at(-1);
  assert.deepEqual([row?.action, row?.changedBy, (row?.detail as Record<string, unknown>).forgiven], ["sign_in", "Phil", 3]);
  // Round after round of four guesses can no longer go unnoticed: every one is either on the count or reported.
  let reported = 0;
  let t = 20_000;
  for (let round = 0; round < 3; round++) {
    for (let i = 0; i < 4; i++) await guess(`32${round}${i}`, after(t++));
    const signedIn = await phil(after(t++));
    assert.ok(signedIn.ok, "Phil's right code signs in on every round");
    reported += signedIn.forgivenCodes + wrongCodes(signedIn.user);
    await store.transaction((tx) => tx.updateUser(signedIn.user.id, unlocked()));
  }
  assert.equal(reported, 12);
});

test("a name no login has: the same answer as a wrong code, nobody named, nothing touched", async () => {
  const store = allied();
  const before = structuredClone(store.users);
  const result = await attemptSignIn(deps(store), staff("Nobody Here", "4821"), request());
  assert.ok(!result.ok, "a name no login has is refused");
  assert.deepEqual({ status: result.status, error: result.error }, { status: 401, error: STAFF_MISMATCH });
  assert.ok(isTryValue(result.tryCookie), "a mark is sent exactly as for a real login's wrong code, so the answer gives nothing away");
  assert.deepEqual(store.users, before);
  assert.deepEqual(store.logged, [
    {
      entity: "session",
      itemUid: null,
      action: "sign_in_failed",
      before: null,
      after: null,
      changedBy: null,
      detail: { kind: "staff", reason: "unknown_login", address: "203.0.113.7", items: [], ...STAMP },
    },
  ]);
  const unknownAdmin = await attemptSignIn(deps(store), admin("nobody@allied.example", "whatever-it-is"), request());
  assert.deepEqual(unknownAdmin, { ok: false, status: 401, error: ADMIN_MISMATCH });
  assert.equal(ADMIN_MISMATCH, "That email and password don't match.");
});

test("the forms never cross: a name typed on the staff form cannot reach, or count against, an admin login", async () => {
  const store = allied();
  const paulBefore = structuredClone(user(store, "Paul"));
  // Paul's name with a code, and even Paul's real password on the staff form.
  for (const input of [staff("Paul", "4821"), { kind: "staff", name: "Paul", code: ADMIN_PASSWORD } as SignInInput]) {
    const result = await attemptSignIn(deps(store), input, request());
    assert.ok(!result.ok && result.status === 401 && result.error === STAFF_MISMATCH, "an admin's name on the staff form is the staff form's 401");
  }
  assert.deepEqual(user(store, "Paul"), paulBefore, "the admin row is untouched");
  assert.deepEqual(store.logged.map((row) => [row.changedBy, (row.detail as Record<string, unknown>).reason]), [
    [null, "unknown_login"],
    [null, "unknown_login"],
  ]);
  // And the other way: a staff login has no email, so the admin form cannot name one.
  const viaAdminForm = await attemptSignIn(deps(store), admin("gwen", STAFF_CODE), request());
  assert.ok(!viaAdminForm.ok && viaAdminForm.status === 401, "a staff name on the admin form is a 401");
  assert.equal(user(store, "Gwen").failedAttempts, 0);
  assert.equal(store.sessions.length, 0);
});

test("a deactivated login: checked, refused like a wrong code, and never counted", async () => {
  const store = allied();
  const sam = store.addUser({ role: "staff", name: "Sam", secretHash: STAFF_HASH, active: false });
  for (const code of [STAFF_CODE, "4822"]) {
    const result = await attemptSignIn(deps(store), staff("Sam", code), request());
    assert.ok(!result.ok, "a deactivated login is refused, right code or wrong");
    assert.deepEqual({ status: result.status, error: result.error }, { status: 401, error: STAFF_MISMATCH });
  }
  assert.deepEqual(user(store, "Sam"), sam, "even the right code changes nothing");
  assert.equal(store.sessions.length, 0);
  assert.deepEqual(store.logged.map((row) => [row.changedBy, (row.detail as Record<string, unknown>).reason]), [
    ["Sam", "inactive"],
    ["Sam", "inactive"],
  ]);
});

test("an admin: five wrong passwords pause the login for 15 minutes; then the right one signs in and clears the count", async () => {
  const store = allied();
  for (let i = 1; i <= 4; i++) {
    const wrong = await attemptSignIn(deps(store), admin("Paul@Allied.Example", `wrong-password-${i}`), request({ now: after(i) }));
    assert.deepEqual(wrong, { ok: false, status: 401, error: ADMIN_MISMATCH }, "no wrong-code mark on the admin form");
  }
  const fifth = await attemptSignIn(deps(store), admin("paul@allied.example", "wrong-password-5"), request({ now: after(5) }));
  assert.deepEqual(fifth, { ok: false, status: 423, error: "Too many wrong passwords. Try again in 15 minutes.", retryAfterSeconds: 900 });
  assert.deepEqual(user(store, "Paul").lockedUntil, after(5 + 900));
  assert.deepEqual(user(store, "Paul").failedLog, []);
  // Paused: the right password is refused as well.
  const during = await attemptSignIn(deps(store), admin("paul@allied.example", ADMIN_PASSWORD), request({ now: after(5 + 870) }));
  assert.deepEqual(during, { ok: false, status: 423, error: "Too many wrong passwords. Try again in 1 minute.", retryAfterSeconds: 30 });
  assert.equal(store.sessions.length, 0);

  const right = await attemptSignIn(deps(store), admin("paul@allied.example", ADMIN_PASSWORD), request({ now: after(5 + 900) }));
  assert.ok(right.ok, "the right password signs in once the pause has passed");
  assert.deepEqual([right.user.failedAttempts, right.user.lockedUntil, right.user.lockedAt], [0, null, null]);
  assert.deepEqual([right.session.idleSeconds, right.session.expiresAt, right.cookieMaxAgeSeconds], [900, after(5 + 900 + 12 * 3600), null]);
  assert.deepEqual(store.logged.at(-1)?.detail, { userId: right.user.id, kind: "admin", remember: false, address: "203.0.113.7", items: [], ...STAMP });
  assert.deepEqual(
    store.logged.map((row) => (row.detail as Record<string, unknown>).reason ?? row.action),
    ["wrong_secret", "wrong_secret", "wrong_secret", "wrong_secret", "wrong_secret", "locked", "sign_in"],
  );
});

test("an admin who ticks the box is signed in for 30 days with no idle limit", async () => {
  const store = allied();
  const result = await attemptSignIn(deps(store), admin("paul@allied.example", ADMIN_PASSWORD, true), request());
  assert.ok(result.ok, "the admin signs in");
  assert.deepEqual([result.session.idleSeconds, result.session.expiresAt, result.cookieMaxAgeSeconds], [null, after(30 * 86_400), 30 * 86_400]);
  assert.equal((store.logged.at(-1)?.detail as Record<string, unknown>).remember, true);
});

test("signing in on a browser that is already signed in ends that session as a switch; a failed attempt leaves it", async () => {
  const store = allied();
  const gwen = await attemptSignIn(deps(store), staff("Gwen", STAFF_CODE), request());
  assert.ok(gwen.ok, "Gwen signs in");
  const failed = await attemptSignIn(deps(store), staff("Darren", "0001"), request({ now: after(60), sessionCookie: gwen.cookieValue }));
  assert.ok(!failed.ok, "a wrong code for Darren is refused");
  assert.equal(store.sessions[0].endedAt, null);

  const darren = await attemptSignIn(deps(store), staff("Darren", STAFF_CODE), request({ now: after(120), sessionCookie: gwen.cookieValue }));
  assert.ok(darren.ok, "Darren signs in");
  assert.deepEqual([store.sessions[0].endedAt, store.sessions[0].endedReason], [after(120), "switch"]);
  assert.equal(store.sessions[1].endedAt, null);
  assert.deepEqual(
    store.logged.slice(-2).map((row) => [row.action, row.changedBy, (row.detail as Record<string, unknown>).userId, (row.detail as Record<string, unknown>).reason]),
    [
      ["sign_out", "Gwen", gwen.user.id, "switch"],
      ["sign_in", "Darren", darren.user.id, undefined],
    ],
  );
  // A cookie that names no session changes nothing.
  assert.equal((await attemptSignIn(deps(store), staff("Gwen", STAFF_CODE), request({ now: after(180), sessionCookie: "not-a-session" }))).ok, true);
});

test("nothing typed into a sign-in box ever lands in the log, and neither does a code, a password, a hash or a cookie", async () => {
  const store = allied();
  store.addUser({ role: "staff", name: "Sam", secretHash: STAFF_HASH, active: false });
  const typed = ["Zz-Typed-Name 9137", "9137", "8642", "typed.box@example.test", "typed-password-55555", "1357"];
  const cookies: string[] = [];
  const run = async (input: SignInInput, over: Partial<SignInRequest> = {}) => {
    const result = await attemptSignIn(deps(store), input, request(over));
    if (result.ok) cookies.push(result.cookieValue);
    else if (result.tryCookie) cookies.push(result.tryCookie);
    return result;
  };
  // A code typed in the name box, on a form that matches nobody.
  await run(staff("9137", "8642"));
  await run(staff("Zz-Typed-Name 9137", "8642"));
  await run(admin("typed.box@example.test", "typed-password-55555"));
  // Real logins, typed in another case: wrong, right, deactivated, locked.
  await run(staff("gWEN", "8642"));
  await run(staff("gWEN", STAFF_CODE));
  await run(staff("sAM", "8642"));
  await run(admin("PAUL@allied.example", "typed-password-55555"));
  await run(admin("PAUL@allied.example", ADMIN_PASSWORD, true));
  for (let i = 0; i < 5; i++) await run(staff("dARREN", "1357"), { now: after(i) });
  await run(staff("dARREN", STAFF_CODE), { now: after(10) });
  assert.equal(store.logged.length, 14);

  // Without the commit stamp, which on Render is hex and can spell one of these codes by chance (logText).
  const log = logText(store.logged);
  for (const text of [...typed, "gWEN", "sAM", "dARREN", "PAUL@", "paul@allied.example", STAFF_CODE, ADMIN_PASSWORD, STAFF_HASH, ADMIN_HASH, "scrypt$", ...cookies]) {
    assert.ok(!log.includes(text), `the log holds ${text}`);
  }
  for (const cookie of cookies) assert.ok(!log.includes(tokenHash(cookie)) && !log.includes(tryMark(cookie)), "nor any hash of a cookie");
  // What it does hold: the stored name of a login the form matched, or nobody.
  assert.deepEqual([...new Set(store.logged.map((row) => row.changedBy))], [null, "Gwen", "Sam", "Paul", "Darren"]);
  // Every row keeps out of every item's history in the rollback tool.
  for (const row of store.logged) {
    assert.equal(row.itemUid, null);
    assert.deepEqual((row.detail as Record<string, unknown>).items, []);
    assert.deepEqual([row.before, row.after], [null, null]);
  }
  // And only these keys are ever written.
  const keys = new Set(store.logged.flatMap((row) => Object.keys(row.detail as object)));
  assert.deepEqual([...keys].sort(), ["address", "attempts", "commit", "items", "kind", "lockedNow", "reason", "release", "remember", "userId"]);
});

test("a sign-in attempt names its own person: it never picks up whoever the request was signed in as", async () => {
  const store = allied();
  await runAsActor({ userId: 99, name: "Somebody Else" }, async () => {
    await attemptSignIn(deps(store), staff("Nobody Here", "4821"), request());
    await attemptSignIn(deps(store), staff("Gwen", "4822"), request());
    await attemptSignIn(deps(store), staff("Gwen", STAFF_CODE), request());
  });
  const gwenId = user(store, "Gwen").id;
  assert.deepEqual(
    store.logged.map((row) => [row.changedBy, (row.detail as Record<string, unknown>).userId]),
    [[null, undefined], ["Gwen", gwenId], ["Gwen", gwenId]],
  );
});

test("parallel guesses at one login cannot pass the limit together: five are counted, the rest find it locked", async () => {
  const store = allied();
  const results = await Promise.all(
    Array.from({ length: 8 }, (_, i) => attemptSignIn(deps(store), staff("Darren", `700${i}`), request({ now: after(i) }))),
  );
  assert.deepEqual(results.map((r) => (r.ok ? 200 : r.status)).sort(), [401, 401, 401, 401, 423, 423, 423, 423]);
  assert.equal(user(store, "Darren").failedAttempts, 5);
  assert.equal(user(store, "Darren").failedLog.length, 5);
  const reasons = store.logged.map((row) => (row.detail as Record<string, unknown>).reason);
  assert.equal(reasons.filter((r) => r === "wrong_secret").length, 5);
  assert.equal(reasons.filter((r) => r === "locked").length, 3);
});

test("when sign-in is busy the answer is 429, before a database connection is taken", async () => {
  const store = allied();
  const slots = createSecretSlots(1, 0);
  let free: (() => void) | undefined;
  const held = slots.run(() => new Promise<void>((resolve) => (free = resolve)));
  const result = await attemptSignIn(deps(store, { slots }), staff("Gwen", STAFF_CODE), request());
  assert.deepEqual(result, { ok: false, status: 429, error: "Sign-in is busy. Try again in a moment." });
  assert.equal(store.transactions.started, 0, "the slot comes first: no transaction was opened");
  assert.equal(store.logged.length, 0);
  free?.();
  await held;
  assert.equal((await attemptSignIn(deps(store, { slots }), staff("Gwen", STAFF_CODE), request())).ok, true);
  assert.equal(store.transactions.started, 1);
});

test("a flood of failures a stranger can repeat for ever is logged up to the budget, then summed up in one row", async () => {
  const store = allied();
  const darren = user(store, "Darren");
  await store.transaction((tx) => tx.updateUser(darren.id, { lockedAt: T0 }));
  const flood = createFloodBudget(2, 60);
  const d = deps(store, { flood });
  await attemptSignIn(d, staff("Nobody", "1111"), request({ now: after(0) }));
  await attemptSignIn(d, staff("Darren", "1111"), request({ now: after(1) }));
  await attemptSignIn(d, staff("Nobody", "1111"), request({ now: after(2) }));
  await attemptSignIn(d, staff("Darren", "1111"), request({ now: after(3) }));
  await attemptSignIn(d, admin("nobody@allied.example", "p"), request({ now: after(4) }));
  assert.deepEqual(store.logged.map((row) => (row.detail as Record<string, unknown>).reason), ["unknown_login", "locked"]);
  // A wrong code against a real, unlocked login is always logged, budget or no budget.
  const wrong = await attemptSignIn(d, staff("Gwen", "1111"), request({ now: after(5) }));
  assert.ok(!wrong.ok, "a wrong code against a real login is refused");
  assert.equal((store.logged.at(-1)?.detail as Record<string, unknown>).reason, "wrong_secret");
  assert.equal(store.logged.length, 3);

  // The first attempt after the window has ended writes the total, without being waited for.
  const next = await attemptSignIn(d, staff("Gwen", STAFF_CODE), request({ now: after(61) }));
  assert.ok(next.ok, "the right code signs in after the window has ended");
  await tick();
  const many = store.logged.filter((row) => (row.detail as Record<string, unknown>).reason === "many");
  assert.deepEqual(many, [
    {
      entity: "session",
      itemUid: null,
      action: "sign_in_failed",
      before: null,
      after: null,
      changedBy: null,
      detail: { reason: "many", count: 3, from: T0.toISOString(), to: after(60).toISOString(), items: [], ...STAMP },
    },
  ]);
});

test("signing in clears out sessions that ended or expired more than 30 days ago, and no others", async () => {
  const store = allied();
  const gwen = user(store, "Gwen");
  const old = (hash: string, over: object) => ({
    tokenHash: hash, userId: gwen.id, createdAt: after(-40 * 86_400), lastActiveAt: after(-40 * 86_400), expiresAt: after(-39 * 86_400),
    idleSeconds: 900, endedAt: null, endedReason: null, address: null, userAgent: null, ...over,
  });
  await store.transaction(async (tx) => {
    await tx.insertSession(old("expired-long-ago", {}));
    await tx.insertSession(old("ended-long-ago", { expiresAt: after(86_400), endedAt: after(-31 * 86_400), endedReason: "manual" }));
    await tx.insertSession(old("ended-last-week", { endedAt: after(-7 * 86_400), endedReason: "idle" }));
    await tx.insertSession(old("expired-yesterday", { expiresAt: after(-86_400) }));
  });
  const result = await attemptSignIn(deps(store), staff("Gwen", STAFF_CODE), request());
  assert.ok(result.ok, "Gwen signs in");
  await tick();
  assert.deepEqual(store.sessions.map((s) => s.tokenHash), ["ended-last-week", "expired-yesterday", tokenHash(result.cookieValue)]);
});

/* ---------- signing out ---------- */

test("signing out ends the session and logs it once, however many times it is asked", async () => {
  const store = allied();
  const gwen = await attemptSignIn(deps(store), staff("Gwen", STAFF_CODE), request());
  assert.ok(gwen.ok, "Gwen signs in");
  const hash = tokenHash(gwen.cookieValue);
  // Inside somebody else's request (it cannot happen, but the row must still be Gwen's).
  const first = await runAsActor({ userId: 99, name: "Somebody Else" }, () => signOut(store, { tokenHash: hash, reason: "idle", now: after(961) }));
  assert.equal(first, true);
  assert.deepEqual([store.sessions[0].endedAt, store.sessions[0].endedReason], [after(961), "idle"]);
  assert.deepEqual(store.logged.at(-1), {
    entity: "session",
    itemUid: null,
    action: "sign_out",
    before: null,
    after: null,
    changedBy: "Gwen",
    detail: { userId: gwen.user.id, reason: "idle", items: [], ...STAMP },
  });
  // A second tab, or the browser's own sign-out arriving after the server's: nothing more.
  const rows = store.logged.length;
  assert.equal(await signOut(store, { tokenHash: hash, reason: "manual", now: after(962) }), false);
  assert.equal(await signOut(store, { tokenHash: tokenHash("no such session"), reason: "manual", now: after(963) }), false);
  assert.equal(store.logged.length, rows);
  assert.equal(store.sessions[0].endedReason, "idle");
  // The stored session now tells any tab why it was signed out.
  assert.equal(sessionState(store.sessions[0], after(970)), "idle");
});

/* ---------- an admin changing their own password ---------- */

test("changing a password: the current one is checked, and wrong ones are counted against the session, not the login", async () => {
  const store = allied();
  const paul = await attemptSignIn(deps(store), admin("paul@allied.example", ADMIN_PASSWORD), request());
  const elsewhere = await attemptSignIn(deps(store), admin("paul@allied.example", ADMIN_PASSWORD, true), request({ now: after(1) }));
  assert.ok(paul.ok && elsewhere.ok, "Paul signs in on two browsers");
  // One count for the whole test, as the app has one for the whole process.
  const passwordTries = createPasswordTries();
  const ask = (current: unknown, next: unknown, now = after(60), keepTokenHash = paul.session.tokenHash) =>
    changeOwnPassword(deps(store, { passwordTries }), { userId: paul.user.id, keepTokenHash, current, next }, { now, address: "203.0.113.7" });
  const paulBefore = structuredClone(user(store, "Paul"));

  // Shape first: nothing is opened for these.
  const started = store.transactions.started;
  for (const [current, next] of [["", "a-new-long-password"], [ADMIN_PASSWORD, ""], [undefined, "a-new-long-password"], [ADMIN_PASSWORD, 7], ["x".repeat(201), "a-new-long-password"], [ADMIN_PASSWORD, "x".repeat(201)]]) {
    assert.deepEqual(await ask(current, next), { ok: false, status: 400, error: "Enter your current password and a new one." });
  }
  assert.equal(store.transactions.started, started);

  // A new password that cannot be used is refused before the current one is checked, and counts nothing.
  assert.deepEqual(await ask("not-the-password", "too short"), { ok: false, status: 400, error: "A password needs at least 12 characters." });
  assert.deepEqual(await ask(ADMIN_PASSWORD, "my paul password"), { ok: false, status: 400, error: "A password can't contain your name or email address." });
  assert.deepEqual(await ask(ADMIN_PASSWORD, ADMIN_PASSWORD), { ok: false, status: 400, error: "Choose a password different from your current one." });
  assert.equal(user(store, "Paul").failedAttempts, 0);

  const wrong = await ask("not-the-password", "a-new-long-password");
  assert.deepEqual(wrong, { ok: false, status: 401, error: "That isn't your current password." });
  assert.deepEqual(user(store, "Paul"), paulBefore, "the login's own count and pause belong to the sign-in form: untouched");
  assert.deepEqual(store.logged.at(-1), {
    entity: "session",
    itemUid: null,
    action: "sign_in_failed",
    before: null,
    after: null,
    changedBy: "Paul",
    detail: { userId: paul.user.id, kind: "admin", reason: "wrong_secret", attempts: 1, during: "password_change", address: "203.0.113.7", items: [], ...STAMP },
  });
  // Paul's other session has a count of its own.
  assert.deepEqual(await ask("not-the-password", "a-new-long-password", after(61), elsewhere.session.tokenHash), {
    ok: false, status: 401, error: "That isn't your current password.",
  });
  assert.equal((store.logged.at(-1)?.detail as Record<string, unknown>).attempts, 1);

  // The second, third and fourth are refused the same way; the fifth ends THIS session and says "sign in".
  for (let i = 2; i <= 4; i++) {
    assert.deepEqual(await ask("not-the-password", "a-new-long-password", after(60 + i)), { ok: false, status: 401, error: "That isn't your current password." });
    assert.equal((store.logged.at(-1)?.detail as Record<string, unknown>).attempts, i);
  }
  assert.deepEqual(await ask("not-the-password", "a-new-long-password", after(70)), {
    ok: false, status: 401, error: "Please sign in.", needsSignIn: true,
  });
  assert.deepEqual(store.logged.at(-1), {
    entity: "session",
    itemUid: null,
    action: "sign_in_failed",
    before: null,
    after: null,
    changedBy: "Paul",
    detail: { userId: paul.user.id, kind: "admin", reason: "wrong_secret", attempts: 5, during: "password_change", address: "203.0.113.7", items: [], ...STAMP },
  });
  assert.deepEqual(
    store.sessions.map((s) => [s.endedAt, s.endedReason]),
    [[after(70), "wrong_password"], [null, null]],
    "only the session that guessed is ended",
  );
  assert.equal(sessionState(store.sessions[0], after(71)), "ended");
  assert.deepEqual(user(store, "Paul"), paulBefore, "five wrong ones here neither count against the login nor pause it");
  assert.equal(await verifySecret(ADMIN_PASSWORD, user(store, "Paul").secretHash, PEPPER), true, "nothing was changed");

  // A request that was already on its way when the fifth landed gets no further guess, not even the right one.
  const rows = store.logged.length;
  assert.deepEqual(await ask(ADMIN_PASSWORD, "a-new-long-password", after(71)), { ok: false, status: 401, error: "Please sign in.", needsSignIn: true });
  assert.equal(store.logged.length, rows);
  assert.equal(await verifySecret(ADMIN_PASSWORD, user(store, "Paul").secretHash, PEPPER), true);
  // The sign-in form is untouched by all of it: the right password signs in at once.
  assert.equal((await attemptSignIn(deps(store), admin("paul@allied.example", ADMIN_PASSWORD), request({ now: after(80) }))).ok, true);
  const log = JSON.stringify(store.logged);
  assert.ok(!log.includes("not-the-password") && !log.includes("a-new-long-password"), "neither the guessed password nor the new one is in the log");
});

test("changing a password: the sign-in pause does not block it, and the right current password starts the session's count again", async () => {
  const store = allied();
  const paulRow = user(store, "Paul");
  await store.transaction((tx) => tx.updateUser(paulRow.id, { mustChangeSecret: true }));
  const paul = await attemptSignIn(deps(store), admin("paul@allied.example", ADMIN_PASSWORD), request());
  assert.ok(paul.ok, "Paul signs in before the form is paused");
  // Somebody who knows Paul's email keeps it paused from outside: five wrong passwords at the sign-in form.
  for (let i = 0; i < 5; i++) await attemptSignIn(deps(store), admin("paul@allied.example", `wrong-password-${i}`), request({ now: after(10 + i) }));
  assert.equal(lockStatus(user(store, "Paul"), after(30)).locked, true);
  assert.equal((await attemptSignIn(deps(store), admin("paul@allied.example", ADMIN_PASSWORD), request({ now: after(20) }))).ok, false, "the form is paused");

  const passwordTries = createPasswordTries();
  const ask = (current: string, next: string, now: Date) =>
    changeOwnPassword(deps(store, { passwordTries }), { userId: paulRow.id, keepTokenHash: paul.session.tokenHash, current, next }, { now, address: null });
  // Paul, signed in and made to choose a password, mistypes the temporary one four times, then gets it right.
  for (let i = 1; i <= 4; i++) assert.equal((await ask("not-the-password", "a-new-long-password", after(30 + i))).ok, false);
  assert.deepEqual(await ask(ADMIN_PASSWORD, "a-new-long-password", after(40)), { ok: true }, "his session can do the one thing it is allowed to");
  assert.equal(user(store, "Paul").mustChangeSecret, false);
  assert.equal(store.sessions[0].endedAt, null);
  // The count went with the old password: four more mistakes now are four, not eight.
  for (let i = 1; i <= 4; i++) {
    assert.deepEqual(await ask("not-the-password", "another-long-password", after(50 + i)), { ok: false, status: 401, error: "That isn't your current password." });
    assert.equal((store.logged.at(-1)?.detail as Record<string, unknown>).attempts, i);
  }
  assert.equal(store.sessions[0].endedAt, null);
});

test("changing a password also clears the login's own wrong-password count and pause at the sign-in form", async () => {
  const store = allied();
  const paul = await attemptSignIn(deps(store), admin("paul@allied.example", ADMIN_PASSWORD), request());
  assert.ok(paul.ok, "Paul signs in before the form is paused");
  // Five wrong passwords at the sign-in form, from anywhere: the login is paused for 15 minutes.
  for (let i = 0; i < 5; i++) await attemptSignIn(deps(store), admin("paul@allied.example", `wrong-password-${i}`), request({ now: after(10 + i) }));
  const paused = user(store, "Paul");
  assert.deepEqual([paused.failedAttempts, paused.lockedUntil], [5, after(14 + 900)]);

  const done = await changeOwnPassword(
    deps(store, { passwordTries: createPasswordTries() }),
    { userId: paul.user.id, keepTokenHash: paul.session.tokenHash, current: ADMIN_PASSWORD, next: "a-new-long-password" },
    { now: after(60), address: null },
  );
  assert.deepEqual(done, { ok: true });
  // The password those five were guesses at is gone, and with it the count and the pause they left.
  const changed = user(store, "Paul");
  assert.deepEqual(
    [changed.failedAttempts, changed.failedLog, changed.lockedAt, changed.lockedUntil],
    [0, [], null, null],
    "no wrong passwords and no pause are left on the login",
  );
  assert.deepEqual(lockStatus(changed, after(61)), { locked: false });
  // So the new password signs in at once, well inside what was left of the 15 minutes.
  const again = await attemptSignIn(deps(store), admin("paul@allied.example", "a-new-long-password"), request({ now: after(70) }));
  assert.equal(again.ok, true, "the new password signs in straight away");
});

/**
 * The database as changeOwnPassword sees it, with one fault to order. Set `next` and the next
 * transaction fails that way, once: "log" and "update" as that write is made, "commit" when everything
 * was written and the commit itself fails. Either way the store keeps nothing of that transaction.
 */
function faultyStore(store: MemoryAuthStore): { store: AuthStore; next: "log" | "update" | "commit" | null } {
  const lost = async (): Promise<never> => {
    throw new Error("connection lost");
  };
  const faulty: { store: AuthStore; next: "log" | "update" | "commit" | null } = {
    next: null,
    store: {
      ...store,
      transaction<T>(fn: (tx: AuthTx) => Promise<T>): Promise<T> {
        const fault = faulty.next;
        faulty.next = null;
        return store.transaction(async (tx) => {
          const result = await fn(fault === "log" ? { ...tx, log: lost } : fault === "update" ? { ...tx, updateUser: lost } : tx);
          if (fault === "commit") throw new Error("commit failed");
          return result;
        });
      },
    },
  };
  return faulty;
}

test("changing a password: a wrong one the database kept no record of is not counted, so a fault cannot shut a live session out", async () => {
  const store = allied();
  const database = faultyStore(store);
  const passwordTries = createPasswordTries();
  const here = await attemptSignIn(deps(store), admin("paul@allied.example", ADMIN_PASSWORD), request());
  const elsewhere = await attemptSignIn(deps(store), admin("paul@allied.example", ADMIN_PASSWORD, true), request({ now: after(1) }));
  assert.ok(here.ok && elsewhere.ok, "Paul is signed in on two browsers");
  const ask = (session: { tokenHash: string }, current: string, now: Date) =>
    changeOwnPassword(
      { store: database.store, pepper: PEPPER, passwordTries },
      { userId: here.user.id, keepTokenHash: session.tokenHash, current, next: "a-new-long-password" },
      { now, address: null },
    );
  const wrongOne = { ok: false, status: 401, error: "That isn't your current password." };
  const state = (session: { tokenHash: string }) => [
    passwordTries.count(session.tokenHash),
    store.sessions.find((s) => s.tokenHash === session.tokenHash)?.endedReason,
    store.logged.length,
  ];

  // The other browser first. Four wrong ones, each recorded and counted.
  for (let i = 1; i <= 4; i++) assert.deepEqual(await ask(elsewhere.session, "not-the-password", after(10 + i)), wrongOne);
  const rows = store.logged.length;
  assert.deepEqual(state(elsewhere.session), [4, null, rows]);
  // The fifth, and the database fails as its row is written: the request fails, and nothing of it is kept.
  database.next = "log";
  await assert.rejects(ask(elsewhere.session, "not-the-password", after(20)), /connection lost/);
  assert.deepEqual(state(elsewhere.session), [4, null, rows], "no row, the session not ended, and so not counted either");
  // The same when the row and the end of the session were written and the commit itself failed.
  database.next = "commit";
  await assert.rejects(ask(elsewhere.session, "not-the-password", after(21)), /commit failed/);
  assert.deepEqual(state(elsewhere.session), [4, null, rows], "an undone transaction leaves the count where it was");
  // So the next wrong one is the fifth, not the seventh: recorded as the fifth, and it ends that session.
  assert.deepEqual(await ask(elsewhere.session, "not-the-password", after(22)), { ok: false, status: 401, error: "Please sign in.", needsSignIn: true });
  assert.deepEqual(state(elsewhere.session), [5, "wrong_password", rows + 1]);
  assert.equal((store.logged.at(-1)?.detail as Record<string, unknown>).attempts, 5);

  // This browser. Four wrong ones, then a fault on the fifth.
  for (let i = 1; i <= 4; i++) assert.deepEqual(await ask(here.session, "not-the-password", after(30 + i)), wrongOne);
  database.next = "log";
  await assert.rejects(ask(here.session, "not-the-password", after(40)), /connection lost/);
  assert.deepEqual(state(here.session), [4, null, rows + 5]);
  // A fault while nothing was being counted takes nothing off the count: the right current password,
  // and the write of the new one fails.
  database.next = "update";
  await assert.rejects(ask(here.session, ADMIN_PASSWORD, after(41)), /connection lost/);
  assert.deepEqual(state(here.session), [4, null, rows + 5], "only a wrong one that was counted is taken back");
  assert.equal(await verifySecret(ADMIN_PASSWORD, user(store, "Paul").secretHash, PEPPER), true, "the password is still the old one");
  // The session is live and was never told to sign in, so the form must still work for it:
  // the right current password changes the password.
  assert.deepEqual(await ask(here.session, ADMIN_PASSWORD, after(42)), { ok: true }, "the fault on the fifth did not shut this session out");
  assert.equal(await verifySecret("a-new-long-password", user(store, "Paul").secretHash, PEPPER), true);
  assert.equal(database.next, null, "every fault that was ordered happened");
});

test("the count of wrong current passwords is kept for a bounded number of sessions", () => {
  const tries = createPasswordTries(2);
  assert.equal(tries.count("a"), 0);
  assert.deepEqual([tries.wrong("a"), tries.wrong("a"), tries.wrong("b")], [1, 2, 1]);
  assert.deepEqual([tries.count("a"), tries.count("b")], [2, 1]);
  // A third session: the one that was wrong longest ago makes room.
  assert.equal(tries.wrong("c"), 1);
  assert.deepEqual([tries.count("a"), tries.count("b"), tries.count("c")], [0, 1, 1]);
  // Being wrong again moves a session to the back of that queue.
  assert.equal(tries.wrong("b"), 2);
  assert.equal(tries.wrong("d"), 1);
  assert.deepEqual([tries.count("b"), tries.count("c"), tries.count("d")], [2, 0, 1]);
  tries.clear("b");
  assert.equal(tries.count("b"), 0);
  tries.clear("never seen");
  // One taken back (the database kept no record of it): down by one, never below none.
  assert.deepEqual([tries.wrong("e"), tries.wrong("e"), tries.wrong("e")], [1, 2, 3]);
  tries.undo("e");
  assert.equal(tries.count("e"), 2);
  assert.equal(tries.wrong("e"), 3, "the next wrong one is counted from there");
  for (let i = 0; i < 5; i++) tries.undo("e");
  assert.equal(tries.count("e"), 0);
  tries.undo("never seen");
  assert.equal(tries.count("never seen"), 0);
  assert.equal(tries.wrong("never seen"), 1);
});

test("changing a password: the new hash, the flag cleared, every other session of theirs ended, one log row", async () => {
  const store = allied();
  const paulRow = user(store, "Paul");
  await store.transaction((tx) => tx.updateUser(paulRow.id, { mustChangeSecret: true, failedAttempts: 2 }));
  const here = await attemptSignIn(deps(store), admin("paul@allied.example", ADMIN_PASSWORD), request());
  const elsewhere = await attemptSignIn(deps(store), admin("paul@allied.example", ADMIN_PASSWORD, true), request({ now: after(1) }));
  const gwen = await attemptSignIn(deps(store), staff("Gwen", STAFF_CODE), request({ now: after(2) }));
  assert.ok(here.ok && elsewhere.ok && gwen.ok, "Paul signs in on two browsers, and Gwen on one");
  assert.equal(here.user.mustChangeSecret, true);
  const rows = store.logged.length;

  const done = await runAsActor({ userId: paulRow.id, name: "Paul" }, () =>
    changeOwnPassword(
      deps(store),
      { userId: paulRow.id, keepTokenHash: here.session.tokenHash, current: ADMIN_PASSWORD, next: "a-new-long-password" },
      { now: after(60), address: null },
    ),
  );
  assert.deepEqual(done, { ok: true });
  const paul = user(store, "Paul");
  assert.notEqual(paul.secretHash, ADMIN_HASH);
  assert.equal(await verifySecret("a-new-long-password", paul.secretHash, PEPPER), true);
  assert.equal(await verifySecret(ADMIN_PASSWORD, paul.secretHash, PEPPER), false);
  assert.deepEqual([paul.mustChangeSecret, paul.failedAttempts, paul.lockedUntil, paul.updatedBy, paul.updatedAt], [false, 0, null, "Paul", after(60)]);
  assert.deepEqual(
    store.sessions.map((s) => [s.userId === paul.id ? "Paul" : "Gwen", s.endedReason]),
    [["Paul", null], ["Paul", "password_changed"], ["Gwen", null]],
  );
  assert.deepEqual(store.logged.slice(rows), [
    {
      entity: "session",
      itemUid: null,
      action: "password_changed",
      before: null,
      after: null,
      changedBy: "Paul",
      detail: { userId: paul.id, items: [], ...STAMP },
    },
  ]);
  assert.ok(!JSON.stringify(store.logged).includes("a-new-long-password"), "the new password is not in the log");
  // The old password no longer signs in; the new one does.
  assert.equal((await attemptSignIn(deps(store), admin("paul@allied.example", ADMIN_PASSWORD), request({ now: after(120) }))).ok, false);
  assert.equal((await attemptSignIn(deps(store), admin("paul@allied.example", "a-new-long-password"), request({ now: after(130) }))).ok, true);
});

test("changing a password is for admins who are still there: staff codes are reset by an admin", async () => {
  const store = allied();
  const gwen = user(store, "Gwen");
  const args = { keepTokenHash: "h", current: "whatever-current", next: "a-new-long-password" };
  assert.deepEqual(await changeOwnPassword(deps(store), { userId: gwen.id, ...args }, { now: T0, address: null }), {
    ok: false, status: 403, error: "Codes are reset by an admin.",
  });
  assert.deepEqual(await changeOwnPassword(deps(store), { userId: 999, ...args }, { now: T0, address: null }), {
    ok: false, status: 401, error: "Please sign in.", needsSignIn: true,
  });
  const paul = user(store, "Paul");
  await store.transaction((tx) => tx.updateUser(paul.id, { active: false }));
  assert.deepEqual(await changeOwnPassword(deps(store), { userId: paul.id, ...args, current: ADMIN_PASSWORD }, { now: T0, address: null }), {
    ok: false, status: 401, error: "Please sign in.", needsSignIn: true,
  });
  assert.equal(store.logged.length, 0);
  // Busy is a 429 here too.
  const slots = createSecretSlots(1, 0);
  let free: (() => void) | undefined;
  const held = slots.run(() => new Promise<void>((resolve) => (free = resolve)));
  assert.deepEqual(await changeOwnPassword(deps(store, { slots }), { userId: gwen.id, ...args }, { now: T0, address: null }), {
    ok: false, status: 429, error: "Sign-in is busy. Try again in a moment.",
  });
  free?.();
  await held;
});

/* ---------- the stores keep their promises ---------- */

test("the in-memory store: a transaction that throws is undone, names and emails are unique, a session ends once", async () => {
  const store = allied();
  const gwen = user(store, "Gwen");
  await assert.rejects(
    store.transaction(async (tx) => {
      await tx.updateUser(gwen.id, { failedAttempts: 3, active: false });
      await tx.log({ entity: "user", itemUid: null, action: "update_user", before: null, after: null });
      throw new Error("after the writes");
    }),
    /after the writes/,
  );
  assert.deepEqual(user(store, "Gwen"), gwen);
  assert.equal(store.logged.length, 0);
  assert.deepEqual(store.transactions, { started: 1, undone: 1 });

  // A row handed out is a copy.
  const copy = await store.transaction((tx) => tx.userById(gwen.id));
  assert.ok(copy, "Gwen's row is handed out");
  copy.failedLog.push({ at: "x", mark: "x", address: null });
  copy.name = "Changed";
  assert.deepEqual(user(store, "Gwen"), gwen);

  const taken = { role: "staff", nameKey: "gwen", name: "GWEN", email: null, secretHash: STAFF_HASH, mustChangeSecret: false, grants: {}, createdBy: "Paul", at: T0 } as const;
  assert.equal(await store.transaction((tx) => tx.insertUser(taken)), null, "a taken name is an answer, not an error");
  assert.equal(await store.transaction((tx) => tx.insertUser({ ...taken, role: "admin", nameKey: "paul two", name: "Paul Two", email: "paul@allied.example" })), null);
  const noel = await store.transaction((tx) => tx.insertUser({ ...taken, nameKey: "noel", name: "Noel" }));
  assert.ok(noel && noel.id > gwen.id && noel.active && noel.createdBy === "Paul", "Noel is added after Gwen, active, created by Paul");
  await assert.rejects(store.transaction((tx) => tx.updateUser(noel.id, { name: "Gwen", nameKey: "gwen" })), (err: unknown) => err instanceof LoginTakenError && err.field === "name");
  await assert.rejects(store.transaction((tx) => tx.updateUser(user(store, "Paul").id, { email: null }).then(() => tx.updateUser(noel.id, { email: "paul@allied.example" })).then(() => tx.updateUser(user(store, "Paul").id, { email: "paul@allied.example" }))), (err: unknown) => err instanceof LoginTakenError && err.field === "email");
  assert.equal(user(store, "Paul").email, "paul@allied.example", "and that transaction was undone");
  // Renaming a login to its own name is not a clash.
  assert.equal((await store.transaction((tx) => tx.updateUser(noel.id, { name: "NOEL" }))).name, "NOEL");

  assert.deepEqual((await store.listUsers()).map((u) => u.name), ["Darren", "Gwen", "NOEL", "Paul"]);
  await store.transaction((tx) => tx.updateUser(gwen.id, { active: false }));
  assert.deepEqual((await store.listUsers()).map((u) => u.name), ["Darren", "NOEL", "Paul", "Gwen"], "active logins first, then by name");
  assert.equal(await store.transaction((tx) => tx.activeAdminCount()), 1);
  assert.equal((await store.transaction((tx) => tx.userByNameKey("gwen")))?.active, false, "a deactivated login still holds its name");
  assert.equal((await store.transaction((tx) => tx.userByEmail("paul@allied.example")))?.name, "Paul");

  const session = (hash: string, userId: number) => ({
    tokenHash: hash, userId, createdAt: T0, lastActiveAt: T0, expiresAt: after(3600), idleSeconds: 900, endedAt: null, endedReason: null, address: null, userAgent: null,
  });
  await store.transaction(async (tx) => {
    for (const hash of ["a", "b", "c"]) await tx.insertSession(session(hash, noel.id));
    await tx.insertSession(session("d", gwen.id));
  });
  assert.equal((await store.transaction((tx) => tx.endSession("a", "manual", after(1))))?.userName, "NOEL");
  assert.equal(await store.transaction((tx) => tx.endSession("a", "idle", after(2))), null, "already ended");
  assert.equal(await store.transaction((tx) => tx.endUserSessions(noel.id, "secret_reset", after(3), "c")), 1);
  assert.deepEqual(store.sessions.map((s) => s.endedReason), ["manual", "secret_reset", null, null]);
  await store.touchSession("c", after(40));
  await store.touchSession("c", after(20));
  await store.touchSession("a", after(40));
  assert.deepEqual(store.sessions.map((s) => s.lastActiveAt), [T0, T0, after(40), T0], "only a live session moves, and only forward");
});

test("the in-memory store: facts about the sign-in set-up are kept by key, and every open session can be ended at once", async () => {
  const store = allied();
  assert.equal(await store.transaction((tx) => tx.authMeta("secret_check")), null, "nothing recorded yet");
  await store.transaction((tx) => tx.setAuthMeta("secret_check", "first", T0));
  assert.equal(await store.transaction((tx) => tx.authMeta("secret_check")), "first");
  assert.equal(await store.transaction((tx) => tx.authMeta("something_else")), null);
  // Written again, it is replaced, not added.
  await store.transaction((tx) => tx.setAuthMeta("secret_check", "second", after(60)));
  assert.equal(await store.transaction((tx) => tx.authMeta("secret_check")), "second");
  assert.deepEqual(store.meta, { secret_check: "second" });
  // And it is part of the transaction: undone with everything else when the work throws.
  await assert.rejects(
    store.transaction(async (tx) => {
      await tx.setAuthMeta("secret_check", "third", after(120));
      await tx.endAllSessions("secret_replaced", after(120));
      throw new Error("stop");
    }),
    /stop/,
  );
  assert.deepEqual(store.meta, { secret_check: "second" });

  const gwen = await attemptSignIn(deps(store), staff("Gwen", STAFF_CODE), request());
  const darren = await attemptSignIn(deps(store), staff("Darren", STAFF_CODE), request({ now: after(1) }));
  const paul = await attemptSignIn(deps(store), admin("paul@allied.example", ADMIN_PASSWORD, true), request({ now: after(2) }));
  assert.ok(gwen.ok && darren.ok && paul.ok, "Gwen, Darren and Paul sign in");
  await signOut(store, { tokenHash: gwen.session.tokenHash, reason: "manual", now: after(10) });
  const rows = store.logged.length;
  assert.equal(await store.transaction((tx) => tx.endAllSessions("secret_replaced", after(20))), 2, "only the two still open");
  assert.deepEqual(
    store.sessions.map((s) => [s.endedAt, s.endedReason]),
    [[after(10), "manual"], [after(20), "secret_replaced"], [after(20), "secret_replaced"]],
    "a session that had already ended keeps its own time and reason",
  );
  assert.equal(await store.transaction((tx) => tx.endAllSessions("secret_replaced", after(30))), 0);
  assert.equal(store.logged.length, rows, "the store writes no rows of its own: the caller logs what it did");
  // Every tab of every person is told its session has ended.
  for (const session of store.sessions) assert.equal(sessionState(session, after(40)), "ended");
});

/** A stand-in for a node-postgres pool: records what it is sent and answers from `answer`. */
function fakePool(answer: (text: string, params: unknown[]) => { rows?: unknown[]; rowCount?: number } | Error = () => ({})) {
  const calls: { text: string; params: unknown[] }[] = [];
  const state = { connected: 0, released: 0 };
  const query = async (text: string, params: unknown[] = []) => {
    calls.push({ text: text.replace(/\s+/g, " ").trim(), params });
    const result = answer(text, params);
    if (result instanceof Error) throw result;
    return { rows: result.rows ?? [], rowCount: result.rowCount ?? result.rows?.length ?? 0 };
  };
  const pool = {
    query,
    connect: async () => ((state.connected += 1), { query, release: () => (state.released += 1) }),
  };
  return { calls, state, store: createPgAuthStore(() => pool as never) };
}

const DB_ROW = {
  id: "4", role: "staff", name: "Gwen", name_key: "gwen", email: null, secret_hash: STAFF_HASH, must_change_secret: false,
  grants: { tags: true, nope: true }, active: true, failed_attempts: 1,
  failed_log: [{ at: "2026-12-15T01:00:00.000Z", mark: "m", address: "1.2.3.4" }, "junk", { mark: "no time" }],
  locked_at: null, locked_until: null, last_sign_in_at: null, bootstrap_mark: null, created_by: "Paul", created_at: T0, updated_by: "Paul", updated_at: T0,
};

test("the Postgres store reads the login a form names with its row locked, inside one transaction", async () => {
  const { calls, state, store } = fakePool((text) => (text.includes("FROM platform_users") ? { rows: [DB_ROW] } : {}));
  const found = await store.transaction((tx) => tx.userForSignIn({ kind: "staff", nameKey: "gwen" }));
  assert.deepEqual(calls.map((c) => c.text.split(" ")[0]), ["BEGIN", "SELECT", "SELECT", "COMMIT"]);
  // First a lock on the NAME, held to the end of the transaction, whether or not any login has it:
  // two attempts on a name nobody has must queue exactly as two on a real one do.
  assert.equal(calls[1].text, "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))");
  assert.deepEqual(calls[1].params, ["staff:gwen"]);
  assert.match(calls[2].text, /FROM platform_users WHERE name_key = \$1 AND role IN \('staff', 'warehouse'\) FOR UPDATE$/);
  assert.deepEqual(calls[2].params, ["gwen"]);
  assert.deepEqual(state, { connected: 1, released: 1 });
  // The row as the rules read it: a numeric id, cleaned grants, only well-formed wrong-code entries.
  assert.equal(found?.id, 4);
  assert.deepEqual(found?.grants, { tags: true });
  assert.deepEqual(found?.failedLog, [{ at: "2026-12-15T01:00:00.000Z", mark: "m", address: "1.2.3.4" }]);
  assert.equal(found?.secretHash, STAFF_HASH);

  calls.length = 0;
  await store.transaction(async (tx) => {
    await tx.userForSignIn({ kind: "admin", email: "paul@allied.example" });
    await tx.userById(4);
    await tx.userByNameKey("gwen");
    await tx.userByEmail("paul@allied.example");
    await tx.activeAdminCount();
  });
  // The admin form's lock is on the email, and can never be the same lock as a staff name spelt the same way.
  assert.equal(calls[1].text, "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))");
  assert.deepEqual(calls[1].params, ["admin:paul@allied.example"]);
  assert.match(calls[2].text, /FROM platform_users WHERE email = \$1 AND role = 'admin' FOR UPDATE$/);
  assert.match(calls[3].text, /FROM platform_users WHERE id = \$1 FOR UPDATE$/);
  assert.match(calls[4].text, /FROM platform_users WHERE name_key = \$1$/, "a look-up for a clash takes no lock");
  assert.match(calls[5].text, /FROM platform_users WHERE email = \$1$/);
  assert.equal(calls[6].text, "SELECT id FROM platform_users WHERE role = 'admin' AND active ORDER BY id FOR UPDATE");
  // Only the sign-in look-up takes the name lock: nothing else can wait on it, or hold it and wait on a sign-in.
  assert.equal(calls.filter((c) => c.text.includes("pg_advisory")).length, 1);
  // No SELECT ever asks for more than the listed columns.
  for (const c of calls) assert.doesNotMatch(c.text, /SELECT \*/);
});

test("a sign-in for a name nobody has holds the name's lock while it burns the time of a real check", async (t) => {
  // What gave names away: an attempt on a real name waits for the one before it (the row lock is held
  // through the hash), while two on an unknown name hashed side by side. Now both take the name's lock
  // first and hash while holding it. This reads the order straight off the connection.
  const order: string[] = [];
  const { calls, state, store } = fakePool((text) => {
    order.push(text.replace(/\s+/g, " ").trim().split(" ").slice(0, 2).join(" "));
    return {};
  });
  const realScrypt = crypto.scrypt;
  t.mock.method(crypto, "scrypt", (...args: Parameters<typeof crypto.scrypt>) => {
    order.push("the hash");
    return (realScrypt as (...a: unknown[]) => void)(...args);
  });
  for (const [input, lockedOn] of [
    [staff("Nobody Here", "4821"), "staff:nobody here"],
    [admin("Nobody@Allied.Example", "whatever-it-is"), "admin:nobody@allied.example"],
  ] as const) {
    order.length = 0;
    calls.length = 0;
    const result = await attemptSignIn({ store, pepper: PEPPER, flood: createFloodBudget() }, input, request());
    assert.ok(!result.ok && result.status === 401, "a name nobody has is a 401");
    assert.deepEqual(order, ["BEGIN", "SELECT pg_advisory_xact_lock(hashtextextended($1,", "SELECT id,", "the hash", "INSERT INTO", "COMMIT"]);
    assert.deepEqual(calls[1].params, [lockedOn]);
  }
  assert.deepEqual(state, { connected: 2, released: 2 });
});

test("the Postgres store: the sign-in set-up's facts, and ending every open session", async () => {
  const { calls, store } = fakePool((text) => (text.includes("FROM platform_auth_meta") ? { rows: [{ value: "stored-fingerprint" }] } : { rowCount: 7 }));
  await store.transaction(async (tx) => {
    assert.equal(await tx.authMeta("secret_check"), "stored-fingerprint");
    await tx.setAuthMeta("secret_check", "new-fingerprint", T0);
    assert.equal(await tx.endAllSessions("secret_replaced", T0), 7);
  });
  const [, read, write, endAll] = calls;
  // Read with its row locked: a second instance booting at the same moment waits, then sees what the first wrote.
  assert.equal(read.text, "SELECT value FROM platform_auth_meta WHERE key = $1 FOR UPDATE");
  assert.deepEqual(read.params, ["secret_check"]);
  assert.equal(
    write.text,
    "INSERT INTO platform_auth_meta (key, value, updated_at) VALUES ($1, $2, $3) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at",
  );
  assert.deepEqual(write.params, ["secret_check", "new-fingerprint", T0]);
  assert.equal(endAll.text, "UPDATE platform_sessions SET ended_at = $1, ended_reason = $2 WHERE ended_at IS NULL");
  assert.deepEqual(endAll.params, [T0, "secret_replaced"]);
  // No row is "nothing recorded yet", not an error.
  assert.equal(await fakePool().store.transaction((tx) => tx.authMeta("secret_check")), null);
});

test("the Postgres store undoes a transaction that throws, and says which of name or email was taken", async () => {
  const boom = fakePool();
  await assert.rejects(boom.store.transaction(async (tx) => { await tx.log({ entity: "user", itemUid: null, action: "x", before: null, after: null }); throw new Error("stop"); }), /stop/);
  assert.deepEqual(boom.calls.map((c) => c.text.split(" ")[0]), ["BEGIN", "INSERT", "ROLLBACK"]);
  assert.match(boom.calls[1].text, /^INSERT INTO platform_change_log/);
  assert.deepEqual(boom.state, { connected: 1, released: 1 });

  const clash = (constraint: string) => fakePool((text) => (text.startsWith("UPDATE platform_users") ? Object.assign(new Error("duplicate key"), { code: "23505", constraint }) : {}));
  await assert.rejects(clash("platform_users_name_key").store.transaction((tx) => tx.updateUser(4, { name: "Gwen", nameKey: "gwen" })), (err: unknown) => err instanceof LoginTakenError && err.field === "name");
  await assert.rejects(clash("platform_users_email").store.transaction((tx) => tx.updateUser(4, { email: "paul@allied.example" })), (err: unknown) => err instanceof LoginTakenError && err.field === "email");
  // Any other database error is passed on as it is.
  await assert.rejects(clash("something_else").store.transaction((tx) => tx.updateUser(4, { name: "x" })), /duplicate key/);
  await assert.rejects(fakePool().store.transaction((tx) => tx.updateUser(4, { name: "x" })), /No login with id 4/);
});

test("the Postgres store writes only the columns it is given, and ends a session only once", async () => {
  const { calls, store } = fakePool((text) => {
    if (text.includes("UPDATE platform_users") || text.includes("INSERT INTO platform_users")) return { rows: [DB_ROW] };
    if (text.includes("UPDATE platform_sessions s")) return { rows: [] };
    return { rowCount: 2 };
  });
  await store.transaction(async (tx) => {
    await tx.updateUser(4, { failedAttempts: 2, failedLog: [{ at: "t", mark: "m", address: null }], lockedAt: null, grants: { tags: true, junk: true } as never });
    await tx.insertUser({ role: "staff", name: "Gwen", nameKey: "gwen", email: null, secretHash: STAFF_HASH, mustChangeSecret: false, grants: { tags: true }, createdBy: "Paul", at: T0 });
    assert.equal(await tx.endSession("hash", "idle", T0), null, "nothing to end means nothing to log");
    assert.equal(await tx.endUserSessions(4, "deactivated", T0), 2);
    await tx.endUserSessions(4, "password_changed", T0, "keep");
  });
  const [, update, insert, end, endAll, endOthers] = calls;
  assert.match(update.text, /^UPDATE platform_users SET grants = \$2::jsonb, failed_attempts = \$3, failed_log = \$4::jsonb, locked_at = \$5 WHERE id = \$1 RETURNING id, role, /);
  assert.deepEqual(update.params, [4, '{"tags":true}', 2, '[{"at":"t","mark":"m","address":null}]', null]);
  assert.match(insert.text, /^INSERT INTO platform_users .* ON CONFLICT DO NOTHING RETURNING id, role, /);
  assert.deepEqual(insert.params, ["staff", "Gwen", "gwen", null, STAFF_HASH, false, '{"tags":true}', null, "Paul", T0]);
  assert.match(end.text, /^UPDATE platform_sessions s SET ended_at = \$2, ended_reason = \$3 FROM platform_users u WHERE s\.token_hash = \$1 AND s\.ended_at IS NULL AND u\.id = s\.user_id RETURNING /);
  assert.deepEqual(end.params, ["hash", T0, "idle"]);
  assert.match(endAll.text, /WHERE user_id = \$1 AND ended_at IS NULL AND \(\$4::text IS NULL OR token_hash <> \$4\)$/);
  assert.deepEqual(endAll.params, [4, T0, "deactivated", null]);
  assert.deepEqual(endOthers.params, [4, T0, "password_changed", "keep"]);
});

test("the Postgres store outside a transaction: one query each, and a session comes back with its login", async () => {
  const joined = {
    token_hash: "hash", user_id: "4", created_at: T0, last_active_at: T0, expires_at: after(3600), idle_seconds: 900, ended_at: null, ended_reason: null,
    address: "1.2.3.4", user_agent: "UA", ...Object.fromEntries(Object.entries(DB_ROW).map(([k, v]) => [`u_${k}`, v])),
  };
  const { calls, state, store } = fakePool((text) => (text.includes("JOIN platform_users") ? { rows: [joined] } : text.includes("FROM platform_users") ? { rows: [DB_ROW, DB_ROW] } : { rowCount: 3 }));
  const found = await store.findSession("hash");
  assert.deepEqual(found?.session, {
    tokenHash: "hash", userId: 4, createdAt: T0, lastActiveAt: T0, expiresAt: after(3600), idleSeconds: 900, endedAt: null, endedReason: null, address: "1.2.3.4", userAgent: "UA",
  });
  assert.deepEqual([found?.user.id, found?.user.name, found?.user.nameKey, found?.user.createdBy], [4, "Gwen", "gwen", "Paul"]);
  assert.match(calls[0].text, /FROM platform_sessions s JOIN platform_users u ON u\.id = s\.user_id WHERE s\.token_hash = \$1$/);
  await store.touchSession("hash", after(60));
  assert.equal(calls[1].text, "UPDATE platform_sessions SET last_active_at = $2 WHERE token_hash = $1 AND ended_at IS NULL AND last_active_at < $2");
  assert.equal(await store.deleteOldSessions(after(-30 * 86_400)), 3);
  assert.equal(calls[2].text, "DELETE FROM platform_sessions WHERE COALESCE(ended_at, expires_at) < $1");
  assert.equal((await store.listUsers()).length, 2);
  assert.match(calls[3].text, /FROM platform_users ORDER BY active DESC, name_key, id$/);
  await store.log({ entity: "session", itemUid: null, action: "sign_in_failed", before: null, after: null, changedBy: NO_ACTOR });
  assert.match(calls[4].text, /^INSERT INTO platform_change_log/);
  assert.equal(calls[4].params[6], null);
  assert.equal(state.connected, 0, "no transaction for any of these");
  assert.equal((await fakePool().store.findSession("unknown")), null);
});
