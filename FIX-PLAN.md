# Allied Priority Fix Plan — v3

**Status:** All seven priorities shipped. P0 18 Aug, P1 and P2 19 Aug, P3 21 Aug, P4 21 Aug, P5+P6 24 Aug, P7 25 Aug (reworked 26 Aug) 2026. Two backlog items raised and parked. Revised after client direction on stocktake-anchored stock maths.

**What changed in v2**

- **P1 is rewritten.** Stock on hand is now derived from a **stocktake-anchored ledger**, not from MYOB's `QuantityOnHand`. This is the client's explicit direction and the data supports it.
- **P3 is clarified** — yes, we start persisting data now, and the plan states exactly which dates will be exact, which reconstructed, and which unreliable.
- **Client answers folded in.** No finish suppression; bin location synced but hidden; suppliers tagged by Allied; the "open POs netted" item dropped.
- **P0 shipped 18 Aug** — the sync no longer serves stale quantities, and MYOB's Bill of Materials was verified as genuinely maintained and promoted to the primary recipe source.
- **P1 shipped 19 Aug** — on hand, committed, free, on order and available are all computed here from Allied's own documents; counts, divergence and the audit trail are on screen.
- **P2 shipped 19 Aug** — stock value is our on hand × average cost, which caught a MYOB valuation error of exactly 100×.
- **P3 shipped 21 Aug** — an as-at date and a rolling window, genuinely independent; a NZ-time correction that was misdating the snapshot trail; and the month-end spreadsheet export.
- **P4 shipped 21 Aug** — product type and finish as independent facets, nothing suppressed, plus Allied's own free-text tags.
- **P5+P6 shipped 24 Aug** — the cart fans an item out across every supplier tagged against it, with all five guard rails, measured lead times and per-supplier order sheets.
- **P7 shipped 25 Aug, reworked 26 Aug** — a kit bought from a supplier is never broken open, so its contents are never counted as component stock. The product answers *total available = kits on the shelf + what the parts allow*, detects the 13 genuinely purchased kits from bills, and prices buying only where a real bill exists. NZ$47,723 of never-bought requirement left the purchase cart.

---

## Part 1 — MYOB API research findings

All findings verified against the live documentation **and** Allied's actual company file (3,100 items, 3,061 inventoried) on 17 Aug 2026. Counts are from the production database.

### 1.1 Item quantity and cost fields

