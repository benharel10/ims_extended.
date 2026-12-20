# KSW Inventory (ims_extended)

Inventory / light-ERP system for KS Waves: items & BOMs, multi-warehouse stock, production runs,
purchasing (with iCount webhook import), sales orders, shipping/transfers, quality inspections,
finance and reports. UI is English, dark theme.

## Stack
- Next.js 16 (App Router) + React 19, TypeScript, Server Actions (no REST API except the iCount webhook)
- Prisma 5 on PostgreSQL (Neon in production), deployed on Vercel
- Auth: custom JWT (`jose`) in an httpOnly `session` cookie, bcrypt passwords, login rate limit via Upstash Redis (in-memory fallback)
- Zod for input validation, `exceljs` / `xlsx` for Excel import/export, `recharts` for charts, `lucide-react` icons

## Commands
- `npm run dev` – dev server on :3000
- `npx tsc --noEmit` – typecheck (currently passes; run after every change)
- `npm run lint` – ESLint (currently ~280 pre-existing issues, mostly `no-explicit-any`; don't add new ones)
- `npm run build` – **WARNING:** runs `prisma db push --accept-data-loss` against whatever `DATABASE_URL` points to. Never run it locally against production.
- There is no automated test suite.

## Environment variables
`DATABASE_URL`, `JWT_SECRET` (required in prod), `ICOUNT_WEBHOOK_SECRET`, optional `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`. `.env*` is gitignored – never commit secrets.

## Layout
- `src/app/<module>/page.tsx` – large client pages (`'use client'`), one per module: inventory, production, purchasing (+ `[id]`, `receive`, `mapper`), sales, shipping, quality, finance, reports, settings/users, login
- `src/app/<module>/actions.ts` – the module's server actions (all business logic lives here)
- `src/app/actions.ts` – dashboard stats / recent activity; `src/app/auth/actions.ts` – login/logout
- `src/app/api/webhooks/icount/route.ts` – iCount webhook: creates POs from iCount `doctype=po` documents, maps SKUs via `ExternalMapping`, unmapped lines land in `/purchasing/mapper`
- `src/lib/` – `auth.ts` (session), `prisma.ts` (singleton client), `schemas.ts` (Zod + `parseSchema`), `errorLogger.ts` (`logError` → `SystemError` table, sanitized), `rateLimiter.ts`, `icount.ts` (**mock** – invoice creation is simulated; not used by the business)
- `src/components/` – `SystemProvider` (user context + `showAlert` / `showConfirm`), `Sidebar`, `BottomNav` (mobile), `AppHeader`
- `src/middleware.ts` – verifies the session JWT and redirects to `/login` when it is missing or invalid; refreshes the cookie
- `prisma/schema.prisma` – source of truth for the data model
- Root-level `*.ts` / `*.mjs` files, `scripts/` and `scratch/` are one-off maintenance/debug scripts the owner doesn't use that connect to whatever DB `DATABASE_URL` points to (often production). Don't run them without explicit permission. Root `*.txt` files are old command output.

## Domain model (key points)
- **Stock is stored twice:** per-warehouse `ItemStock.quantity` and the aggregate `Item.currentStock`. Every stock change must update both in the same `prisma.$transaction`, and `currentStock` should equal the sum of the item's `ItemStock` rows. `reconcile-stock.ts` / `check-stock-sync.ts` exist because they have drifted before.
- `Item.allocatedStock` = quantity reserved by Confirmed sales orders (`SalesOrder.isAllocated`).
- Stock must never go negative – check availability before deducting (pre-flight check, then write).
- Quantities are `Decimal(20,8)` (fractional quantities and UOM supported). Convert with `Number(...)` before arithmetic and before returning to client components (Decimal is not serializable). `cost` / `price` / `unitCost` are `Float`.
- `Item.type`: `Raw`, `Raw Material`, `Assembly`, `Product`. Assemblies/products have a `BOM` (parent → child with quantity); circular BOMs are blocked (`wouldCreateCycle` in inventory actions).
- Production (`runProduction`): consumes BOM components from the selected warehouse and adds the parent to the same warehouse; serialized items require one serial number per unit (`SerializedItem`).
- Soft delete: `Item.deletedAt` and `BOM.deletedAt`. Always filter `deletedAt: null` in queries.
- Optimistic concurrency: `Item.version`. Update items with `updateMany({ where: { id, version }, data: { ..., version: { increment: 1 } } })` and throw on `count === 0`.
- Statuses are plain strings. PO: Draft/Sent/Partial/Completed/Cancelled; SO: Draft/Confirmed/Shipped/Completed/Cancelled (see `schemas.ts`). Shipment `type`: Outbound/Transfer.
- Audit trail: `SystemLog` (via `logAudit` helpers); technical errors: `SystemError` (via `logError`).

## Workflows (how stock moves)
Every flow below writes both `ItemStock` and `Item.currentStock` inside one transaction.

**Purchasing (stock in)**
- POs are created three ways: manually (`createEmptyPO` + `addPOLine` on `/purchasing/[id]`), from the low-stock list (`generatePurchaseOrder`, supplier "General Supplier"), automatically from a sales order (`autoProcureMissingRequirements`, one Draft PO per `Item.brand`, linked via `salesOrderId`), or by the **iCount webhook**.
- iCount webhook (`doctype=po`): PO number = iCount `docnum`. The due date is read from the first non-empty field among `delivery_date`, `delivery_time`, `due_date`, `duedate`, `supply_date`… (or any field whose name contains due/deliver/supply). It accepts ISO, day-first (`25/12/2026`) and `YYYYMMDD` dates. Every webhook writes an `ICountSyncLog` row (action `Webhook`) listing the payload's field names and the due date it found. SKUs are resolved via `ExternalMapping`, then by exact internal SKU; anything else becomes an "ad-hoc" line (`newItemSku` / `newItemName`, `itemId = null`) and the PO gets status `Pending SKU Mapping`, otherwise `Synced`. Re-sending the same document replaces its lines but keeps the received quantities.
- `/purchasing/mapper` (`saveSkuMapping`) links an external SKU to an internal item, fixes the existing ad-hoc lines and moves POs from `Pending SKU Mapping` to `Synced`.
- Receiving (`receivePOItems`, **Admin only**, from `/purchasing/[id]` or `/purchasing/receive`): adds stock to the one chosen warehouse, raises `POLine.received`, sets the PO to `Partial` or `Completed`. An ad-hoc line that is still unmapped at receipt creates a new `Raw` item (matched by name if one exists).
- Lines can't be edited once a PO is `Partial` or `Completed`. Changing a PO's status manually never moves stock.
- Inspections: `generateInspectionReports` fills each item's Excel template (`{{SKU}}`, `{{PO}}`, `{{DATE}}`…) into a zip. The filled files are uploaded back as `InspectionRecord` from the PO page (`createInspectionRecord`), and `/quality` lists them.

**Production (components → finished good)**
- The BOM is edited on `/production` (`saveBOM` soft-deletes the old lines and restores or creates the new ones), or imported from Excel / built from inventory (`importBOM`, `createAssemblyFromItems`).
- `runProduction`: one warehouse is selected. Components are consumed **from that warehouse** and the finished item is added **to the same warehouse**.
- Before a run, the Run Production tab shows each component's required qty vs. stock in the selected warehouse (`getProductionAvailability`, BOM lines for the same component summed) and where else it is in stock, with a one-click **Move** that calls `transferItemStock` for the shortage. **Add** (`addComponentStock`) adds the shortage to the warehouse without a transfer, for assemblies built on the line that aren't really kept as stock (increments both stock fields, audit `ADD_STOCK_FOR_PRODUCTION`). Add is not offered, and is refused server-side, for items that have their own active BOM: those must be produced. The Run button stays disabled while anything is short, and `runProduction` reports every short component in one error.
- Each run stores the recipe it consumed in `ProductionRunComponent` (qty per unit). Editing or deleting a run reverses stock from that snapshot. Runs created before the snapshot existed fall back to the current BOM.
- In practice production and customer shipping both happen from the factory warehouse.

**Sales (stock out, path 1)**
- Draft SO → add lines (Draft only) → **Confirm**. Confirm reserves `allocatedStock` and calls the iCount invoice mock.
- **Cancel** (Admin only, for `Confirmed` / `Shipped` orders, from the sales list). It releases the reservation on the unsupplied quantity and writes a `CANCEL_SO` audit log. Quantities already supplied are **not** returned to stock. Completed orders can't be cancelled, and Draft orders are deleted instead.
- **Supply** (`supplySOItems(soId, items, warehouseId)`) is how goods go to customers. The user picks the source warehouse, like when receiving a PO, and stock is deducted from that warehouse only. It raises `SalesLine.shipped` and sets the SO to `Shipped` (partial) or `Completed`.
- Admin can edit a line's shipped qty (`updateSalesLineShippedQty(lineId, qty, warehouseId?)`). Increasing it requires a source warehouse and deducts from it; decreasing it does **not** return stock (on purpose).
- Setting an SO to `Completed` through `updateSalesOrderStatus` never moves stock. It is refused while quantities are still pending, so use Supply. Never add a stock deduction that picks a warehouse automatically.
- MRP: `explodeOrderBOM`, `previewMissingRequirements` (+10% buffer) and `getCustomerMRPExcel` explode BOMs to raw materials. The MRP Excel shows Rev next to Name on both sheets and has special SHORT/LONG logic for customer DFEND. Its formula columns are looked up by key (`sheet1.getColumn(key).letter`), so columns can be added safely.

**Shipping (mainly warehouse transfers)**
- The business mostly uses Shipping for **transfers** between warehouses; customer deliveries go through Sales › Supply.
- Outbound shipment (rarely used): pick a source warehouse, add packages and items (manually or from Excel). **Confirm Arrival** (`confirmArrival`) deducts the stock from the source warehouse, marks serials `Sold` and sets status `Delivered`. The UI doesn't link outbound shipments to sales orders, so don't also Supply the same goods.
- Transfer: `completeTransfer` moves stock between warehouses. Quick transfer from inventory (`transferItemStock`) also records a `Completed` Transfer shipment.
- `updateShipmentStatus` also deducts stock (Draft/Packed → Shipped/Delivered/Completed). It isn't called from the UI, and calling it before `confirmArrival` would deduct twice.

**Manual stock**
- `updateStock` and `bulkUpdateStock` set an absolute quantity per warehouse (any logged-in user).
- `importItems` (Admin) imports a stock quantity only when the row names an existing warehouse. Otherwise the quantity is skipped with a warning, so `currentStock` stays the sum of the item's `ItemStock` rows.

**Reports / Finance**
- All report logic lives in `src/lib/reporting.ts` (one `loadContext()` loads everything, then pure builder functions); `src/app/reports/actions.ts` and `src/app/finance/actions.ts` are thin Admin-only wrappers. UI: `src/app/reports/page.tsx` (groups/tabs), `src/app/reports/tabs/*.tsx`, shared components in `src/app/reports/ui.tsx` (KPI cards, sortable/searchable `DataTable`, period picker, Excel export). Currency is shown in `$`.
- **Cost** = `buildCostMap` in `src/lib/costing.ts`: items with an active BOM cost the recursive sum of their components (as the Production screen calculates it); items without a BOM use `Item.cost`.
- **Revenue / COGS are recognised at supply.** Supply and shipped-qty edits write a `SalesSupply` row (qty, unit price, unit cost at that moment; negative rows for downward corrections). Quantities shipped before `SalesSupply` existed are "legacy": spread over the order's `SUPPLY_SO_ITEMS` / `UPDATE_LINE_SHIPPED_QTY` log dates (else the order date), costed at today's cost, and flagged as estimated in the UI. Supplied quantities count even if the order is later cancelled; unsupplied quantities of Confirmed/Shipped orders are the open backlog.
- Supplier names are grouped in reports by `canonicalSupplier` (`src/lib/suppliers.ts`: whitespace cleanup + an alias map). Add new spellings there; PO data is not changed.
- Supplier performance: lead time = PO order date (`orderDate` or `createdAt`) → the Confirm Receipt that completed it (`deliveredAt` / `RECEIVE_ITEMS` logs); on-time only for POs with a `dueDate`; QC from `InspectionRecord` Pass/Fail linked to the PO.
- Inventory: ABC by usage value (production consumption, supply, outbound shipments × cost; A ≤ 80% cumulative, B ≤ 95%). Dead stock by days since the item last left stock (no serial numbers needed) plus a "no future demand" flag (not in an active BOM and not on an open order). Stockout runway = available (stock − allocated) ÷ average daily usage, vs. lead time from PO history (default 30 days).
- Days and months are bucketed in Israel time (`Asia/Jerusalem`).

## Roles
Two roles are in use: `Admin` and `Warehouse` (the regular user; there is no `Manager`). `Admin` is required for deletes, receiving POs, importing items/BOMs, user management, reports/finance and changing item cost. Non-admins don't see Finance, Reports and Sales in the nav. `getItems` returns `cost: 0` to non-admins, so their item edits never write `cost`. The session is re-read from the DB on each `getSession()` call, so role changes take effect immediately. Login is restricted to `@ks-waves.com` emails (plus `admin@ksw.com`).

## Server action conventions (follow these in new code)
```ts
export async function doThing(...) {
  try {
    const session = await getSession();
    if (!session?.user) return { success: false, error: 'Unauthorized' };
    // if needed: if (session.user.role !== 'Admin') return { success: false, error: 'Unauthorized — Admin only' };
    const p = parseSchema(SomeSchema, input); if (!p.success) return { success: false, error: p.error };
    await prisma.$transaction(async (tx) => { /* validate, then write */ });
    await logAudit(session.user.id, 'ACTION', 'Entity', id, details);
    revalidatePath('/module');
    return { success: true };
  } catch (error) {
    await logError('module.doThing', error);
    return { success: false, error: error instanceof Error ? error.message : 'Friendly message' };
  }
}
```
- Every exported server action is a public endpoint: **always** check the session server-side. Hiding a button in the UI is not authorization.
- Return `{ success, error?, data?, warning? }`; never throw to the client. Show results with `useSystem().showAlert`.
- Import the shared client from `@/lib/prisma` (don't create a `new PrismaClient()` in app code).

## UI conventions
- Styling: global CSS variables in `src/app/globals.css` (`--bg-card`, `--primary`, `--text-muted`, …) plus utility classes (`badge`, `btn`, …) and a lot of inline `style={{}}`. No Tailwind. Reuse the existing variables.
- Must work on mobile and iPad (`BottomNav`, responsive sidebar).
- Use `showConfirm` before destructive actions.

## Known issues (verified in code, not yet fixed)
- `generateInspectionReports` fetches any URL stored in `inspectionTemplateUrl` from the server.
- Some comments in `purchasing/actions.ts` contain mojibake (garbled text from a wrong encoding). Keep files UTF-8.

## Schema changes
`prisma/migrations/` exists, but production is actually synced with `prisma db push` during the Vercel build. When changing `schema.prisma`, prefer additive changes (new nullable/defaulted columns); renaming or removing columns will drop data on deploy.
