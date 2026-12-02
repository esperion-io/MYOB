/**
 * What each login may open and do (1.20). Pure: no database, no request.
 *
 * A login has a role, and the role has a template. An admin can open
 * everything. A staff or warehouse login starts from its template (Inventory
 * and item pages) and an admin ticks more on, or the template's off, per
 * person: those ticks are the `grants` column, an override of the template,
 * so a later change to a template reaches everyone who was never given a
 * tick of their own.
 *
 * The server decides with these functions at each route; hiding a tab in the
 * browser is only cosmetic. A role that is not one of the three gets nothing.
 * A grant that is not a true or false is no tick at all: it is dropped and
 * the template decides, which for Inventory is "yes". So the Users API
 * refuses one outright (routes/admin.ts ticksMalformed) rather than store
 * something other than what was sent.
 */

export type Role = "admin" | "staff" | "warehouse";

/** Everything an admin can tick for a staff or warehouse login. */
export const GRANTABLE = [
  "inventory",
  "overview",
  "products",
  "suppliers",
  "purchasing",
  "item_edits",
  "tags",
  "approve_counts",
  "approve_moves",
] as const;

export type Grantable = (typeof GRANTABLE)[number];

/** What a route can ask for. "signed_in" is any login at all. */
export type Permission = Grantable | "admin" | "signed_in";

/** One login's answer for every permission, as sent to the browser. */
export type Can = Record<Grantable | "admin", boolean>;

/**
 * What a new staff or warehouse login can do before anyone ticks anything:
 * Inventory and item pages, nothing else. The two are the same today; they
 * are kept apart because Allied think of them as different jobs and the
 * stock-count work to come (Part C) will tell them apart.
 */
export const TEMPLATES: Record<"staff" | "warehouse", Record<Grantable, boolean>> = {
  staff: template(),
  warehouse: template(),
};

function template(): Record<Grantable, boolean> {
  return {
    inventory: true,
    overview: false,
    products: false,
    suppliers: false,
    purchasing: false,
    item_edits: false,
    tags: false,
    approve_counts: false,
    approve_moves: false,
  };
}

/**
 * The ticks as the Users page shows them, served by the API so the browser
 * and the server share one list. The two approver ticks are stored and
 * editable now and gate nothing until counts and moves are released.
 */
export const GRANT_INFO: { key: Grantable; label: string; group: "tab" | "action" | "approver"; hint?: string }[] = [
  { key: "inventory", label: "Inventory", group: "tab" },
  { key: "overview", label: "Overview", group: "tab" },
  { key: "products", label: "Products & BOM", group: "tab" },
  { key: "suppliers", label: "Suppliers", group: "tab" },
  { key: "purchasing", label: "Purchasing", group: "tab" },
  { key: "item_edits", label: "Edit suppliers and kit settings on item pages", group: "action" },
  { key: "tags", label: "Add and remove tags", group: "action" },
  { key: "approve_counts", label: "Approves stock counts", group: "approver", hint: "Used once counts and moves are released" },
  { key: "approve_moves", label: "Approves stock moves", group: "approver", hint: "Used once counts and moves are released" },
];

/**
 * A grants object reduced to what may be stored: known keys with a true or
 * false. Whatever else arrives (from a request body, or from the column) is
 * dropped, so a stray key can never become a permission later.
 */
export function cleanGrants(input: unknown): Partial<Record<Grantable, boolean>> {
  const out: Partial<Record<Grantable, boolean>> = {};
  if (input === null || typeof input !== "object" || Array.isArray(input)) return out;
  const given = input as Record<string, unknown>;
  for (const key of GRANTABLE) {
    const value = Object.hasOwn(given, key) ? given[key] : undefined;
    if (typeof value === "boolean") out[key] = value;
  }
  return out;
}

/**
 * What this login can do. An admin: everything, whatever `grants` holds
 * (admin ticks cannot be changed in this release). Staff and warehouse: their
 * own tick where they have one, else the template; never `admin`. A role that
 * is none of the three gets nothing.
 */
export function effectiveCan(role: Role, grants: unknown): Can {
  const can = { admin: role === "admin" } as Can;
  const own = cleanGrants(grants);
  for (const key of GRANTABLE) {
    if (role === "admin") can[key] = true;
    else if (role === "staff" || role === "warehouse") can[key] = own[key] ?? TEMPLATES[role][key];
    else can[key] = false;
  }
  return can;
}

/**
 * Does this login have ANY of the listed permissions? "signed_in" is always
 * yes; an empty list is no, so a route tagged with nothing lets nobody in.
 */
export function allows(can: Can, perms: readonly Permission[]): boolean {
  return perms.some((perm) => perm === "signed_in" || can[perm] === true);
}