Source: [Inventory/Item](https://developer.myob.com/api/myob-business-api/v2/inventory/item/)

| Field | MYOB's definition | Verified on Allied's file |
|---|---|---|
| `QuantityOnHand` | "Quantity of units held in inventory" | Physical stock. Excludes on-order. **We stop treating this as truth — see P1.** |
| `QuantityCommitted` | "Quantity held in pending sale invoices" | Actually open sale *orders*, despite the wording. |
| `QuantityOnOrder` | "Quantity held in pending purchase orders" | Open POs not yet billed. |
| `QuantityAvailable` | "Calculated quantity available for sale" | `= OnHand − Committed + OnOrder`, **3,061 of 3,061 items.** Never used in analysis. |
| `AverageCost` | "Average cost when quantity on hand is ≥ zero" | Current weighted average. No history exposed. |
| `CurrentValue` | "Dollar value of units held" | `= OnHand × AverageCost`, **3,058 of 3,061** (3 outliers to chase). |
| `BuyingDetails.LastPurchasePrice` | "Price per unit when last purchased" | The figure P2 says to stop using. |

### 1.2 Product type and finish — already in the file

`CustomList1`/`2`/`3` are populated on all 3,100 items and already inside the `raw` JSON we store. No new sync work to obtain them.

- **`CustomList1` "PRODUCT TYPE"** — NUTS AND BOLTS (1,412), SCREWS (369), HYDRO (344), WASHERS (277), THREADED ROD (169), INFRASTRUCTURE PRODUCTS (169), ANCHORS (82), GASKET (76), MISC (60), blank (53), SPIRAFIX (42), MARINA (20), RIVETS (19), NAIL (6), ANTI-TAMPER (2).
- **`CustomList2` "PRODUCT FINISH"** — GALVANIZED (1,251), STAINLESS STEEL (1,063), ZINC PLATED (381), blank (113), OTHER (91), RUBBER/PLASTIC (83), BLACK (57), BRASS (48), CHEMICAL (7), XYLAN1424 (3), ALLUMINUM (3).
- **`CustomList3` "BIN LOCATION"** — blank on 2,534; populated values are customer names (HYNDS 245, NORTHPOWER 214, CSP PACIFIC 54, SYMONITE 16).

### 1.3 Bill of Materials — a real endpoint exists

Source: [Bill of Materials](https://developer.myob.com/api/myob-business-api/v2/inventory/item/bill-materials/)

`GET /Inventory/Item/?$expand=BillOfMaterials` returns each item's real recipe — component `Item.UID`, `Item.Number`, `Quantity` per component — and explicitly covers **auto-build** items. This gives P1 its kit-component and auto-build verification sample, and largely retires the planned Phase 4 CSV bulk-import in `PLAN.md`: we pull the real BOM instead of asking Allied to hand-key ~1,000 relationships. Cost is one extra pass over ~8 pages of items.

### 1.4 Per-location stock is available

`LocationDetails` returns `{ Location: {UID, Identifier, Name}, QuantityOnHand }` per item. `PLAN.md` records per-location split as "not exposed by the item master — remains a documented limitation". That is wrong; it is exposed. Not scheduled here, but the note should be corrected.

### 1.5 Historical data — what the API will and will not give us

**There is no as-at inventory endpoint.** The [Report collection](https://developer.myob.com/api/myob-business-api/v2/report/) contains only Payroll Advice, Payroll Category Summary, Tax Code Summary, Transaction Coding Summary, Profit and Loss Summary, NZ GST and Balance Sheet Summary. No inventory report, no stock-on-hand-as-at, no per-item trial balance.

**The item master is present-tense only.** No history, no as-at parameter on any quantity or cost field.

**Transaction history is fully available by date range.** Every transactional endpoint accepts an OData `$filter` on `Date`. The store currently starts at 2025-08-07 only because `SYNC_WINDOW_DAYS` is 365 — **a self-imposed limit, not an API one.** This is what makes backdating possible.

**`GeneralLedger/JournalTransaction` is not a shortcut.** It covers Inventory journals and has a `UnitCount` field, but posts at account level, not item level. No per-SKU movement.

**Conclusion:** every historical stock figure has to be computed by us from a movement ledger. Part 2's P1 defines that ledger; P3 defines how far back it is trustworthy.

### 1.5b Which endpoint every figure comes from

The plan referred to "adjustments" and "movements" without naming endpoints. For
the avoidance of doubt, this is the complete set we sync and what each one feeds.

| MYOB endpoint | Stored as | What it feeds |
|---|---|---|
| `Inventory/Item` | `myob_items` | On hand, committed, on order, available, average cost, min level, product type/finish, per-location stock. Always fully refreshed. |
| `Inventory/Item?$expand=BillOfMaterials` | `myob_item_bom` | Product recipes, including auto-build/pre-packed kits. |
| **`Inventory/Adjustment`** | `myob_adjustments` | **Stock adjustments — and therefore every stocktake anchor in P1.** |
| `Inventory/Build` | `myob_builds` | Components consumed and finished goods produced. |
| `Purchase/Bill/Item` | `myob_purchase_bills` | Goods received (stock in). Supplier credits appear as negative lines. |
| `Purchase/Order/Item` | `myob_purchase_orders` | Incoming supply not yet received. Does **not** move stock. |
| `Sale/Invoice/Item` | `myob_sale_invoices` | Goods shipped (stock out). Customer credits are negative lines. |
| `Sale/Order/Item` | `myob_sale_orders` | Committed quantity. Does **not** move stock. |
| `Contact/Supplier` | `myob_suppliers` | Supplier names, addresses, region derivation. |
| `Inventory/Location` | `myob_locations` | Location names for the per-location split. |

**Stocktakes come from `Inventory/Adjustment`, not from sales.** A physical count
is entered in MYOB as an inventory adjustment, which is why P1's anchors are
detected by scanning adjustment memos. Sales invoices are one of the four
*movement* sources applied on top of an anchor, never the anchor itself.

The four endpoints that move stock, and so make up the movement ledger, are:
**`Purchase/Bill/Item` (+), `Sale/Invoice/Item` (−), `Inventory/Build` (±) and
`Inventory/Adjustment` (±).** Purchase orders and sale orders are excluded on
purpose — they represent intent, not movement, and counting them would
double-count stock that has not arrived or not shipped.

### 1.5c Correction — Allied DO set a primary supplier (2,008 items)

**Found 19 Aug 2026.** An earlier finding recorded in `PLAN.md` — "the MYOB
primary supplier field is unused on Allied's items (0 of 3,100 set)" — was
**wrong, and the cause was our own bug**. The sync read
`BuyingDetails.RestockingInformation.PrimarySupplier`; MYOB's key is `Supplier`.
Every item therefore stored null.

**2,008 of 3,101 items carry a MYOB-assigned supplier**, across 76 suppliers:
ANZOR FASTENERS (370 items), HANOVA INTERNATIONAL (239), MACSIM FASTENERS (182),
SHANGHAI SCREW-FAST (167), MILSONS (131), BREMICK NZ (68).

Supplier resolution is now **65.3% direct from MYOB** rather than inferred from
purchase-bill history for everything. The inference fallback stays for the
remaining 1,062 items, but it is no longer standing in for data that was there
all along. Fixed in `engine.ts`, backfilled from stored `raw` JSON, deployed.

`RestockingInformation.DefaultOrderQuantity` had the same problem under the name
`DefaultReorderQuantity` (5 items).

**Lesson worth keeping:** a field-name mismatch produces a plausible, uniform
answer — every item null — that reads as a finding about the client's data
rather than a bug in ours. Any "this field is never populated" conclusion should
be checked against the raw payload before it is written down.

### 1.6 Stocktakes in MYOB — how they actually appear

This is new research, driven by the client's direction. Two findings shape the whole design.

**Finding 1 — a MYOB adjustment records a delta, not a counted quantity.** Allied's own memos give it away: *"N8S16 COUNT QTY 66 … QTY 919 ADDED AT STOCK"*. The line quantity is `+919` (the correction), while the counted figure `66` survives only as free text. So a count adjustment never hands us an absolute number — the counted quantity has to be recovered as *the running balance immediately after the adjustment*.

**Finding 2 — stocktakes are rolling and partial, not company-wide, and are identified only by free-text memo.** Across the two-year window there are 1,314 adjustments; **51** have memos matching stocktake wording, covering 1–24 items each. A sample:

| Date | Memo | Lines |
|---|---|---|
| 2026-08-10 | Gasket Stock Count - GOD | 18 |
| 2026-06-24 | Gasket Stock Count with Phil - GOD | 24 |
| 2026-04-30 | Rolling Stocktake - GOD (×3) | 4, 4, 2 |
| 2026-04-30 | Black Gasket Stock Count - GOD | 16 |
| 2026-04-30 | Ridgetyte Stock Count - GOD | 10 |
| 2026-04-20 | Physical Stock Count w/ Paul - GOD | 8 |
| 2025-09-25 | OCT STOCK TAKE DK PC | 3 |

Wording is inconsistent — "Stock Count", "Stocktake", "STOCK TAKE", "COUNT QTY". A regex finds 51 with strict wording but 159 if you match "count" loosely, so **memo matching can propose candidates but must never silently define truth.** Allied confirms each one.

**Finding 3 — the ledger is sound, and it proves why anchoring is right.**

I tested reconstruction by anchoring on the 12 Aug full sync (3,047 items were accurate at that moment) and rolling movements backwards, bounded correctly at the snapshot date:

| As-at date | Items reconstructing negative | Worst |
|---|---|---|
| 2026-07-31 | 2 | −20 |
| 2026-06-30 | 2 | −5,080 |
| 2026-03-31 | 1 | −1 |
| 2025-12-31 | 2 | −27 |
| 2025-08-07 | 1 | −1 |

**Out of 3,047 items, at most 2 fail at any horizon.** Our movement model is essentially complete — bills, invoices, builds and adjustments account for virtually all stock movement across a full year.

And the one real failure is the whole argument for the client's model. **`SPWD20G`** (M20 double coil spring washer) holds 27,880 at the anchor but reconstructs to **−5,080** at 30 June. The intervening window contains a stock-count adjustment. Rolling *backwards through a count* is invalid, because the count absorbed accumulated drift that no document explains. Rolling *forwards from* a count is exactly right.

That is precisely the model Allied asked for, and it becomes a hard rule in the engine.

---

## Part 2 — The work

### P0 — Stock quantities are stale. Fix the sync first. ✅ SHIPPED 18 Aug 2026

**Not in the client's list. It invalidated everything downstream, so it went first.**

#### The defect

MYOB does **not** update `Item.LastModified` when a transaction changes an item's
quantity — it moves only when the item record itself is edited. The sync filtered
`LastModified gt <high-water mark>`, so **items whose stock moved were never
re-fetched.**

- 177 inventoried items had stock movement after 12 Aug. Only **14** had an
  updated item record. **163 carried stale quantities.**
- 2,978 of 3,061 inventoried items shared a `last_modified` of 6–7 May 2026 (a
  bulk edit). Their quantities had only ever been refreshed by a *full* sync.
- Every incremental run since 12 Aug fetched 2–13 items and **reported success**
  while the file drifted.
- `N12S16` (M12 HEX NUT SS 316) read `qty_on_hand = 299`. It actually held
  **18,449** — we were showing 1.6% of real stock on a high-value stainless line.

#### What shipped

1. **The `items` entity is always fully refreshed** (`alwaysFull`), never
   `LastModified`-filtered. ~3,100 rows / 8 pages, a few seconds. Transactional
   entities keep incremental filtering, where MYOB does maintain `LastModified`.
2. **`$expand=BillOfMaterials`** pulled in the same pass into `myob_item_bom`.
   Fail-soft: a 4xx on the expand retries without it and records `expandError`
   in the run stats, because stale quantities are the far worse failure.
3. **`CustomList1/2/3` and `LocationDetails`** promoted to real columns, with a
   one-time backfill from the `raw` JSON already held — so P4's data was usable
   before the next sync ran.
4. **Staleness guard.** `quantities_as_of` per item; Data & Sync shows a green
   line when every stocked item is current and a red banner naming the count when
   any are not, stated as a fault rather than a data condition. The baseline is
   the most recent item read, not the last successful run, so a sync that dies
   mid-flight cannot produce a false clean reading.
5. **History floor** pinned via `SYNC_SINCE` (2024-07-01) instead of a rolling
   window that creeps forward and drops the runway the P1 ledger needs.

#### Verification

| Acceptance criterion | Result |
|---|---|
| `N12S16` matches MYOB | ✅ 299 → **18,449** |
| 31 July reconstruction produces zero negatives | ⚠️ **26 → 2** |
| Data & Sync shows a per-entity freshness figure | ✅ |
| Stocktake anchor candidates available to P1 | ✅ 28 → **51** |
| Two consecutive incremental syncs leave zero stale items | ⏳ pending — needs two scheduled runs to elapse |

Completing the two-year backfill took the 31 July reconstruction from 26
negatives to **2**: `DSSS050NP` (−20, built but never invoiced in the window) and
`DS` "MISC. CODE" (−2, one of the dead codes the brief warns about). Both are left
to P1 — stocktake anchoring is designed to absorb exactly this, and chasing them
in P0 would have meant guessing at movements no document explains.

#### MYOB's Bill of Materials is real, and is now the primary recipe source

The client could not say whether Allied maintained it, so it was verified against
build transactions before being trusted:

- **489 of 496** cross-checkable parent+component pairs match the quantities
  actually consumed by builds **exactly**; 493 within 5%.
- The 3 disagreements favour MYOB. Two rest on a *single* observed build
  (`SBKIT16350G`), and the third is 0.875 = 7/8, consistent with the offcut
  builds visible in adjustment memos.
- It covers **299 extra live parents** — all active, led by `KITST1235S` (925
  sold), `KITST1050S` (750), `SBKIT16600G8` (600), `BP1675S16.3` (387). These are
  pre-packed kits and bolt packs that never produce a build, so build-derived
  BOMs were blind to them.
- Only 7 built parents lack a MYOB recipe.

`effective_bom` now resolves **user → myob → derived**. A hand-entered row is a
deliberate correction and must not be silently overwritten by a sync; MYOB's
stated recipe beats an inference drawn from builds. Coverage went from 558
relationships / 207 parents to **1,392 / 535**.

Per-pair precedence was checked for noise: 25 derived rows survive on 17 parents
that also have a MYOB recipe, and they are legitimate — `BP24100G` + `WR24503G`
at 8 per unit across 10 builds, and fractional cut-to-length rod lines such as
`SBKIT16510G` + `1THR16G` at 0.448. These are real consumption MYOB's nominal
recipe omits, so keeping them makes component demand more complete.

**Open question for Allied:** 250 of the 299 MYOB-only parents have not sold in
12 months. All are flagged active — worth confirming whether some are dormant kit
definitions.

#### Operational note

The local dev server runs under `tsx watch`, which restarts on any source edit
and **kills an in-flight sync** (this interrupted one run at the builds entity,
leaving adjustments a year short). Stop the watcher before running a full sync.

---

### P1 — Stocktake-anchored stock ledger ✅ SHIPPED 19 Aug 2026

**Client direction:** *"whenever there is a stock count and they have this in MYOB, that is the reference point. All future numbers should be sales, stock movements, new stock in, etc. adjusted based on that reference point, until the next time they do a stock take."*

This replaces the previous P1. We no longer read `QuantityOnHand` as truth; we compute it.

#### 2.1 The math

For item *i* and date *D*:

**Anchor.** `A(i,D) = (tₐ, qₐ)` — the most recent trusted physical count at or before *D*, where `tₐ` is the count date and `qₐ` the counted quantity. Anchor precedence:

| # | Source | Trust | How `qₐ` is obtained |
|---|---|---|---|
| 1 | `platform_stock_count` — Allied-entered count (UI or CSV) | Highest | Entered directly as an absolute |
| 2 | MYOB adjustment confirmed by Allied as a stocktake | High | Running balance immediately **after** that adjustment |
| 3 | No count on record | Low — labelled | Epoch baseline back-computed from the earliest reliable snapshot |

**Movement ledger.** `M(i, t₁, t₂]` = sum of stock-moving document lines dated in `(t₁, t₂]`:

```
M = + purchase bill lines        (goods received; supplier credits are negative → net out)
    − sale invoice lines         (goods shipped; customer credits are negative → add back)
    ± build lines                (positive = produced, negative = consumed)
    ± adjustment lines           EXCLUDING the anchor adjustment itself
```

The exclusion matters: the count adjustment is already baked into `qₐ`. Counting it again double-applies the correction.

**On hand.**

```
on_hand(i, D) = qₐ + M(i, tₐ, D]
```

**Committed** — derived independently, never taken from MYOB:

```
committed(i, D) = Σ qty on sale-order lines where
                    order.date ≤ D
                    AND the order was still open at D
                        (not yet invoiced, or its invoice is dated after D)
```

Committed is unaffected by the anchor — it is forward-looking demand, not stock history.

**Free stock and incoming:**

```
free(i, D)     = on_hand(i, D) − committed(i, D)
incoming(i, D) = Σ open PO line qty not yet billed at D
```

MYOB's `QuantityAvailable` stays visible as a labelled MYOB fact and is **never** used in analysis, because it includes on-order (verified 3,061/3,061).

**Divergence — the trust feature:**

```
divergence(i) = on_hand_ledger(i, today) − myob_qty_on_hand(i)
```

Ranked by `|divergence × average_cost|`.

#### 2.2 Hard rules, derived from the data

1. **Never roll the ledger backwards through a count.** For `D < tₐ`, fall back to the previous anchor. Proven by `SPWD20G` (§1.6).
2. **Adjustments are deltas, not counts.** Recovering `qₐ` from a MYOB count requires the running balance at that moment.
3. **Exclude the anchor adjustment** from the movement sum.
4. **Memo matching proposes, Allied confirms.** No regex silently defines an anchor.

#### 2.3 An honest word on "trusting us more than MYOB"

A complete ledger and MYOB compute on-hand the same way — by applying every transaction. So the ledger will usually **agree** with MYOB, and it should. Where it earns more trust than MYOB is in four specific places, and these are the deliverable:

1. **It is anchored to physical reality.** After each count, accumulated drift is wiped. MYOB carries error forward silently until someone notices.
2. **Every number shows its working** — anchor, anchor date, and every document since, as a drillable audit trail. MYOB shows a figure with no derivation.
3. **Divergence is detected and priced.** Where we disagree with MYOB we say so, quantify it in dollars, and show which documents explain the gap. This is what will actually catch the double debit/credit PO-receipt artefact the brief warns about.
4. **Allied's own counts can override MYOB entirely.** If they counted something and never entered it in MYOB, our number reflects reality and MYOB's does not.

We should set this expectation with the client directly: **the goal is not a different number, it is a number they can audit** — plus the ability to override MYOB with their own counts. Promising "different and better" would be dishonest; promising "auditable, anchored, and correctable" is exactly what we can deliver.

#### 2.4 Build

1. **`platform_stock_count`** table — `(item_uid, count_date, counted_qty, source, source_ref, entered_by, note)`. Sources: `myob_adjustment` | `manual` | `csv_import`.
2. **Stocktake detection.** Scan adjustment memos for count wording, present candidates on a **"Confirm stocktakes"** screen showing date, memo, affected items, adjustment delta, and the resulting post-adjustment balance. Allied confirms or rejects each. Surface the free-text counted quantities from the memo as a cross-check hint — displayed, never parsed as authoritative.
3. **Manual + CSV count entry**, so Allied can anchor items MYOB never had a count for. This is the path to genuinely beating MYOB.
4. **Ledger engine** implementing §2.1, materialised per item per day for query speed, rebuildable from scratch.
5. **Divergence panel** — every item where ledger ≠ MYOB, ranked by dollar impact, with the audit trail beside it.
6. **Audit trail UI** — click any on-hand figure to see: anchor (source, date, qty), then every document since with running balance.
7. **Coverage metric** — how many items are anchored to a real count vs a back-computed baseline, and how old each anchor is. This tells Allied where to count next, and is a genuinely useful output in its own right.

#### 2.5 Shipped — what is live

- **The ledger drives the product.** `queries.ts` reads no MYOB quantities;
  everything flows through the `item_position` view. A build-failing guard
  (`scripts/check-ledger-boundary.mjs`) stops anything reaching back to MYOB's
  raw figures — it caught a real leftover on its first run.
- **On hand, committed, free, on order and available are all computed here.**
  Committed already disagrees with MYOB on **27 items, $2,402 at stake**;
  `WR16503G` carries 5,000 units on open orders that MYOB reports as 0.
- **Stock counts page** — confirm detected stocktakes (54 candidates), enter a
  single count, or paste a counting sheet. Verified: confirming one gasket
  stocktake created 18 anchors, each carrying its drift.
- **Audit trail on every item** — the anchor, then every document since with a
  running balance, MYOB's figure beside it.
- **Divergence panel** on Data & Sync, priced by what the gap is worth.
- **Daily position snapshots**, immutable, written at the end of every sync.
- **`docs/myob-field-reference.md`** — the written derivation reference.

**One consequence worth knowing.** The conversion balance is dated at cutover
(18 Aug 2026), so it outranks every stocktake recorded before it. Confirming
historical stocktakes therefore improves *historical* answers and drift
insight, but does not move today's figure. Only counts taken from now on change
the current number — which is the intended behaviour, not a limitation to work
around.

#### Original acceptance criteria

- On hand, committed and free stock are each computed by us, each with a visible derivation.
- Every item shows its anchor, anchor date, anchor source, and days since.
- The divergence panel is empty, or every entry has a documented explanation.
- Reconciles against Allied's manual month-end analysis for a sampled set including: items with open POs (122 available), kit components, auto-built items, items with supplier credits (8 negative bill lines), and **at least one item covered by a recent rolling stocktake**.
- `SPWD20G` produces a correct on-hand figure from its post-count anchor.

---

### P2 — Value stock at average cost ✅ SHIPPED 19 Aug 2026

Depended on P0 and P1.

#### What the brief asked for, and what was actually there

The brief said to "remove the current derivation that infers stock value from
purchase orders and sales data". **No such derivation existed.** Valuation was
already reading MYOB's stored `CurrentValue` field. Worth recording so nobody
goes looking for code that was never written.

The real defect was subtler and only appeared once P1 landed: `CurrentValue` is
MYOB's *own* on hand × average cost. Reading it after P1 would have priced our
quantity at MYOB's — so a count entered by Allied would move the stock figure
but leave the money unchanged.

#### What shipped

- **Stock value = our on hand × `AverageCost`**, computed here, everywhere it
  appears: item view, expanded rows, inventory list, Overview total, region
  breakdown, excess-stock value and the purchasing export.
- MYOB's stored value is kept as a comparison column only and surfaced in the
  divergence panel, never used as an input.
- The purchasing CSV gains **Average cost** and **Stock value** columns.
- Last buy price remains unused, as Allied's policy requires.
- The Overview KPI, previously labelled "Stock value (MYOB)", now says
  "Stock value" because it is ours.

#### The three CurrentValue outliers, resolved

Two are rounding dust on zero-quantity items (`N30S16` at −$0.01, `FGHP` at
+$0.01). The third is a **real MYOB error**: `SW101616G4` holds 180 units at
$1.8667, which is $336.00, and MYOB records **$3.36** — out by exactly 100×.
Computing the value ourselves corrects it.

#### Verified

| Check | Result |
|---|---|
| `SW101616G4` valued correctly | ✅ $336.00 (MYOB stored $3.36) |
| Aggregate stock value | **$872,346.85** vs MYOB's stored $872,106.89 |
| Items whose value differs from MYOB | 4, totalling **$239.96** |
| Divergence panel covers value | ✅ alongside on hand and committed |

The $239.96 gap is the 100× error less accumulated per-item rounding in MYOB's
stored figures, which we avoid by computing at full precision.

**Still to do:** reconcile the aggregate against an average-cost valuation report
run out of MYOB by Allied. That is their check, not ours, and it is the same
month-end run that validates P1.

---

### P3 — Point-in-time date vs rolling window ✅ SHIPPED 21 Aug 2026

Depends on P0 and P1. Hard external deadline: the August inventory run.

**Direct answer to the question asked: yes.** From the moment P3 ships we persist an immutable daily record, so any date from then on is an exact read rather than a reconstruction, and any window can be selected over it. Specifically, three things get stored:

1. **`platform_item_snapshot`** — `(as_at_date, item_uid, on_hand, committed, on_order, average_cost)`, written once per day per item and never mutated.
2. **The full movement ledger** from P1, retained permanently — this is what lets any historical date be recomputed and audited, not just read.
3. **`platform_stock_count`** — every anchor, permanently.

Together these mean the client can select any as-at date and any rolling window, and both stay auditable.

#### Confidence tiers — what is exact and what is not

| Tier | Date range | Basis | Label in UI |
|---|---|---|---|
| **Counted** | Any date after a confirmed stocktake for that item | Anchor + documents since | "Anchored to count of *dd mmm*" |
| **Snapshot** | From P3 go-live onward | Stored daily snapshot | "Snapshot" |
| **Reconstructed** | Before go-live, after the item's last anchor | Ledger rolled from anchor | "Reconstructed from *n* movements" |
| **Unreliable** | Before the item's earliest anchor | Back-computed baseline | "No count on record — indicative only" |

**31 July 2026 will always be reconstructed** — no snapshot existed. That is fine and it is accurate, but it must be labelled honestly for the August run.

#### What shipped

**Two controls that cannot be mistaken for each other.** An as-at date selects a
moment (what was on the shelf that day); a rolling window selects a period (what
sold over it). They are styled differently on purpose — the date carries a solid
rule, the window is a pill — each with a line saying what it governs. Default
window is **6 months**, down from the 12 Allied had been using, which flattens
their spiky demand.

Proven independent, live:

| Setting | Stock value | Weekly demand |
|---|---|---|
| 6-month window | $867,636 | 69,078 |
| 12-month window | **$867,636** unchanged | 60,916 |
| 3-month window | **$867,636** unchanged | 76,323 |
| As-at 31 Jul, 6-month | **$895,040** | 62,479 |

**One definition of position at any date.** `item_position` became
`item_position_at(date)`, serving today and any historical date including the
roll-back through the conversion balance. The view calls it with the business
date, so every existing caller was untouched.

**Demand parameterised.** The fixed 90/365-day columns became window/long,
measured up to the as-at date rather than to now, with the weekly rate dividing
by the real number of weeks in the chosen window. Items with no sales inside the
window still fall back to the wider look-back and are flagged slow movers.
Everything downstream — cover, below-minimum, suggestions, risk, sorting,
filters — follows both controls.

**Month-end export.** Every stocked item as at the chosen date: on hand,
committed, free, on order, average cost, stock value, and the audit trail
alongside — how each figure was reached, the reference point, its date and
quantity, movements since, and MYOB's own figures. CSV with a UTF-8 BOM so Excel
opens it directly. Verified live: 3,064 rows for 31 July.

**A committed caveat that switches itself off.** On hand reconstructs cleanly at
any date; committed cannot, because MYOB records an order's status now and never
when it changed. For a date with no snapshot we can only count orders still open
today, which understates it. The warning shows on exactly those dates and
vanishes once a snapshot covers them — so from 31 Aug onward, the month-ends
Allied actually use will never show it.

#### The timezone correction — found while testing, and it was live

Allied are a New Zealand business; the app and database run in **UTC**, 12–13
hours behind. Every calendar date generated from the server clock was wrong for
roughly half of each NZ day. This was not theoretical: the snapshot written at
18:21 UTC on 19 Aug was stored as `2026-08-19` when Auckland was already 06:21 on
**20 August**. NZ 19 August had no snapshot at all, while two rows were both
captured on NZ 20 August. On a month-end valuation that off-by-one is exactly
the error that costs trust.

Fixed with a configurable `BUSINESS_TIMEZONE` (default `Pacific/Auckland`)
covering snapshot dates, opening-balance dates, as-at defaults, ledger end dates,
export filenames and the `item_position` view. The browser had the same fault —
`toISOString()` made "last month end" return 30 July instead of 31.

**Storage was not changed and did not need to be.** Timestamps stay `timestamptz`
in UTC, which is correct: an instant is the same moment everywhere. Only
*calendar dates* — `as_at_date`, `count_date`, `moved_on`, `anchor_date` — carry
no timezone, and those are now decided by Allied's calendar. The controls say
"All dates are New Zealand time" and the glossary explains why.

#### Data reset, 21 Aug 2026

Because Allied had not yet seen this version, the mirrored data was cleared and
rebuilt so no misdated rows survived. Deleted and re-fetched: all 16 `myob_*`
mirror tables, `platform_bom` (derived rows), `platform_stock_count` (opening
balances), `platform_daily_position` (12,248 rows), `sync_state`, `sync_runs`.
Preserved untouched: `connections` (the MYOB OAuth link), `platform_item_suppliers`,
`platform_supplier_meta`. Full resync took 4m05s. Snapshot and opening balance
now both date correctly to NZ 21 Aug.

#### Original build list

1. **Two visually and functionally distinct controls:** an **as-at date** (default: most recent month end) governing stock position, and a **rolling window** (default: **6 months**, down from 12) governing sales, consumption and demand.
2. All derived metrics — weekly demand, weeks of cover, below-minimum flags, purchasing suggestions — respect the selected window. Today it is hard-coded at 90/365 days throughout `queries.ts`; it becomes a parameter.
3. **Committed as-at.** Spike first: check whether `Sale/Invoice/Item` references the originating `Sale/Order`. If it does, an order was open on *D* when `order.date ≤ D < invoice.date` and committed reconstructs properly. If it does not, show as-at *on hand* only, state plainly that committed cannot be reconstructed before snapshots began, and **do not fabricate it**.
4. **Average cost as-at** uses today's average cost against historical quantity, explicitly labelled as an approximation. MYOB exposes no cost history.
5. **Validation control — spike done 21 Aug 2026. Result: blocked on a scope.**
   `Report/BalanceSheetSummary` and every `GeneralLedger/*` endpoint return
   **401** on the token we hold, while `Inventory/Item` returns 3,103 rows on
   that same token. It is a permission problem, not a parameter one: reports and
   the general ledger sit behind the **`sme-general-ledger`** scope, which this
   connection was never granted.

   Obtaining it needs `sme-general-ledger` added to `MYOB_SCOPES` **and Allied
   re-authorising**, since an existing token cannot gain scope. That is a client
   decision rather than a code change: it widens our access from inventory to
   their general ledger — a broader permission over their financial accounts
   than anything the platform holds today.

   Whether the report even accepts an as-at date remains unknown; the docs do
   not say and it cannot be tested until the scope exists.

   **Recommendation:** raise it with Allied only if they want an *automated*
   second opinion on historical valuations. Their own MYOB valuation report
   already provides the manual check, so this is a convenience, not a
   dependency.

#### Backdating — how far, and how

**Recommendation: pull transaction history back to 1 July 2024 (two years).**

Reasoning: it spans at least two of Allied's rolling stocktake cycles, so most items get a real anchor rather than a back-computed baseline; it comfortably covers the 6- and 12-month rolling windows; and it is bounded enough to backfill in one run. Going further adds little — anchors older than a cycle are superseded anyway.

Mechanically:

1. Raise `SYNC_WINDOW_DAYS` and run a **one-off deep sync** with `$filter Date ge datetime'2024-07-01'` across bills, invoices, sale orders, purchase orders, builds and adjustments. This is ordinary paging, just more pages — no special API access needed.
2. **Back-compute the epoch baseline** for each item: `epoch_qty = on_hand(12 Aug 2026 snapshot) − M(i, epoch, 12 Aug 2026]`. The 12 Aug full sync is the only point where MYOB quantities are known-good for all 3,047 items, so it is the pivot. Label the result "no count on record — indicative only".
3. **Run the ledger forward** from the epoch. Every confirmed stocktake re-anchors and wipes accumulated error, so early-period uncertainty does not propagate past the first count.
4. **Re-run the completeness check** (§1.6) over the deeper history. Any item reconstructing negative between two anchors indicates either a missing document type or an unconfirmed stocktake — both are findings worth chasing.

#### Not building

No prior-year or two-year comparison view. Declined by the client.

#### Done when

The client can pull the 31 July stock position beside a 6-month rolling consumption view, each figure labelled with its confidence tier, and it reconciles against their manual August month-end run.

---

### P4 — Independent facets plus free-text tags ✅ SHIPPED 21 Aug 2026

Depends on P0, which persists the custom lists. **Simplified by client direction — no suppression work.**

1. `product_type` and `product_finish` as **independent** filterable, sortable columns from `CustomList1` and `CustomList2`. Never concatenated. No compound categories anywhere.
2. **Show every value that exists**, including ZINC PLATED, OTHER, BRASS and blank. Allied filters for themselves. No hardcoded allow-list, no hidden values — this also removes a standing maintenance burden.
3. Blank finish or type renders as an explicit "(not set)" facet so those 113 and 53 items stay reachable rather than vanishing from filters.
4. **Free-text tags** — new `platform_item_tags (item_uid, tag)`, many per item, user-created, filterable. This is also how "never require new item codes" is honoured: classification problems get solved with tags on the existing SKU.
5. **Bin location** (`CustomList3`) is synced and stored but **not surfaced anywhere yet**, per client direction. Available the moment they want it.
6. Filter state lives in the URL so a view like "stainless washers" is shareable.

**Done when** the client can reach "stainless washers" through two independent facets plus arbitrary tags, with every real value selectable.

---

### P5 + P6 — The purchasing cart ✅ SHIPPED 24 Aug 2026

The brief separates these, but they are the same rebuild: P5's editable quantities need the same persistence P6's split-orders need. Doing them separately means building the cart twice.

#### What shipped

**The P6 defect is fixed.** An item below its minimum now appears under every
supplier tagged against it: **1,346 items become 1,681 lines across 69
suppliers**. `BN16425G` sits under Hanova, Shanghai Screw-Fast, Bremick and
TANDL — the sourcing choice Allied previously could not see.

**All five guard rails, verified end to end.** Every multi-supplier line is
badged in every bucket without hovering; the comparison drawer shows all
suppliers side by side with lead time, cost, on-hand and incoming; choosing one
supplier clears the item from the others in a single action; a split is recorded
explicitly with its total and per-supplier breakdown; and the export opens with
a warning and marks unresolved rows `CHECK`.

**Lead time is measured, not promised.** Only 30 orders carry a promised date,
but 1,153 of 1,265 converted orders match their bill by number and supplier.
Same-day pairs are excluded — 31% of the population, and paperwork rather than a
wait. Every figure shows its own provenance: *"24 days from 6 orders, 7 same-day
ignored."* TANDL 117 days and Hanova 83 against Skellerup 5 and Bringans 2 is
the brief's factory-versus-local trade-off in Allied's own numbers.

**Multi-supplier tagging seeded from purchase history** — 242 items, 641 links,
because every one of those sourcing decisions was already recorded in their
bills. A supplier must account for at least 5% of an item's spend and have been
bought within two years, so one-off top-ups of 34 units are not offered as
options.

**Decisions are reversible and unmissable.** A "Decided" panel lists every
choice with Undo. The undecided list is a modal, paginated 25 at a time, ranked
by what is at stake — NZ$352,436 across 212 items.

**Exports on every view this work touched**: inventory (filters applied),
supplier list (with measured lead times), the cart, and the as-at position.

#### What using it caught

Seven faults found by working the screens rather than reading them:

1. **A split left the item in its other buckets.** 2,000 units across two
   suppliers came to 2,874 across four — the exact duplicate order the split
   exists to prevent. A split now decides which suppliers are in play.
2. **A zero-day lead time for an Australian supplier**, which was the symptom of
   the median being computed over same-day pairs.
3. **The inventory export was silently truncated to 200 rows** — a spreadsheet
   holding 200 of 3,103 items looks complete and is not.
4. **The superseded purchasing view was still routed**, so the P6 defect could
   still be exported from `/purchasing.csv`. Removed.
5. **Unit costs rendered as NZ$0** — the whole-dollar formatter applied to
   fastener prices, in the one view built for comparing them.
6. **The undecided list showed 40 of 212** with no way to reach the rest.
7. **CSS variables that do not exist in this stylesheet** (`--surface`, `--bg`
   against a file defining `--panel`, `--paper`), which had been silently
   falling back to transparent since P3.

#### Client decision

Export is **CSV with a UTF-8 BOM**, which Excel opens directly and pastes
cleanly into an email. Confirmed with the client as sufficient; a true `.xlsx`
with column widths and formatting was considered and deliberately not built.

#### Why the previous design could not be patched

`purchasing()` in `src/insights/queries.ts:1110` is a **stateless recomputation, not a cart**:

- Line 1121 buckets every item under exactly one key — `item.supplierName`, resolved as *preferred → MYOB primary → inferred from bills*. **One item, one bucket, by construction.** This is the P6 defect.
- The bucket key is the supplier **name**, not UID. Same-named suppliers silently merge; everything unresolved collapses into one "No known supplier" group.
- **There is no cart table anywhere.** Nothing is persisted, so there is nowhere to put an edited quantity, a removal, a supplier choice or a split. Every P5 and P6 requirement needs state that does not exist.
- `platform_item_suppliers` holds **exactly one row across the entire database** — the multi-supplier feature has never run against real data, which is consistent with the client reporting it broken.

#### Build

**Stage 1 — fan-out (fixes the P6 defect).** Group by supplier **UID**, and emit one line per (item × tagged supplier), so an item with three suppliers appears in all three buckets. Effective supplier becomes the *default selection*, not the only option. Adding or removing a supplier reflects immediately — the cart re-derives from `platform_item_suppliers` on read, with no recalculation to re-trigger.

**Stage 2 — a real cart.** New `platform_purchase_cart (item_uid, supplier_uid, qty, state, updated_at)` with `state` ∈ `suggested | edited | removed | selected | split`. Suggested quantities are computed as now but become editable; removals and choices persist across reloads.

**Stage 3 — double-order protection, all five guard rails.**
1. **Badge on every multi-supplier line, in every bucket** — "also under 2 other suppliers", visible without hovering.
2. **Linked view** — from any line, all suppliers for that item side by side with lead time, last/average cost, on-hand and incoming.
3. **Select-one** — pick a supplier, the item drops out of the other buckets in a single action.
4. **Explicit split** — deliberately keep an item across suppliers and split the quantity, shown as total plus per-supplier split so it reads as intentional.
5. **Pre-export check** — flag any item still under multiple suppliers with no explicit split.

**Stage 4 — export.** Real `.xlsx` per supplier, formatted to paste straight into an email. Reasoning columns travel with each line: consumption over the selected window, weeks of cover, supplier lead time, incoming PO quantity.

#### Not building

**No automatic sending of purchase order emails.** Rejected by the client as too risky. The endpoint is export and copy-paste.

#### Prerequisite — Allied tags their own items

Per client direction, Allied will tag multi-supplier items themselves rather than us seeding from purchase history. Two consequences to manage:

- **Stages 1–3 cannot be demonstrated until some items are tagged.** We should ask for a **small starter set — around 20 items with 2+ suppliers each, ideally including some stainless lines** — before the demo, so the guard rails can be shown working on real data.
- We will build a **throwaway seeded fixture** for our own testing so development is not blocked waiting on them. It never ships to production.

---

### P7 — Kits and components ✅ SHIPPED 25 Aug, REWORKED 26 Aug 2026

**Built, cut back once for over-featuring, then corrected again when the client explained how they actually operate. The third pass is what shipped.**

#### The rule that governs everything

> **A kit bought from a supplier is never broken open.** It sells as the kit it arrived as.

So its contents are **not** component stock. They are never added into a component's on-hand figure, and a component's order is never reduced because parts are "inside" a pack — those parts are not available. A kit is counted as a kit, a component as a component, and nothing is counted across the two.

This corrected two things the earlier build got wrong. It exploded 8,123 packs into 32,492 bolts and displayed them as though available, and a rule then reduced component orders by that figure. Both contradicted how Allied sell. The view and the rule are gone.

#### What the product now answers

> **total available = complete kits on the shelf + how many more the parts allow**

Kits on the shelf are consumed first — whether the kit is sold on its own or goes into something bigger — so only the shortfall pulls on components. That falls out of the arithmetic rather than needing a rule.

**The total is never summed across products**, and this is the discipline the brief demands. Four of Allied's M12×40 kits are made from the same `ST1240S16` and `N12S16` pool and each reports 15,492 buildable; the parts stretch to 15,492 in total, not 61,968. Only "complete kits on the shelf" (16,005) is additive, because each is a distinct physical unit.

#### Prebuilt kits are detected from purchase history

Never from a flag. **13 items** have genuinely been bought complete, found by reading purchase bills:

| Kit | Supplier | Paid each | Parts cost | On shelf | Buildable | Total |
|---|---|---:|---:|---:|---:|---:|
| BP1675G | Hanova International | $2.04 | $1.86 | 8,123 | 825 | **8,948** |
| BP2090G | Hanova International | $3.72 | $3.39 | 1,287 | 1,240 | **2,527** |
| BP16110G | Hanova International | $2.58 | $2.35 | 1,848 | 792 | **2,640** |

MYOB's "I buy this item" checkbox sits on 51 recipe parents with no purchase behind it and is **ignored outright**.

#### The buy price has to be a real price

The earlier build priced the buy side from MYOB's `average_cost`. For an item that is built rather than bought, that figure is **the cost of having built it** — so `BP1675S16` displayed "Buy it complete NZ$12.86" against an item never purchased in its life, and a NZ$34,692 order was priced off it.

Buy price now comes from purchase bills, weighted across every bill, and is **null on the 500 items never bought complete**. Where there is no buy price there is no comparison drawn — the screen shows what it costs to make and says plainly why there is nothing to compare it to.

#### One rule left

**An item never bought complete is not put on a purchase order.** The requirement is real and survives as a quantity to build. 247 products, 30,325 units, NZ$47,723 out of the cart.

Plus a **kit + parts double-order flag** where both forms are on order at once, and a **two-way override** on the item page — the conversion mechanism the brief asks for.

#### Removed on client review

| Removed | Why |
|---|---|
| The standalone **Kits & parts** page | Listed the same 513 items as Products & BOM, using the same buildable formula |
| The **confirmation queue** and graded evidence | Served one rule worth a single item and NZ$455 |
| **Embedded stock** — pack contents shown as component units | Contradicts how Allied sell; invited the double-count it was meant to prevent |
| The **"Build, don't buy"** tag and the pack-stock offset rule | Confusing label, and a rule resting on the same wrong premise |
| The four-way form enum, eight filters, a KPI row, a second CSV | Surface without a question behind it |

#### Where it lives

| Screen | What it gained |
|---|---|
| **Products & BOM** | Sourced, buildable, **total available**, buy each (real bills only), build each — plus the availability panel and the list of kits bought complete |
| **Item page** | On shelf + buildable = total, the cost comparison where a real buy price exists, what it is made of with shortfalls, and the override |
| **Purchasing** | What is not in the cart and why, badges on clashing lines |
| **Inventory** | One filter: kit + parts both ordered |

Changing how an item is sourced now **updates that panel alone** — the earlier build reloaded the whole item page for a two-state toggle, which threw the reader back to the top of a long screen.

---

### Cross-cutting

- **Excel export** on every view touched: inventory, purchasing cart, supplier list. Move off hand-rolled CSV to a real `.xlsx` writer.
- **Show the working** everywhere a number is derived. P1's audit trail is the template.
- **Never require new item codes.** Tags and flags on existing SKUs only; P4 delivers the mechanism.
- **Validate against real MYOB data.** Force through every code path: double debit/credit on PO receipt, non-supplier contacts in the card file, open POs with no identifiable supplier, the 8 negative (credit) bill lines, and the `SPWD20G` count case.

---

## Part 2b — Backlog (raised, not scheduled)

### B1 — Let Allied choose what the average cost is based on

**Raised 19 Aug 2026 while researching P2. Deliberately not built — Allied's
direction was to leave average cost as it is for now.**

Today stock value is *our* on hand × **MYOB's** `AverageCost`. That field is a
moving weighted average with **no time window**: it spans the entire life of the
item's stock, re-weighted by quantity on every receipt. Allied cannot configure
how MYOB calculates it, and the API exposes no setting to change it — verified
against the v2 documentation.

The open question is whether Allied would rather value stock on a *recent* cost
— the last 6 or 12 months of buying — instead of a lifetime average that still
carries prices from years ago.

#### What the API makes possible

| Field | Writable? | Set on Allied's file |
|---|---|---|
| `AverageCost` | Read-only, MYOB-calculated | 1,000 of 1,006 stocked items |
| `BuyingDetails.StandardCost` | **Writable** — the one native lever | 163 items |
| `BuyingDetails.LastPurchasePrice` | Read-only | 2,125 items |
| Purchase bill `UnitPrice` | Already mirrored here, every line | 389 items bought in last 12m |

#### What each basis would value the stock at

Measured across the same items at the same moment:

| Basis | Total stock value |
|---|---|
| Our latest buy price | $861,063 |
| **MYOB average cost (current)** | **$861,742** |
| Our 6-month weighted average | $868,907 |
| Our 12-month weighted average | $876,174 |
| StandardCost where set, else average | $888,540 |
| MYOB last purchase price | $892,739 |

A spread of about **$31,700 (3.6%)** — material at month end, not enormous.

#### The constraint that shapes the design

**Coverage, not accuracy.** A rolling window can only price the items actually
bought inside it:

| Basis | Stocked items it can price |
|---|---|
| MYOB average cost | **1,000 of 1,006** |
| Our 12-month weighted average | 389 |
| Our 6-month weighted average | 276 |

So a rolling average can never *replace* MYOB's — 60–70% of stocked items would
fall back to it anyway. It can only sit on top as a preference.

#### Proposed shape, if it is ever picked up

A configurable cost basis with an explicit fallback chain, defaulting to today's
behaviour so nothing changes unless Allied ask for it:

1. Allied's own per-item override, if set
2. MYOB `StandardCost`, if set
3. Our rolling weighted average over a configurable window, where enough
   purchases exist
4. MYOB `AverageCost` — the backstop that always works

Each item would show which rule priced it, so a hybrid valuation stays auditable.
The UI would let Allied change the window and see the total move before
committing.

**Two caveats to put to the client first.** Any basis other than MYOB's average
**will not reconcile to their MYOB valuation report**, which is currently the
acceptance test for both P1 and P2. And a rolling average built from bill lines
cannot see freight or landed costs that MYOB folds into its own average.

---

### B2 — Independent valuation check via MYOB's Balance Sheet

**Raised 21 Aug 2026 from the P3 spike. Parked until it can be arranged with
Allied.**

When the platform reports stock worth $895,040 as at 31 July, nothing
independent confirms it. The only check is Allied running their own month-end —
which is the very work this tool exists to remove.

MYOB's Balance Sheet carries an **Inventory asset account**: a single stock total
produced by MYOB's accounting engine, by a completely different route from the
item-level data we mirror. Comparing the two would be an automated second
opinion on every historical valuation.

#### Why it is parked

Tested 21 Aug 2026. Every relevant endpoint returns **401** on a token that reads
`Inventory/Item` perfectly well:

| Endpoint | Result |
|---|---|
| `Inventory/Item` | 3,103 rows |
| `GeneralLedger/Account` | **401** |
| `Report/BalanceSheetSummary` | **401** |
| `Report/ProfitAndLossSummary` | **401** |

A permission problem, not a parameter one. Reports and the general ledger sit
behind the **`sme-general-ledger`** scope, which this connection was never
granted, and an existing token cannot gain scope.

#### What it would take

1. Add `sme-general-ledger` to `MYOB_SCOPES`.
2. **Allied re-authorise** through the OAuth consent screen.
3. Then test whether the report actually accepts an as-at date — unknown, the
   docs do not say, and untestable until the scope exists.

#### The judgement call

This widens our access from inventory to **Allied's general ledger** — a broader
permission over their financial accounts than anything the platform holds today.
Worth raising only if they want the automated check; their own MYOB valuation
report already provides it manually. A convenience, not a dependency.

---

## Part 3 — Sequencing

```
P0 sync + freshness ──> P1 stocktake-anchored ledger ──┬──> P2 valuation
   (blocker)              (the new core)               │
                                                       ├──> P3 as-at + windows  [Aug deadline]
                                                       │
                          P4 facets + tags ────────────┴──> P5+P6 cart rebuild
```

| # | Item | Size | Notes |
|---|---|---|---|
| P0 | Sync freshness + BOM + custom fields | S–M | ✅ Shipped 18 Aug 2026. |
| P1 | Stocktake-anchored ledger | **L** | ✅ Shipped 19 Aug 2026. Now the core of the product. |
| P2 | Average-cost valuation | S | ✅ Shipped 19 Aug 2026. Caught a 100× MYOB error. |
| P3 | As-at + rolling window + export | L | ✅ Shipped 21 Aug 2026. Also caught a live NZ-time dating fault. |
| P4 | Facets + tags | S–M | ✅ Shipped 21 Aug 2026. |
| P5+P6 | Cart rebuild | XL | ✅ Shipped 24 Aug 2026. Fan-out, guard rails, measured lead times, CSV. |

**All six shipped**, in the order P0 → P1 → P2 → P3 → P4 → P5+P6. The August month-end deadline was cleared by P3. What remains is the two backlog items (B1, B2), both of which need a client decision rather than engineering.

P1 now sits directly behind P0 rather than beside P2, because on-hand is an input to valuation, cover, below-minimum flags and every purchasing suggestion. P2 follows immediately and is nearly free. P3 must not slip — it is the only item with a hard external deadline. The cart rebuild is the largest piece and should not start until the numbers beneath it are trusted, or it will be built twice.

**Note on P1's new size.** The rewrite moves roughly a week of work into the critical path. If the August run is at risk, the sequencing that protects it is P0 → P1 (ledger + anchors, no UI polish) → P3 (as-at + 6-month window), deferring P1's divergence panel and audit-trail UI to immediately after. The maths ships; the presentation follows.

---

## Part 4 — Client decisions (resolved)

| # | Question | Decision |
|---|---|---|
| 1 | Product finish suppression | **No suppression.** Show every value; Allied filters. Removes hardcoding and ongoing maintenance. |
| 2 | `CustomList3` bin location | **Sync and store, surface nowhere yet.** Ready when they want it. |
| 3 | How far to backdate | **1 July 2024 (two years)**, back-computed from the 12 Aug 2026 pivot, re-anchored at each confirmed stocktake. Detail in P3. |
| 4 | Multi-supplier tagging | **Allied tags their own.** We need ~20 tagged items before the P5/P6 demo; a throwaway fixture unblocks development meanwhile. |
| 5 | "Open POs sometimes netted" | **Dropped.** `QuantityAvailable = OnHand − Committed + OnOrder` for 3,061 of 3,061 items, no exceptions. No evidence of the reported inconsistency; it was P0 staleness. |

### Still open

1. **Confirming historical stocktakes.** Detection proposes candidates, but someone at Allied has to confirm which of the 28 memo matches were genuine counts — and whether any counts happened that never reached MYOB. This is the one input only they can supply, and P1's accuracy depends on it.
2. **`SPWD20G` and the second anomaly.** Two items fail the ledger completeness check. We will diagnose both during P1; if they turn out to be a document type we do not sync, that is a P0 addition.

---

## Part 5 — Rollout

From 1.0 every release is one stage of `FEEDBACK-PLAN-2026-10-12.md` (or a follow-up to one), with one version, one `v<version>` tag, one `RELEASES` entry in `public/dashboard.js` and one row here. `RELEASING.md` is the runbook. The version shown never goes backwards: a rollback is itself a new version that withdraws the old one (status `withdrawn in 1.N`), and an Allied answer applied as data rather than code gets a **data change** row with no version.

The first three rows are backfilled from `git log`. They shipped before versioning, so they all report `0.1.0`, and their deploy times were not recorded: Render auto-deploys `main` on push, so the commit time is the earliest they can have gone live.

| Version | Stage | Commit | Deploy time (UTC) | Snapshot | Status |
|---|---|---|---|---|---|
| 0.1.0 (unversioned) | Minimum stock review: Allied's own minimums, item lead times, cover in weeks or months (15–16 Sep 2026) | `82d8a72`…`3cd8163` (6 commits) | Not recorded. Commits 2026-09-15 08:24 to 2026-09-16 00:37 | None | Live; superseded in place by the rows below |
| 0.1.0 (unversioned) | Suppliers: rule that an item has no supplier (19 Sep 2026) | `c90da6e` | Not recorded. Commit 2026-09-18 17:22 | None | Live |
| 0.1.0 (unversioned) | Purchasing: the Order list follows the preferred supplier (12 Oct 2026 NZ) | `f2148b2` | 2026-10-11 18:38 | `pre_preferred_fix` (taken by its first boot). Not yet confirmed with `supplier-rollback.mjs status`: RELEASING.md, before the first deploy, step 1 | Live |
| 1.0.0 | Stage 0: Release plumbing | `cd9c7b4` | 2026-10-13 12:47 | None needed (Stage 0 changes no decision data) | **Live** (verified on prod with `stage-check`). |
| 1.1.0 | Stage 1: Safety checks (and the rollback drill, `RELEASING.md` "Stage 1 deploy") | `4d31672` | 2026-10-13 15:22 | None needed (Stage 1 changes no decision data; lead-time and minimum edits gain log rows) | **Live** (verified on prod with `stage-check`).  Drill: pending (banners, 409, auto-deploy finding). First 1.1 sync stat: pending |
| 1.2.0 | Stage 2: On order matches MYOB (six items' On order and Available; SPW12G and BN16110G suggestions; Suppliers and Overview open-PO counts) | `f53eb1d` | 2026-10-13 15:26 | None needed (Stage 2 changes no decision data; days closed while 1.2 is live keep the corrected On order) | **Live** (verified on prod with `stage-check`). Prod On order 1,080,465 → 886,318 (−194,147, exactly the reversal-document phantom); suggestions SPW12G 4,311 → 4,871, BN16110G none → 1,305; position parity 0.  Allow-list `scripts/expected/1.2.0.json` generated from the 26 Aug copy; regenerate on a refreshed copy before deploy. Allied confirm in MYOB: WSBT450G = 0, BP1675G = 11,000: pending |
| 1.3.0 | Stage 3: Cover excl. / incl. on order (new figure and relabels; no existing figure moves) | `53be8f8` | 2026-10-13 15:31 | None needed (Stage 3 writes nothing) | **Live** (verified on prod with `stage-check`).  Allow-list `scripts/expected/1.3.0.json` (added field and CSV column only; 6,236 additions on the 26 Aug copy). `stage-check cover` on the prod capture: pending |
| 1.4.0 | Stage 4: Order list total for split items (header total and kit count, only where splits or kit double orders exist) | `0fcfbdb` | 2026-10-13 15:34 | None needed (Stage 4 writes nothing) | **Live** (verified on prod with `stage-check`).  Allow-list `scripts/expected/1.4.0.json` (requirementLow, requirementHigh, kit.doubleOrders only; the 26 Aug copy has no splits, so 0 moved there). Split items and kit double orders counted on the prod capture (`stage-check splits`): 1 split (FG250P), 2 kit items; header low +2,503.46, high +2,073.20, exactly as predicted |
| 1.5.0 | Stage 5: Purchasing groundwork (no visible change apart from Purchasing's past-date note; additive `/cart` fields; Order list reload and Inventory expand panel refactored) | `d9f4bb1` | 2026-10-13 15:39 | **`pre_s5_20261014` required before deploy** (`supplier-rollback.mjs snapshot`, then `status`; RELEASING.md "Stage 5 deploy"): taken 14 Oct 2026 NZ before the deploy, confirmed with `status` | **Live** (verified on prod with `stage-check`).  Allow-list `scripts/expected/1.5.0.json` (seven added fields only; 536 additions on the 26 Aug copy, 540 with test decisions, cart.csv byte-identical). By supplier write round-trip on the refreshed copy: pending |
| 1.6.0 | Stage 6: Purchasing by item (By item becomes the default Order list view; By supplier unchanged under its own tab; no figure moves, no server change) | `30aabb0` | 2026-10-13 15:42 | **`pre_s6_20261014` required before deploy** (`supplier-rollback.mjs snapshot`, then `status`; RELEASING.md "Stage 6 deploy"): taken 14 Oct 2026 NZ before the deploy, confirmed with `status` | **Live** (verified on prod with `stage-check`).  Allow-list `scripts/expected/1.6.0.json` (release only: no `src/` change). On the 26 Aug copy: 133 rows = 133 distinct items, same (item, supplier, qty) set as By supplier, Σ qty 37,041 and Σ est. 29,814.29 equal to the cent, stock fields equal `/items/:uid` on all 133. A qty typed through By item's path (2THR16G 5 → 105, `edit_line` #1 with release 1.6.0) undone by `supplier-rollback.mjs undo 1 --apply`: back to 5, suggested, no cart row; copy restored to zero rows. Both new URLs on a `v1.5.0` checkout: checked by reading the 1.5 router only (any tab but `minimums` opens the Order list), the checkout itself pending (RELEASING "Stage 6 deploy"). Prod GET check of the BN1665G row, and Allied's edit-check-then-we-undo on one agreed item: pending |
| 1.7.0 | Stage 7: Purchasing sorting (By item headers sort as Inventory's, sort kept in the address; no figure moves; only server change is exporting `SORT_DEFAULT_DIR`) | `352c1b3` | 2026-10-13 15:46 | None needed (Stage 7 writes nothing) | **Live** (verified on prod with `stage-check`).  Allow-list `scripts/expected/1.7.0.json` (release only). On the 26 Aug copy: 14 keys × both directions keep the 133 rows, Σ qty 37,041 and Σ est. 29,814.29, with empty values last; the nine shared keys order the rows exactly as `/items?filter=suggested&sort=<key>&dir=<dir>` apart from ties; `/items` for all 15 Inventory keys × asc/desc/default × filter all/suggested (90 responses) hash-identical to 1.6. Table fits at 1440 px for every sort (headless Chrome). Prod capture diff: release only. Browser check on prod (sort, flip, reload, Back): not done; it was done on the local copy |
| 1.8.0 | Stage 8: Choose the supplier on the row (By item's Supplier cell becomes a dropdown of the suppliers on file, sending the existing select / use-preferred; `/cart/select` and `/cart/split` validated; Undo keeps a typed qty; additive `/cart` rationale fields; no figure moves) | `7efc2ce` | 2026-10-13 15:49 | **`pre_s8_20261014` required before deploy** (`supplier-rollback.mjs snapshot`, then `status`; RELEASING.md "Stage 8 deploy"): taken 14 Oct 2026 NZ before the deploy, confirmed with `status` | **Live** (verified on prod with `stage-check`).  Allow-list `scripts/expected/1.8.0.json` (seven added line fields only; re-captured on the final tree after review: 932 differences on the 26 Aug copy, all allowed: release plus 133 lines × 7; cart.csv, items, item and kit pages identical). On the 26 Aug copy through the real router in process (re-run on the final tree after review, 13 Oct: 44/44 checks, copy restored to zero decision, minimum and log rows, item-supplier rows byte-identical): a dropdown pick of N24S16M to Tong Ming shows under Tong Ming on By supplier and in cart.csv, flagged, one `select_supplier` (release 1.8.0); Keep acknowledges it; a new preferred supplier brings the flag back; preferred again is `use_preferred` with the typed 3,000 kept; Undo of a pick carrying 3,000 leaves 3,000 Edited under Shandong Tengda in one `undo_decision`; 2THR16G with its preferred unset re-chooses MYOB's Hanova as Chosen; a made-up uid, "none", a ruled-none item and five bad splits all 400 with nothing written; Compare → Choose and Split 200; the toast for a window minimum (B16100S16, 3,340 from 131 days over 6 months), a hand-set one (B24150S16, 500) and none (B24160S16), quantity unchanged on all three; a typed 3,000 after preferred again reads "the number you typed" with the suggestion (2,760) explained beside it; a 250-day item lead set on B20140S16 through `setItemLeadTime` (then cleared) is credited to the item, not to Shandong Tengda. Fifteen columns fit at 1366 px and 1440 px with open and kept picks and a split (headless Chrome, no web fonts). Browser check (incl. a Windows keyboard pass), prod capture diff and `log --limit 10` after Allied's first picks: pending. Handbook (`info-pack.html`) refresh for Stage 3 + Stage 8 Purchasing (FEEDBACK-PLAN §6): taken 14 Oct 2026 NZ before the deploy, confirmed with `status` |
| 1.9.0 | Stage 9: Incoming POs with expected dates (item page Incoming purchase orders panel with Expected / Basis / Status; Promised Date in MYOB as the ETA, else a labelled estimate from the PO date + its supplier's lead; next-delivery note on On order; Data & Sync lists POs with no Promised Date; additive `/items/:uid` and `/divergence` fields; no figure moves) | `42f25b2` | 2026-10-13 15:53 | None needed (Stage 9 writes nothing) | **Live** (verified on prod with `stage-check`). Production restarted once on its own at 15:58:59 UTC (a 502 during the schedule check); the same load did not repeat it.  Allow-list `scripts/expected/1.9.0.json` (added fields only: 65 differences on the 26 Aug copy, all allowed: release, 22 `openDocs[].expected`, 3 fields on each of 14 item pages; items, cart, both CSVs, suppliers, kits byte-identical). `stage-check schedule` through the real router on the copy (13 Oct): Σ schedule = On order on all 125 items with stock on order (150 lines, Σ 858,796), the 16 counted POs and none of the reversals, one date per PO, 00022886 and 00023063 overdue 28 and 21 days, 00023060 promised 1 Nov, the other 13 estimated from measured medians (the copy has no Allied leads). Expected values table re-derived on ship day (RELEASING.md "Stage 9 deploy"), prod `schedule` check and browser check: pending |
| 1.10.0 | Stage 11: Stock gaps, server only (ships as 1.10: versions follow ship order and Stage 10, the daily PO record, has not shipped). `projection.ts` `projectItem` (pure); `computedItems` attaches `gap`, `gapStatus`, `nextDelivery`, `incomingOverdueQty` from one schedule query per cache build, today only, fail-safe, switch-off `GAP_ENABLED`; server sort `gap`, filters `gap` and `incoming_overdue`, Overview `runsOutBeforeNextDelivery`; nothing on screen, no CSV column, not in flags or risk; no figure moves | `074d392` | 2026-10-13 16:10 | None needed (Stage 11 writes nothing) | **Live** (verified on prod with `stage-check`).  Allow-list `scripts/expected/1.10.0.json` (added fields only: 12,530 differences on the 26 Aug copy, all allowed: release, 4 fields on 3,103 items, 14 item pages and 15 Overview attention rows, one Overview kpi; items.csv, cart.csv, suppliers, divergence, kits byte-identical, cart.json apart from generatedAt). `stage-check gap` through the real router on the copy (13 Oct): 175 item pages (125 with stock on order + 50 others) recomputed field for field, cover identity on 216 items, every gap end an ETA, filters, sort and Overview count agree. Counts: gap 12, gap_open 34, covered 76 (tight 5), nothing_on_order 493, no_demand 1,955, built_here 494, no position 39; 44 of the 46 gap + gap_open items are not flagged below lead time (prototype: 33 of 34). Latency in process, cold cache, 3 calls: /items 137–149 → 147–159 ms, /cart 144–154 → 149–160, /min-stock 136–138 → 141–148 (+5–8%). Forced exception in `projectItem` on a scratch copy: every endpoint 200, all gap fields null, one log line per build. Prod latency (+20% bound), prod `gap` check, expected-values table re-derived on ship day, and the gap / gap_open counts for the commit body: pending |
| 1.11.0 | Stage 12: Stock gaps on screen (ships as 1.11: versions follow ship order and Stage 10 has not shipped). Item page Stock gap tile and Stock outlook (today) panel (weekly strip from the server's new `gap.weeks`, arrivals solid promised / hollow estimate, overdue and late POs listed beside it, the gap sentence); Inventory Gap before delivery column (sort `gap`) and filters Runs out before next delivery / Incoming overdue or late; Overview tile Runs out before next delivery; Purchasing By item Gap before delivery column (`PURCHASING_SORTS.gap`) and the sentence in the drill-down; `CartLine.gap` (optional, without `weeks`); `items.csv` appends Next delivery date, Next delivery qty, ETA basis, Gap start, Gap end, Gap days, Units short, Overdue qty; `public/gaps.js` words it all; no figure moves | `4c30b15` | 2026-10-13 16:25 | None needed (Stage 12 writes nothing) | **Live** (verified on prod with `stage-check`).  Allow-list `scripts/expected/1.11.0.json` (added fields only: 28,051 differences on the 26 Aug copy, all allowed, 0 existing values changed: release, `gap.weeks` on 3,064 items, 14 item pages and 15 Overview attention rows, `gap` on 133 /cart lines, 8 columns × 3,103 rows of items.csv; cart.csv, suppliers, divergence, kits byte-identical). `stage-check screen --before --base` through the real router on the copy (13 Oct): every existing items.csv column byte-identical, cart.csv identical, all 133 cart lines carry their item's gap less `weeks`, By item's gap sort = `/items?filter=suggested&sort=gap` on all 133 items (4 with a gap) apart from ties, Overview tile 46 = filter total 46; `stage-check gap --base`: all 1.10 identities hold (175 item pages, cover identity on 216 items, every gap end an ETA). Past date: every gap field null, items.csv gap cells blank, no Overview tile. Widths (headless Chrome, no web fonts): By item narrowest 1,074 px in the 1,078 px panel at 1366 px and 1,152 = 1,152 at 1440 under the default, gap, supplier and cover sorts (1.10: 1,068 / 1,152); Inventory page 1 1,336 px (1.10: 1,354; it scrolls inside its panel on both). Prod capture diff, prod `screen` and `gap` checks, the expected gap table re-derived on ship day, and the browser check: pending |
| 1.12.0 | Stage 13: Lead time per supplier in Purchasing (ships as 1.12: versions follow ship order and Stage 10 is parked). On Allied's Q5 answer (12–14 Oct; Q2b not answered directly, so a lead set on an item being for its usual supplier is our reading of it): `cart.ts` `leadForSupplier` shows a lead set on the item only under the item's usual (effective) supplier, any other supplier its own (Allied's, else measured, else none); Order list Lead time column (both views), dropdown options, Compare and its fastest badge, drill-down suppliers, Why this quantity; the Stock gap sentence names the usual supplier beside an item lead (`gaps.js`); additive `leadTimeSource` on lines and options; quantities, `rationale.leadTimeDaysUsed`, costs, totals, cards, ETAs and `cart.csv` unchanged; `stage-check leads` | `7181036` | 2026-10-13 17:13 | None needed (Stage 13 writes nothing) | **Live** (verified on prod with `stage-check`). 52 displayed leads moved, exactly as `stage-check leads` predicted.  Allow-list `scripts/expected/1.12.0.json` (the four lead fields and `rationale.leadTimeDays` on lines and options, `leadTimeSource`, release). Through the real router in process on the 26 Aug copy, 1.11 tree (4c30b15) then this tree, 13 Oct: as the copy is (no item leads) 370 differences, all allowed, every one an addition (`leadTimeSource` on 133 lines and 236 options) bar release; with N24S16M 107 d and ST20170G 60 d set locally through `setItemLeadTime` and N24S16M picked to Hobson through `selectCartSupplier`, 401 differences, all allowed, 31 lead values on exactly the 7 rows `stage-check leads` predicts (N24S16M under Hobson 107 -> 24 on its line, option and Why this quantity; Tong Ming 107 -> 42, Anzor -> 1, James Glen -> 1, Wurth -> 4; ST20170G under Hanova 60 -> 83, Screw-Fast 60 -> none), `leads <before> <after>` all ok (quantities, costs, states, totals and cards identical; cart.csv identical); then removed again, every touched table back to 0 rows and `platform_change_log_id_seq` to 1/false, item-supplier and supplier-meta hashes unchanged. `leads` on the 13 Oct prod capture file predicts 52 rows (4 Tong Hwei rows need `--base prod` to name). Prod `leads` list for Allied, prod capture diff and browser check: pending |
| 1.13.0 | Stage 14: Suggested qty follows the chosen supplier (ships as 1.13: versions follow ship order and Stage 10 is parked). On Allied's Q5 answer (13 Oct, "yes it should match with whatever supplier they pick"; no MOQ or pack size): `queries.ts` `suggestOrderQty` (computeItem's suggestion block, pure, with `demandRate` and `suggestionInputs`); `cart.ts` `supplierSuggestion` rebuilds a line under a supplier other than the item's usual one on that supplier's lead (1.12's `leadForSupplier`): window minimum = stored monthly burn × lead ÷ 30.44, hand-set unchanged, no minimum weekly × lead ÷ 7; unknown or same lead keeps the item's own; typed quantities never move; additive `qtyTyped`, `rationale.suggestionFor`, `CartOption.suggestedQty` / `suggestedEstCost` / `suggestionBasis`; By item Suggested, the dropdown message, Why this quantity, By supplier's working and Compare's Est cost follow; `stage-check qty` | `c5ff1d2` | 2026-10-13 17:18 | None needed (Stage 14 writes nothing) | **Live** (verified on prod with `stage-check`). 0 Order list lines moved on prod (none qualified that day), as `stage-check qty` predicted.  Allow-list `scripts/expected/1.13.0.json`. Through the real router in process on the 26 Aug copy, 1.12 tree (7181036) then this tree, 13 Oct: computeItem identical on all 3,103 items (JSON, key order included) both as the copy is and with the test decisions, and `suggestOrderQty(suggestionInputs(item))` exact on every item except the 219 made-here kits withheld into a build plan (none reach the cart): 2,590 non-kit + 294 kits = 2,884; which items are listed is unchanged (an item needs its own suggestion or to be below its minimum, so a saved slower pick of an item whose usual suggestion is 0 stays off the list); as the copy is 974 differences, all additions (`qtyTyped` and `suggestionFor` on 133 lines, three option fields on 236 options), no quantity moved; with test decisions set through the real functions (N24S16M 107 d on the item + 6-month window minimum 1,725, picked to Hobson; B24160S16 to Tong Ming; BN16425G 12-month window minimum 688, to TANDL; ST20170G hand-set 9,000, to Hanova; WQ12503S16 typed 600 then to Hanova; N10S16 split 5,000 / 2,000; NL20G to Shanghai Screw-Fast, no lead; B20140S16 to Hobson) 1,067 differences, all allowed, and `stage-check qty` predicted exactly the 6 lines that moved: N24S16M/Hobson 2,361 -> 1,023, B24160S16/Tong Ming 1,158 -> 503, BN16425G/TANDL 230 -> 512, B20140S16/Hobson 174 -> 0, typed WQ12503S16 (600) and N10S16's Tong Ming part (2,000) suggestions 446 -> 1,872 and 9,472 -> 4,495 with quantities unchanged; hand-set and no-lead lines unchanged; header 32,024.65 -> 25,424.86 = Σ lines; 4 cart.csv rows moved; every line under the usual supplier = its item's suggestion (126 lines); all 239 options' own suggestions = the prediction; then removed, every touched table back to 0 rows and `platform_change_log_id_seq` to 1/false, item-supplier and supplier-meta hashes unchanged. Prod `qty` list for Allied (from a 1.12 capture), Allied's OK, prod capture diff and browser check: pending |
| 1.14.0 | Stage 15: Inventory small fixes (ships as 1.14: versions follow ship order and Stage 10 is parked). `queries.ts`: new filter `cover_lt2` (`coverUnderTwoWeeks`, coverWeeks < 2, the same predicate as the Overview's `coverUnder2w`), the filter switch moved verbatim into the pure, exported `filterItems`; `/items` echoes the filter it applied (additive `filter`, "all" for none or unknown), which a 1.14 tab reads to drop cover_lt2 from the summary on an older server; `public/inventory.js` (new, pure): `overviewTileHash` / `overviewTileState` so every Overview tile opens `#/inventory?filter=<its filter>` with no search, region, facet, tag or sort left over, `inventoryHashFor` (Inventory's address builder, moved), `usedInCount` / `usedInTitle`; Overview Cover < 2 weeks tile opens `cover_lt2` (was `low_cover`, under 4 weeks); Inventory filter Cover under 2 weeks beside Cover under 4 weeks; Used in cell shows max(deep, direct), the figure `SORT_VALUES.used_in` sorts by, tooltip counting sub-assemblies; Inventory subtitle "platform figures built from MYOB transactions"; Export this list verified (1.3 already rebuilds its link on every table load), not changed | `c6ec306` | 2026-10-13 17:21 | None needed (Stage 15 writes nothing) | **Live** (verified on prod with `stage-check`). Every Overview tile equals its list on prod (Cover < 2 weeks 334, Suggested 203, Runs out 30, Below min 121).  Allow-list `scripts/expected/1.14.0.json` (release, items.json `filter`). Through the real router in process on the 26 Aug copy, 1.13 tree (7f5ccc1) then this tree, 13 Oct (as at 14 Oct NZ): 2 differences (release, items.json `filter` absent -> "all"); listItems for 21 filters x 4 sorts x with / without a search and region, 168 responses, hash-identical; overview identical bar generatedAt. Tile = list total with nothing left over, every tile: below_min 0, cover_lt2 303, suggested 133, gap 45, negative 0, parents 513, excess 190 items (with q=bolt, region=China left on, as 1.13 kept them: 0 / 40 / 36 / 18 / 0 / 40 / 99); the Cover < 2 weeks list was 322 (low_cover). Used in moves on the 79 items with parentCountDeep > parentCount (of 445 with a parent), e.g. BN1665G 2 -> 13, N16S16M 18 -> 83; no other cell. Prod before/after list (cover tile list, Used in items) for Allied, prod capture diff and browser check: pending |
| 1.15.0 | Stage 17: Purchasing by item filters, minimum stock quick views (Allied 17 Oct: Paul's "exact replica" of Inventory's filtering on By item; Min stock 0 / Min stock above 0 on both tabs). `queries.ts` `selectItems` (the search, facets, region and filter moved verbatim out of `listItems`, which selects through it), `matchItems` + `GET /items/match` (uids only), filters `min_zero` / `min_set` (`hasMinAboveZero`); By item filter bar with Inventory's quick views, search, filter, region and facets, narrowed only by the server's answer (`rowsInView`), in the address before the sort; no figure moves | `7bf06b1` (tag `v1.15.0`) | 2026-10-17 14:22 push, live 14:23 (18 Oct 03:23 NZDT, outside the 18:00–23:15 window at Anthony's request; between the 23:45 and 05:45 syncs) | None needed (Stage 17 writes nothing) | **Live** (verified on prod with `stage-check`: 2 differences, release.version and commit, 0 not allowed; min_zero 2,807 + min_set 298 = all 3,105, disjoint; `/items/match` = every page of `/items` for attention+China 176, min_set 298, suggested+bolt 53, below_min 121; served UI_VERSION 1.15.0; positionParity 0). Allow-list `scripts/expected/1.15.0.json` (release only). In-process captures on the local copy, 1.14 tree (4c1e764) then this tree, 17 Oct: 1 difference, release. `/items/match` = every page of `/items` for 24 filter keys x 4 regions (96 combinations, 0 mismatches); By item through its own controls lists exactly the cart items in the match every time (61 of 128 for Needs attention from China, 27 with "bolt", 7 with Stainless). Prod counts (GET only, 17 Oct NZ): min_zero 2,807, min_set 298 of 3,105. Pre-deploy review (18 Oct, 3 reviewers + 2 skeptics per finding) found three browser defects, fixed before shipping: the rows' own Use preferred / Keep were unwired (rows now wired by `drawOrderByItemList`; checked on the copy: one confirm per click, row and panel), a write landing while typing in the search box rebuilt the bar (the bar is now moved, not redrawn; checked with a real qty save mid-typing: same box, focus, text and caret kept), and min_zero / min_set had no older-server guard (`MIN_ZERO_FILTERS`). Copy restored to zero cart and log rows. Browser check on prod (GET only, by a person: the key is not typed by Claude): pending |
| 1.16.0 | Stage 18: Records deleted in MYOB leave the dashboard (Allied 17 Oct: PO 00023248 deleted in MYOB still counted as on order; 26 Aug review D11). `src/sync/reconcile.ts` (`completeFetch`, `planRemoval`, `previousAbsent`); `engine.ts` collects every UID sent and, after a complete fetch, removes rows missing from two complete fetches in a row (max(10, 2%) per sync, else nothing), archiving header and lines to `myob_removed_docs` (additive table); POs, bills, builds, adjustments, sale orders (now `alwaysFull`), sale invoices on a full sync; items reported only; Recent sync runs shows it. Numbers move on the second sync after deploy | `0ee61a2` (tag `v1.16.0`) | 2026-10-17 14:38 push, live 14:39 (18 Oct 03:39 NZDT, 16 minutes after 1.15, same night at Anthony's request: the soak rule waived) | None needed (no cart table written; removed rows archived) | **Live** (verified on prod with `stage-check`: 2 differences, release.version and commit, 0 not allowed; positionParity 0; no boot sync, last run still 289). Allied heads-up table (RELEASING "Stage 18 deploy"): to send. Allow-list `scripts/expected/1.16.0.json` (release only at deploy; post-sync numbers diff per RELEASING "Stage 18 deploy"). In-process captures on the local copy, 1.15 tree (dfbac26) then this tree: 1 difference, release. `reconcileAbsent` end to end on a scratch copy: two Open unbilled POs left out of the answer flagged then removed and archived on the second check (a failed run between), On order moved on exactly their 2 items by exactly 650, nothing else; an empty answer skipped (1,295 over a limit of 26). Prod (GET only, 17 Oct NZ): 1,377 POs held vs 1,375 fetched, 2,053 vs 2,052 bills, 3,105 vs 3,101 items; onOrder divergence = 00023248 + 00023268 exactly. Expected: first sync, committed to MYOB's where a sale order MYOB invoiced still read Open (BN12150LTG 800 → 650, FG 2 → 0, DS 3 → 0, BP 8 → 0); second sync, On order BN12150LTG 15,700 → 14,050, N24S16M 450 → 225, WR16301.5S16 190,000 → 170,000. Pre-deploy review (18 Oct): removal sound; added the off-switch `SYNC_REMOVE_DELETED` and announced the first-sync committed correction. First sync, run 290 (18 Oct 05:45 NZ, 4 min 47 s, sale orders read whole: 2,530): listed POs 00023248 and 00023268, bill 00023197, and items 1INVPACKING SLIPnoLH, "NNY1""UNFZP", M12X and 6 ANCHORS (reported only); no sale order, build or adjustment missing; nothing removed; `/divergence` committed 4 → 0 items (BN12150LTG, FG, DS, BP now equal MYOB), on hand still 0 diverging, positionParity 0, no "below MYOB". Bill 00023197: Anthony approved its removal with the two POs (18 Oct, after run 290), so removal stays on. Second sync (11:45 NZ, removes) check: pending |
| 1.17.0 | Stage 19: What's new, easier to read (Anthony, 18 Oct: "improve what's new section to be a bit easier for allied to read and understand"). Every `RELEASES` entry gains a plain `title`, `summary`, `numbersChanged` / `numbersShort` (17 written and fact-checked from each entry's own notes); `public/whats-new.js` groups by ship day and marks New per browser; cards lead with headline, summary and a green/amber figures line, full notes folded; `check-release` requires the new fields; no `src/` change | `4a5553d` (tag `v1.17.0`) | 2026-10-17 15:26 push, live 15:27 (18 Oct 04:27 NZDT, 48 minutes after 1.16, at Anthony's request; 78 minutes before the 05:45 sync) | None needed (writes nothing) | **Live** (verified on prod with `stage-check`: 2 differences, release.version and commit, 0 not allowed; positionParity 0; no boot sync; served dashboard.js and whats-new.js byte-identical to the commit; 18 served releases all carry title, summary and numbersChanged). Allow-list `scripts/expected/1.17.0.json` (release only). In-process captures on the local copy, 8ecf574 then this tree: 1 difference, release. Browser on the copy: 13,909 → 4,005 px, 2 day groups, New on the newest day at first look and cleared after opening. 272 tests. Browser check on prod (by a person: the key is not typed by Claude): pending |
| 1.18.0 | Stage 20: Last cost from one bill line, every time (Anthony, 25 Nov: "Fix a nondeterministic 'last cost' in the Allied dashboard's purchase cart", found by the prod vs local-copy stage-check: PWST15010T under UCC 25.34375 on prod, 25.33 on the copy; then "Fold into 1.18" for the item page). `src/insights/lastCost.ts` (`compareBillLines`, `latestLines`, `pickLastCosts`: latest bill date, then a line with qty > 0, then the higher bill number, then the later line, then the bill uid) feeds the cart's `lastCost` (`LAST_COST_LINES_SQL`, priced lines) and the item page's per-supplier `last_unit_price` (`ITEM_BILL_LINES_SQL`, $0 lines kept); 11 tied item/supplier pairs (10 items) on the 25 Nov copy, listed in `scripts/expected/1.18.0.json` `tiedPairs`. Ships with the 1.17 rollout log (8ed70fc) | `3822f40` (tag `v1.18.0`) | 2026-11-25 11:03 push, live 11:04 (26 Nov 00:04 NZDT, at Anthony's request outside the 18:00–23:15 window: pushed 16 minutes after the 23:45 sync finished with success at 23:48, so the boot found a fresh success and started no sync, and after midnight NZ) | None needed (writes nothing) | **Live** (verified on prod with `stage-check`: 2 differences, release.version and commit, 0 not allowed; the 11 PWST15010T cart entries noted "did not appear", as expected: prod already read 25.34375 before the deploy. `/items/<uid>/suppliers` for the 10 tied items, before and after: all 11 pairs on the 1.18 line; 3 moved, 4 / Anzor 13.56 → 4.50875 and N24G8 / Hanova 0.2525 → 0.2657 (not shown: supplier recorded on the item) and B20140S16 / Bremick 4.137786 → 4.137833 (shown, $4.14 either way); nothing else in those histories moved. positionParity 0; no boot sync; served dashboard.js byte-identical to the commit, with the 1.18 entry). Before the push: local copy (allied_dev, 25 Nov), main → branch 12 differences, 12 allowed; GET sweep of `/items/:uid/suppliers` for all 728 billed items, 4 hidden rows moved; an independent review (3 reviewers, each finding put to a skeptic) found 4 false statements in the release text, fixed in 3822f40. 283 tests. Release note to Allied: pending (Anthony; announced after the deploy, not before). Browser check on prod (by a person: the key is not typed by Claude): pending |
| 1.19.0 | Stage 21: Safeguards on development copies (Anthony, 25 Nov: make the repo refuse production off Render; 26 Nov: "can you deploy 1.19 or whatever our latest is so that production is up to date"). `src/localGuard.ts`: off Render (`RENDER` not exactly `"true"`, read from the real environment before dotenv) `db.ts` `getPool` refuses a `DATABASE_URL` whose host node-postgres reads as anything but localhost, 127.0.0.1 or ::1 (read with pg's own `pg-connection-string`; a bracketed host such as `[::1]` is refused), the sync interval is forced to 0, the MYOB key and secret count as absent, and Sync now and `/auth/login` return 503; `/auth/status` adds `myobOffHere` (additive); `setup-local.sh` is retired (an exit-1 stub); `dev:local` unsets `RENDER`; `stage-check --base local` is port 3112. Four independent review rounds before the deploy (special-scheme parsing, pg's pre-encoding, bracket stripping, wording). On Render nothing changes | `e98b230` (tag `v1.19.0`) | 2026-11-26 11:03 push, live 11:03:44 (27 Nov 00:03 NZDT, at Anthony's request outside the 18:00–23:15 window: "for this time lets deploy now"; pushed 15 min after the 23:45 sync (run 451) finished with success at 23:48, so the boot found a fresh success and started no sync, and after midnight NZ. 1.18's soak was met: business day 26 Nov, then its 23:45 closing sync succeeded. The commit body's "from 18:00" plan was superseded) | None needed (writes nothing) | **Live** (verified on prod with `stage-check`: 2 differences, release.version and commit, 0 not allowed; byte for byte only generatedAt, capturedAt and the release block differ; 116 files each side, 3,106 items, 15 item and 91 kit pages. positionParity 0; no boot sync (recentRuns unchanged, last 451). Served `app.js`, `dashboard.js`, `index.html` (the public files 1.19 changed) byte-identical to `e98b230`; What's new top entry 1.19.0, 27 Nov, quiet (`visible: false`). An independent post-deploy review read every changed code path with `RENDER=true` against 1.18 and found no change on Render. First scheduled sync on 1.19 (05:45 NZDT): pending. Render boot log ("MYOB credentials detected", "Next sync in …", no "Not on Render"): not checked. Live 31 s after the push, about a minute as for 1.15–1.18, against RELEASING's "about 8 minutes": Render's Build Command (Before the first deploy, item 0) is still unconfirmed, so nothing on record shows `npm test` gated this deploy. Before the push: local copy (allied_dev), main → branch 1 difference (release.version), allowed; 295 tests, also with `RENDER=true`. Release note to Allied: none needed (`visible: false`, nothing on screen changes) |
| 1.20.0 | Stage 22: Sign in as yourself (Anthony, 1 Dec: build only Part A1 of the Lot 1 plan v2.2, users, permissions and activity, tested on the local copy; 2 Dec: "Yes, prepare it", then "now" for the deploy). Personal sign-ins replace the shared key: staff and warehouse sign in with a name and a 4-digit code, admins with an email and password; a permission on every route; Users and Activity pages for admins; every save names the person (`changed_by`, `detail.userId`). New tables `platform_users`, `platform_sessions`, `platform_auth_meta` and index `idx_change_log_changed_at` (additive). New Render settings `AUTH_SECRET`, `TOOLING_ACCESS_KEY`, `BOOTSTRAP_ADMIN_EMAIL`, `BOOTSTRAP_ADMIN_PASSWORD`; `DASHBOARD_ACCESS_KEY` kept (now only tells a 1.19 tab to reload; the rollback guard). Two review rounds, a deploy-night pre-mortem and a review of the runbook edits before the deploy | `4348784`, `82a9723` (tag `v1.20.0`) | 2026-12-02 11:03:45 push, live 11:05:04, booted 11:04:50 (3 Dec 00:05 NZDT, at Anthony's request instead of the planned Tue 15 Dec, outside the 18:00–23:15 window and after midnight NZ, as for 1.18 and 1.19). Settings saved 11:02 with Render's "Save only": no restart (`bootedAt` stayed 2026-11-26T11:03:44Z, no deploy listed, no-key GET 401), so the push was the only boot. Pushed 14 min 56 s after the 23:45 sync (run 475) finished with success at 23:48:49; the boot started no sync ("Next sync in 340 min") | **None.** Skipped at Anthony's choice (2 Dec: "Skip it"); RELEASING.md asks for `pre_s22_<date>`. On the copy refreshed 2 Dec 23:01 NZ, the same 11 Order list, item-supplier and minimum saves on 1.19 and on 1.20 wrote identical rows apart from the person, the times and `detail.userId` | **Live.** Render: Build Command confirmed as `npm install; npm run build` (Before the first deploy, item 0: `npm test` gates every deploy; `;` where RELEASING says `&&`), Start Command `npm start`. The four settings made by `allied/.claude/make-1-20-settings.sh` into `production.env` (support login `hello@esperion.io`) and pasted by Anthony; `DASHBOARD_ACCESS_KEY` untouched; `MYOB_REDIRECT_URI` set; `APP_BASE_URL` read from the boot log ("listening on https://esperion-inventory-dashboard.onrender.com"), so its host is right. Boot log: "Support login created from the server settings…", "MYOB credentials detected", "Release tooling key: on", "Next sync in 340 min"; none of "Failed to start server", "DASHBOARD_ACCESS_KEY is not set", "…was not applied", "AUTH_SECRET_REPLACED is still set". The golden diff crossed midnight (before 23:54 on 2 Dec with the old key, after 00:06 on 3 Dec with the tooling key): 20,728 differences, 2 allowed (release.version, release.commit) and 20,726 not, every one a figure counted from today (as-at 2 → 3 Dec on 3,136 rows, the demand window, gap weeks, cover, run-out, suggestions). Shown to be the date: the copy refreshed from production at 00:07 NZ (no sync since 23:48) and captured at 00:11 on 3 Dec under 1.19 (`e98b230`) and 1.20 (`82a9723`): 1 difference (release.version), allowed; production's 1.20 against either: the same 5 last-digit float differences (Postgres 18 against the copy's 14) plus the release block. Two independent skeptics failed to refute it: no item's on hand, committed, on order, average cost, price or supplier changed before → after; every demand-window change is a decrease (3 Jun sales leaving the window); re-projecting the gaps with today = 3 Dec reproduces 3,066 of 3,067 items (the other has no demand and an unchanged gap); no typed Order list line changed; and 1.19 captured on 3 Dec reproduces every before → after difference. `positionParity` 0. Guard: `/api/health` 200; no key 401; `?key=` 401; tooling key reads `/api/insights` 200 and gets 403 on `/api/admin/users`; old key 409 on items and 403 on `/api/admin/users`. Served `dashboard.js`, `session.js`, `users.js`, `activity.js`, `app.js`, `dashboard.css`, `admin.css`, `dashboard.html`, `index.html`, `whats-new.js`, `release-banner.js` byte-identical to `82a9723`. Go/no-go: Anthony signed in as the support login, chose its password, and created the admin logins for Paul Kelly and Janscie (3 Dec, after 00:06 NZ); their temporary passwords are phoned through in the morning. Which `X-Forwarded-For` entry is the caller's: not recorded. First scheduled sync on 1.20 (05:45 NZDT): pending. Allied had no notice before the deploy; told the morning of 3 Dec |
| 1.21.0 | Stage 23: Inventory by location (Anthony, 5 Dec: build only Part A2 of the Lot 1 plan v2.5, tested on the local copy; 6 Dec: "Yes, change it" for location names, then "things look good to me, can you push this live"). Item pages open with on hand · committed (to which order, from which location) · free, then Where it is (MYOB's quantity at each linked location, default first even when empty), Committed to open orders with each line's location, and Latest movements by whole document with a split move shown whole; Inventory gains a Location column, a location menu, search by a location's code or MYOB name and three location checks; a new Locations page lists and prints locations and aisles. `src/insights/locations.ts` is the only reader of `location_details` (boundary check per rule); the ledger owns the comparison with on hand. Additive DDL: `location_uid` on order, invoice, bill, build and adjustment lines; adjustment line account and `raw`; location notes and `can_sell`; item default sell/receive locations. Two independent review rounds before the deploy (22 findings on the feature, 7 on the names change, all fixed) | `76b6ca3` (tag `v1.21.0`) | 2026-12-06 08:44:34 push, live 08:45:58, booted 08:45:36 (6 Dec 21:45 NZDT, inside the 18:00–23:15 window, 4 h after the 17:45 sync (run 490) finished with success; the boot started no sync) | None needed (UI release; nothing writes a platform table) | **Live** (verified on prod with `stage-check`: 3,187 differences, all allowed (the 1.21 additions on /items and the 15 watched item pages, plus release.version and commit), 0 not allowed. positionParity 0. Guard: `/api/health` 200; no key 401 on `/api/insights/items` and `/api/insights/locations`; tooling key 403 on `/api/admin/users`. Prod `/locations`: 540 locations, 13 aisles; checks 55 / 33 / 0; "Primary Location" search → code `location`, 510 linked. Served `dashboard.js`, `locations.js`, `inventory.js`, `session.js`, `dashboard.css`, `dashboard.html` byte-identical to `76b6ca3`. Before the push: the commit built from a clean checkout (`npm ci`, `npm run build`, and `npm test` in the Render settings shape: 631 tests each); local copy captures main → branch, back to back at 21:34 NZ: 3,186 differences, all allowed. First scheduled sync on 1.21: run 491, 23:45:00–23:48:00 NZDT, success, on the same boot (runs 492 and 493 at 05:45 and 11:45 on 7 Dec also succeeded). Step 2, checked on a copy refreshed from production at 12:47 NZ on 7 Dec (after run 493): line locations are filled on every adjustment line (5,641) and build line (45,218), on 9,029 of 9,068 sale-order lines and 4,447 of 4,613 bill lines (every line left is for an item that is not inventoried, which MYOB gives no location, or a bill line with no item), and on 64 of 36,173 sale-invoice lines (new or edited invoices only, as expected until the full sync); 7 locations carry notes. WQ20606G reads “6,400 committed to order 00066317 (from EF1)” and its stock moves read “Moved BJ3 → EF1” and “Moved BF4 → EF1”. Older sale-invoice line locations: a separate, announced Sync now → Full on a later evening (Stage 23 deploy, step 4; 116 invoices waiting for the 1.16 second check on the 5 Dec copy). Release note and staff guide (`Allied-Dashboard-Locations-Guide.pdf`) to Allied: pending (Anthony) |
| 1.22.0 | Stage 24: AutoBuild visibility (Anthony, 6 Dec: build only §6 Part B of the Lot 1 plan v2.7, tested on the local copy; 8 Dec: "double check everything we need for Part B … is done and if so deploy"; 9 Dec: "Yes Push now"). A new AutoBuild page (`#/autobuild`, `GET /autobuild`, `can("inventory")`) lists every item on MYOB's Auto-Build list: what one batch makes, components and sub-assemblies, free stock, buildable now and with sub-assemblies built first, made here or also bought, default location; search by code or name, or by a component's full code to list every AutoBuild that uses it, directly or inside a sub-assembly; two ticks add the kits known only from builds or entered by Allied. Item pages: an AutoBuild (MYOB recipe) badge, MYOB's recipe in MYOB's form (`recipe`), each component's default location and a note where it holds less than one batch, a source on every recipe line ("Seen in N builds" replacing "Derived NN%"), Used in with every level (`usedInAll`), Full structure drawn depth-first (`componentTree[*].path`; on 1.21 a second-level part could sit under the wrong line). Products & BOM: Recipe source column, import preview says what a line replaces (`override_myob`). "From parts on hand" reads "from free stock". Additive API only; no figure moves; nothing writes. Three independent review rounds before the deploy (6 Dec: 11 confirmed findings; 8 Dec: 26 and 19; all fixed) | `c46446f`, `89862f1` (tag `v1.22.0`) | 2026-12-08 21:59:11 push, live 22:00:29, booted 22:00:15 (9 Dec 11:00 NZDT, a Wednesday morning, at Anthony's request outside the 18:00–23:15 window: pushed 5 h 10 min after the 05:45 sync (run 500) finished with success at 05:48:47, inside the 6-hour catch-up interval, so the boot started no sync (`recentRuns` unchanged, last 500), and 45 min before the 11:45 sync. 1.21's soak was met (UI release, 6 Dec)) | None needed (UI release; nothing writes a platform table) | **Live** (verified on prod with `stage-check`: 44 differences, all allowed, 0 not allowed, none listed as missing: `recipe` and `usedInAll` added on the 15 watched item pages, `componentTree[*].path` on 12 component lines (BP1675G 2, BP1690G 2, KITST1230S 4, KITST1240S 4), release.version and commit. positionParity 0 mismatches. Guard: `/api/health` 200; no key 401 on `/api/insights/autobuild`; tooling key 403 on `/api/admin/users`. Prod `/autobuild`: 499 AutoBuilds by default; `q=BN16100G` recognises the component, 1 direct + 5 through, 6 rows, as on the copy. Served `autobuild.js`, `dashboard.js`, `dashboard.css`, `dashboard.html`, `session.js` byte-identical to `89862f1`. The output of these checks is kept in `captures/1.22.0-after/post-deploy-checks.txt`. Before the push: the commit built from a clean checkout (`npm ci`, `npm run build`, and `npm test` in the Render settings shape: 681 tests); `check-release --pre-push` consistent, newer than v1.21.0; local copy (refreshed 8 Dec 00:01 NZ) main → branch 43 differences, all allowed (captures at 00:05 and 01:34 NZ; off Render `release.commit` reads "local" on both sides, so it is no difference; the 1.22 capture predates the last fix, to a note in the AutoBuild search, which stage-check does not capture); 1.22 restarted after 1.23 had booted: 0 differences against the first 1.22 capture (a 1.22 → 1.21 rollback was rehearsed on 6 Dec, on the tree before the review fixes: 0). First scheduled sync on 1.22: run 501, 11:45:00–11:49:49 NZDT, success. Allied had no notice before the deploy; open tabs get the Reload banner. Release note to Allied: pending (Anthony; text in `allied/release-notes-1.22-1.23-DRAFT.md`). Staff guide `Allied-Dashboard-AutoBuild-Guide.pdf` describes 1.23: hand out once 1.23 is live |
| 1.23.0 | Stage 25: AutoBuild counts MYOB's recipe (Anthony, 7 Dec, on the B0 recipe profile: "Some MYOB recipes carry extra lines - go with your recommendation", plan B4; 9 Dec: "Yes ship it now too"). For an item with an MYOB recipe, `effective_bom` leaves out `platform_bom` rows with `source = 'derived'` when the parent has rows in `myob_item_bom` (rows only; columns and precedence unchanged; a 1.22 boot's `CREATE OR REPLACE VIEW` restores them). Those lines show faded, "Not counted · seen in N builds"; additive fields `recipe.seenNotCounted`, `recipe.notCountedLines`, `recipe.lines[*].seenQtyPer`, `seenNotCountedIn`, AutoBuild `seenLines`. A numbers release, figures re-derived on the ship day: buildable now on 10 kits (BP24100G 2 → 131, NWK12G 0 → 285, DSSS100P 28 → 366, SBKIT16450G 0 → 31), with sub-builds on 29, Build each on 21, risk on 15 parts, Demand understated on 6, Relationships 1,400 → 1,366 | `8688c0b`, `5158b96`, `db60f20` (tag `v1.23.0`) | 2026-12-08 23:31:14 push, live by 23:32:30, booted 23:32:18 (9 Dec 12:32 NZDT, at Anthony's request: the same day as 1.22 (live 11:00), without 1.22's soak, outside the 18:00–23:15 window, and before Allied had the before/after table. 1 h 32 min after the 1.22 boot; pushed 41 min after the 11:45 sync (run 501) finished with success at 11:49:49, so the boot started no sync (`recentRuns` unchanged, last 501); 5 h 13 min before the 17:45 sync) | None needed (writes no platform table; only the `effective_bom` view's rows change, and a 1.22 boot restores them) | **Live** (verified on prod with `stage-check`: 360 differences, all allowed, 0 not allowed; the same 6 notes of expected changes that did not appear as on the copy (kit pages whose incoming-inclusive figures did not move that day, and the first 15 kits blocked by a sub-assembly, unchanged though the total moves 87 → 104). Each of the 359 moved records equals the copy's prediction value for value (captures `20261209-1.22` → `20261209-1.23`, 12:15 NZ), plus release.commit. positionParity 0 mismatches. Guard: `/api/health` 200; no key 401; tooling key 403 on `/api/admin/users`. Prod `/autobuild` with both ticks: 513 (499 MYOB, 14 builds); BP24100G lists BN24100G and WR24443G with WR24503G not counted (seen in 12 builds), buildable 131; NWK12G 285, DSSS100P 366 (620 with sub-builds), SBKIT16450G 31, DSG500P 58 with sub-builds; `/data`: Recipes in use 1,366, understated demand 44. Served `autobuild.js`, `dashboard.js`, `dashboard.css`, `dashboard.html`, `session.js` byte-identical to `db60f20` (output in `captures/1.23.0-after/post-deploy-checks.txt`). Before the push: copy refreshed 12:12 NZ (production after the 11:45 sync); 1.22 then 1.23 back to back, 359 differences, all allowed; rollback (1.22 restarted after 1.23) 0 differences; all 513 recipe parents agree across AutoBuild, Products & BOM and the item page; production's 1.22 at 12:30 against the copy's 1.22: only last-digit floats, the commit, and the sibling order of KITST1230S's and KITST1240S's components (same set; the copy's Postgres orders them differently); an independent check (three readers recomputing from the captures) confirmed 82 figures in the release text and found wording faults and omissions (1THR16G's 559.4, the Order list has no risk column, pack pull on 7 parts, Most kits available 392 → 404, Data & Sync's two figures, component counts on 23 kits), all fixed in `db60f20` before the push; the commit built from a clean checkout (688 tests). First scheduled sync on 1.23: run 502, 17:45:00–17:51:37 NZDT, success. Before/after table and release notes to Allied: after the deploy (Anthony). Staff guide `Allied-Dashboard-AutoBuild-Guide.pdf`: example figures refreshed to the 9 Dec copy |
