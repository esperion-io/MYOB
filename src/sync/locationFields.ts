/**
 * The location fields MYOB sends, read the one way the sync stores them
 * (1.21, plan A2.9). Pure: no database, no request, so test/locations.test.ts
 * holds them to MYOB's documented shapes.
 *
 *   Lines[].Location           { UID, Name, Identifier, URI } on sale orders,
 *                              invoices, bills, builds and adjustments
 *   Lines[].Account            { UID, Name, DisplayID, URI } on adjustments
 *   Item.DefaultSellLocation   { UID, Name, Identifier, URI } or null
 *   Item.DefaultReceiveLocation  the same
 *   Location.Notes, .CanSell   on Inventory/Location
 *
 * A blank or missing value is null, never "" or false, so "MYOB recorded
 * nothing" stays apart from a real value.
 */

type Raw = Record<string, unknown>;

function text(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v : null;
}

function uidOf(v: unknown): string | null {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return null;
  return text((v as Raw).UID);
}

/** The location a transaction line was recorded against, or null when MYOB sent none. */
export function lineLocationUid(line: Raw): string | null {
  return uidOf(line.Location);
}

/** The account an adjustment line posts to: its UID and its display ID (e.g. "1-1300"). */
export function lineAccount(line: Raw): { uid: string | null; displayId: string | null } {
  const account = line.Account;
  if (account === null || typeof account !== "object" || Array.isArray(account)) {
    return { uid: null, displayId: null };
  }
  return { uid: uidOf(account), displayId: text((account as Raw).DisplayID) };
}

/** An item's default sell (picking) and receive locations. */
export function itemDefaultLocations(item: Raw): { sell: string | null; receive: string | null } {
  return { sell: uidOf(item.DefaultSellLocation), receive: uidOf(item.DefaultReceiveLocation) };
}

/** A location's notes, and whether it can sell (null when MYOB doesn't say). */
export function locationExtras(location: Raw): { notes: string | null; canSell: boolean | null } {
  return {
    notes: text(location.Notes),
    canSell: typeof location.CanSell === "boolean" ? location.CanSell : null,
  };
}
