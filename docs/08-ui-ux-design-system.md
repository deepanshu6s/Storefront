# UI/UX Design System & Screen Inventory: Storefront — Inventory Platform

**Document ID:** `DOC-08`  
**Phase:** Phase 0.2.1 — Final Architecture Closure & Development Readiness  
**Status:** Closed & Verified Blueprint (`2026-12-15`)

---

## 1. Visual Direction: Modern Editorial Commerce

Storefront pairs **editorial restraint** (generous whitespace, crisp typography, tactile neutral surfaces, purposeful photography) with **high-clarity operations consoles** for vendors and admins, unified under one design system with role-appropriate layouts.

**Explicitly Avoided:** Neon colors, glowing borders, heavy gradients, unnecessary glassmorphism, floating 3D shapes, oversized rounded cards on every section, excessive decorative animations, generic SaaS templates, and fake/static dashboard metrics shown as live data.

---

## 2. Mandatory Color Palette: *Seashell Garnet Afternoon* & WCAG 2.2 AA Contrast

### Supplied Palette Roles
| Name | Hex | Deliberate Role | Contrast Note (vs `#FFFFFF` / `#FAF9F7`) |
|---|---|---|---|
| **Deep Teal** | `#30525C` | Primary Brand & Structural Anchor — headers, active nav, primary dark buttons | **~8.3:1** on `#FAF9F7` (AAA normal text) |
| **Sea Teal** | `#09A1A1` | Primary Interactive Accent — focus rings, icons, borders, active indicators on `#FFFFFF` / `#FAF9F7` | **~3.17:1** on white (passes 1.4.11 ≥ 3:1 on white/canvas; **never use for small text or on `#F2F0EC` subtle surfaces**—use `#30525C` / `#0F766E` on subtle backgrounds) |
| **Ocean Blue** | `#5484A4` | Secondary Interactive / Data Viz — chart series, secondary accents | **~4.1:1** on white (use ≥ 18pt/14pt bold or borders/charts; pair with `#1B2A2F` text) |
| **Soft Blue** | `#ACC0D3` | Subtle Highlight & Tint — info banners, selected row tint (15–25% opacity) | Light surface tint (**never used as text foreground**) |
| **Warm Sand** | `#F6C992` | Editorial Warmth & Attention — editorial bands, low-stock warning surface | Light surface tint (**never used as text foreground**; pair with `#1B2A2F` or `#9A5B13`) |
| **Dusty Rose** | `#D396A6` | Muted Editorial Accent & Alert Tint — category accents, cancellation/error surface tint | Light/medium tint (**never used as small text**; pair with `#9F2D46` text) |

### Semantic & Neutral Token System (WCAG 2.2 AA)
| Token | Hex | Usage & Contrast |
|---|---|---|
| `--bg-canvas` | `#FAF9F7` | Warm off-white page canvas |
| `--bg-surface` | `#FFFFFF` | Cards, drawers, modals, data tables |
| `--bg-subtle` | `#F2F0EC` | Table headers, secondary panels, skeletons |
| `--border-default` | `#D8D4CC` | Hairline 1px borders; active/focus borders `#09A1A1` / `#7A766E` (≥ 3:1) |
| `--text-primary` | `#1B2A2F` | Body & headings on light surfaces (**> 13:1** vs `#FAF9F7`) |
| `--text-secondary` | `#4A5D63` | Captions, metadata, table sublabels (**> 6.5:1** vs `#FFFFFF`) |
| `--text-on-dark` | `#FAF9F7` | Text on `#30525C` Deep Teal buttons/headers (**> 8:1**) |
| `--status-success` | `#0F766E` | Paid, Delivered, In Stock (**> 5.3:1** on white) |
| `--status-warning` | `#854D0E` | Low Stock, Pending (**> 6.0:1** on white and **> 4.5:1** on `#F6C992` 25% tint) |
| `--status-error` | `#9F2D46` | Out of Stock, Failed, Rejected (**> 6.4:1** on white; paired with `#D396A6` 20% tint) |

---

## 3. Definite Typography, Currency & Grid

- **Editorial Display Font:** **`Fraunces`** (serif with high warmth and editorial character for Storefront hero headlines, collection headers, and product titles).
- **Interface & Operational Font:** **`Inter`** (high x-height, crisp legibility across forms, dense vendor/admin tables, and navigation).
- **Monospace / Tabular Numerals:** **`JetBrains Mono`** with `font-variant-numeric: tabular-nums` for SKUs, INR prices, stock counts, GST rates, and order IDs so numeric columns align vertically.
- **INR Currency Formatting (`OD-08` & `BigInt` Precision):** API returns base-10 integer **paise** strings (`BIGINT`). Presentation formats `BigInt` paise without `Number` precision loss (splitting `BigInt(paise) / 100n` and `BigInt(paise) % 100n` before `Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' })`, e.g., `₹1,250.00`).
- **Scale & Grid:** `12px` (xs), `14px` (sm/tables), `16px` (base), `20px` (h4), `24px` (h3), `32px` (h2), `44px` (h1); 4px spacing base; 12-column desktop grid (`max-width: 1320px`, `24px` gutter); breakpoints `sm: 640px`, `md: 768px`, `lg: 1024px`, `xl: 1280px`.

---

## 4. Accessibility & Routing Separation

- **WCAG 2.2 AA:** `2px solid #09A1A1` focus ring (`2px` offset; `#30525C` on `#F2F0EC`), **Skip to main content** link (SC 2.4.1), `scroll-padding-top` for sticky headers and `scroll-padding-bottom` on mobile PDP for sticky bottom Add-to-Cart bar (SC 2.4.11 Focus Not Obscured), `>= 24×24px` interactive target sizes (SC 2.5.8), `Escape` + focus trapping + focus restoration on modals/drawers, milestone-only `aria-live="polite"` announcements for checkout timer (5m, 1m, expired—never every second), explicit `<label>` + `aria-describedby` errors, `aria-sort` on sortable tables.
- **Browser Routes vs. API Routes:** Frontend browser routes (`/`, `/products/:slug`, `/categories/:slug`, `/stores/:slug`, `/cart`, `/checkout`, `/vendor/*`, `/admin/*`) never collide with backend REST endpoints (`/api/v1/...`, `/api/v1/webhooks/stripe`).

---

## 5. Detailed Specifications for the 10 Key Screens

### 1. Customer Homepage (`/`)
- **Structure & Nav:** Sticky top editorial nav (Logo, Category links, Search bar, Account/Vendor/Admin switcher if multi-role, Cart drawer trigger with item count).
- **Hierarchy & Visuals:** Full-bleed asymmetric hero (`Fraunces` H1 + `#30525C` CTA + 4:5 product photography), Warm Sand (`#F6C992` 30% tint) editorial collection strip, Featured Independent Vendors row, New Arrivals 4-column product grid.
- **Data & Interaction:** Live catalog data from `GET /api/v1/catalog/products` (CloudFront OAC images, INR `₹` prices, vendor store badge, stock pill).
- **Desktop / Mobile:** 4-col grid on desktop; 2-col product grid + collapsible mobile search/menu drawer on `sm`.
- **States:** Shimmer skeletons matching 4:5 cards; empty catalog fallback; retryable error banner without breaking nav.

### 2. Product Detail Page (`/products/:slug`)
- **Structure & Hierarchy:** Breadcrumb (`Home / Category / Product`), 2-column split (left: `4:5` or `1:1` gallery with `object-contain` `#F2F0EC` matting so wide/square products are never clipped; right: Vendor store link, `Fraunces` title, `JetBrains Mono` SKU & `₹` price, variant chips, **currently listed availability estimate** badge, quantity stepper, `#30525C` **Add to Cart** CTA, description & demo tax note).
- **Interaction:** Selecting a variant updates SKU, price, and currently listed availability (`In Stock`, `Low Stock (N left)`, `Out of Stock` disables CTA; confirmed availability is enforced atomically at checkout).
- **Desktop / Mobile:** 60/40 sticky gallery-and-buy-box on desktop; stacked gallery + sticky bottom Add-to-Cart bar on mobile.
- **States:** Variant skeleton, `404` product-not-found editorial state, optimistic cart feedback with `aria-live` toast.

### 3. Product Discovery / Category Page (`/categories/:slug` & `/search`)
- **Structure & Hierarchy:** Category header + active filter chips + result count; 2-col layout (260px facet sidebar: category, price range in `₹`, vendor, in-stock toggle; main 3-col product grid + sort dropdown).
- **Desktop / Mobile:** Persistent left facet sidebar on `lg+`; slide-over **Filters** drawer on mobile.
- **States:** Clear-filters empty state, paginated URL query sync (`?page=1&sort=price_asc`), skeleton grid.

### 4. Customer Cart & Checkout (`/cart`, `/checkout`, `/checkout/result`)
- **Structure & Hierarchy:** Multi-vendor grouped cart (items grouped by Vendor Store with per-store subtotal & flat/free-threshold shipping preview). Checkout splits into left (Saved Indian Address selector with 6-digit PIN & state, per-vendor suborder breakdown + **Demo GST Tax Breakdown (`CGST`/`SGST` or `IGST`, clearly labelled as demonstration)**, Stripe Payment Element for **test-mode cards only**) and right (sticky Order Summary + 15-minute reservation countdown once initiated).
- **Interaction & Edge States:** `POST /api/v1/checkout` (`Idempotency-Key`) returns `202 Accepted` $\rightarrow$ polls `/orders/:orderId/payment-session` while initialization is pending (with timeout fallback + retry button after 15s; if `payments.status = 'CANCELED'`, shows error + "Return to Cart") $\rightarrow$ mounts Stripe Elements (or shows clear unavailable/retry banner if Stripe is unreachable) $\rightarrow$ handles 3DS `requires_action` seamlessly $\rightarrow$ page refresh resumes active order/session state from server (`GET /orders/:orderId/payment-session`). If the 15m reservation hits `00:00`, disables Payment Element and offers **"Return to Cart & Re-check Stock"**. `/checkout/result` polls `GET /orders/:orderId` (`PAID` only via webhook; after 20s shows non-blocking pending-confirmation notice; if `orders.status = 'RECONCILIATION_REQUIRED'`, displays a clear **Pending Reconciliation / Auto-Refund** notice). Empty `/cart` shows editorial empty state with Browse Catalog CTA.
- **Refund, Cancellation & Expiry Display Rules:** Order/suborder UI **never** displays money as `Refunded` or `Completed` while `refunds.status` is `'PENDING'`, `'PROCESSING'`, `'RECONCILIATION_REQUIRED'`, or `'FAILED'` (or `refund_attempts.status = 'UNCERTAIN_RECONCILIATION'`). When `refund_attempts.status = 'UNCERTAIN_RECONCILIATION'` or `refunds.status = 'RECONCILIATION_REQUIRED'`, Customer Order Detail (`/orders/:orderId`) displays a `--status-warning` badge/banner (**`"Refund Under Verification — Pending Reconciliation"`**) even if `vendor_orders.refund_status` is `NONE` or `PARTIALLY_REFUNDED`. Customer Order Detail displays **two independent badges** per vendor suborder (`fulfillment_status` + `refund_status` when `!== 'NONE'`, e.g., `PAID` + `Cancellation Pending` with the Cancel CTA disabled until `refunds.status === 'SUCCEEDED'`, and `EXPIRED` + `Refund Pending` $\rightarrow$ **`EXPIRED` + `Refunded`** labelled `"Expired — Payment Auto-Refunded (Stock Unavailable)"`, never `"Cancelled"`), alongside item-level return/inspection status (`INSPECTED_NON_RESTOCKABLE` shown distinctly from restocked items).
- **Desktop / Mobile:** 65/35 2-column checkout on desktop; single column with collapsible summary accordion on mobile.

### 5. Vendor Overview Dashboard (`/vendor`)
- **Structure & Nav:** 240px collapsible `#30525C` left sidebar (Overview, Products, Inventory, Orders, Ledger, Settings) + compact top utility bar ("Back to Storefront" link for multi-role user).
- **Hierarchy & Data:** 4 KPI cards (`tabular-nums`: Gross Sales `₹`, Active Orders, Low-Stock SKUs, **Net Vendor Payable — Demonstration Ledger `₹`**, prominently distinguished from *"Actual money transferred to a bank account"*), accessible SVG revenue trend chart (with `<title>`, keyboard tooltips, and tabular data fallback), actionable Low-Stock table. All Vendor/Admin consoles (Screens 5–10) include skeleton loaders, empty states, API error/retry banners, S3 quarantine upload progress/rejection feedback, `409 Conflict` concurrent-state alerts, and responsive tablet (`md`–`lg`) collapsible sidebar.
- **Desktop / Mobile:** 4-col KPI row + 2-col chart/table on desktop; stacked cards + horizontal-scroll tables on mobile.

### 6. Vendor Inventory Console (`/vendor/inventory`)
- **Structure & Hierarchy:** Filter bar (All, Low Stock, Out of Stock, Search SKU) + high-density sticky-header table (`SKU`, `Product / Variant`, `On Hand`, `Reserved`, `Available`, `Threshold`, `Actions`).
- **Interaction:** Quick **Adjust Stock** modal (`RESTOCK`, `DAMAGE`, `SHRINKAGE`, `CORRECTION` + required notes; blocks decrement below `reserved`) and link to append-only `inventory_movements` ledger.

### 7. Vendor Product Management (`/vendor/products`, `/vendor/products/new`, `/:id/edit`)
- **Structure & Hierarchy:** Status tabs (`DRAFT`, `ACTIVE`, `ARCHIVED`, `MODERATED`) + table; multi-section editor (Details, Category, CloudFront/S3 drag-and-drop image uploader with 5 MB / JPEG-PNG-WEBP validation, Variant/SKU matrix with INR `₹` price & Demo Tax Profile selector).

### 8. Vendor Order Fulfillment & Ledger (`/vendor/orders`, `/vendor/orders/:id`, `/vendor/ledger`)
- **Structure & Hierarchy:** Independent Fulfillment tabs (`All`, `Paid`, `Processing`, `Shipped`, `Delivered`, `Expired`, `Cancelled`) + independent Refund filter (`All`, `Cancellation Pending`, `Refund Requested`, `Refund Pending`, `Partially Refunded`, `Refunded`). Detail view shows customer delivery address (state/PIN), line items, demo tax snapshot, `fulfillment_status`, `refund_status`, and `vendor_settlements.status` (`PENDING_DELIVERY`, `ELIGIBLE`, `REFUND_HOLD`, `SETTLED_SIMULATED`, `REVERSED`) badges, plus transition controls (`Mark Processing`, `Ship` with carrier & tracking number, `Mark Delivered`, or `Authorize`/`Receive`/`Inspect Return` for `RESTOCKABLE` / `NON_RESTOCKABLE`). Whenever `refund_status === 'CANCELLATION_PENDING'`, `Mark Processing` and `Ship` actions are **disabled** with an inline banner (*"Customer cancellation in progress — shipping blocked pending refund confirmation"*), and any `409 CANCELLATION_PENDING` server race response displays a conflict alert and refreshes suborder state. `Expired` suborders remain read-only (`fulfillment_status = 'EXPIRED'`) both before and after refund completion. `/vendor/ledger` displays append-only `vendor_ledger_entries` and `vendor_settlements` (`REFUND_HOLD` clearly explained) with a prominent **Net Vendor Payable — Demonstration Ledger (Not Bank Transfer)** banner.

### 9. Admin Marketplace Overview, Orders & Reconciliation (`/admin`, `/admin/orders`, `/admin/reconciliation`, `/admin/ledger`)
- **Structure & Hierarchy:** 240px admin sidebar (Overview, Vendor Applications, Vendors, Users, Categories, Moderation, Orders & Payments, Reconciliation, Refunds, Tax Profiles, Ledger, Audit Logs). Global **Pending Reconciliation Alert Banner** appears whenever `payment_reconciliation_records (OPEN)` or `FAILED_PERMANENTLY` outbox/inbox rows exist. KPIs: Marketplace GMV `₹`, Active Vendors, Pending Applications, Open Reconciliation Anomalies, Pending Refunds.
- **`/admin/orders` & `/admin/refunds`:** Show `orders.status`, per-suborder `fulfillment_status` (preserving `EXPIRED` post-refund) + `refund_status` (including `CANCELLATION_PENDING` filter/badge), `refunds.status` (including `RECONCILIATION_REQUIRED`), `refund_attempts` history (`attempt_number`, `UNCERTAIN_RECONCILIATION`, `failure_type`, `provider_refund_id`), and `return_requests` inspection state (`lost_in_transit_override` notes when applicable). The **Retry Refund** button is disabled whenever an `OPEN` reconciliation record or `RECONCILIATION_REQUIRED` state exists.
- **`/admin/reconciliation`:** Filterable anomaly queue (`status`, `issue_type`: `STOCK_CONFLICT_AFTER_EXPIRY`, `REFUND_UNCERTAIN_RECONCILIATION`, `OUTBOX_RETRY_EXHAUSTED`, `WEBHOOK_DEAD_LETTER`, etc.) showing linked `order_id`, `payment_id`, `refund_id`, `refund_attempt_id`, and `stripe_event_id`. Selecting an `OPEN` uncertain refund opens the **Resolution Drawer** with two explicit investigation modes: **(1) Resolve as Succeeded** (mandatory `provider_refund_id` `re_...` + `evidence_notes`) and **(2) Resolve as Not Created** (mandatory `evidence_notes`, unlocking retry on `/admin/refunds` when applicable). Stock-conflict rows show `EXPIRED` suborders + `REFUND_PENDING`/`REFUNDED`.
- **`/admin/ledger`:** Shows `vendor_settlements.status`, disables simulated settlement while `REFUND_HOLD`, and carries the explicit simulated-settlement disclaimer.

### 10. Admin Vendor Approval & Moderation (`/admin/applications`, `/admin/products`)
- **Structure & Hierarchy:** Queue tabs (`PENDING`, `APPROVED`, `REJECTED`); split-drawer inspector showing applicant business details, origin state, and **Approve** (creates `ACTIVE` store + adds `VENDOR` role while keeping `CUSTOMER`) or **Reject** (mandatory reason, logged in `audit_logs`). Product Moderation table allows unpublishing (`MODERATED`) violating listings with audit trail.

---

## 6. Textual Wireframes (5 Core Screens)

### Wireframe 1: Customer Homepage (`/`)
```text
+-----------------------------------------------------------------------+
| STOREFRONT   Categories  Vendors   [ Search products... ]   Cart (2)  |
+-----------------------------------------------------------------------+
| [ Editorial Hero: Fraunces H1 ]        | [ 4:5 Featured Product Img ] |
| Curated Goods from Independent Vendors |                              |
| [ Browse Catalog (#30525C) ]           |                              |
+-----------------------------------------------------------------------+
| WARM SAND (#F6C992 tint) FEATURED VENDORS STRIP                       |
| [ Studio Clay (MH) ]  [ Loom & Linen (KA) ]  [ Brassworks (RJ) ]      |
+-----------------------------------------------------------------------+
| NEW ARRIVALS                                                          |
| [4:5 Card]      [4:5 Card]      [4:5 Card]      [4:5 Card]            |
| Title / Vendor  Title / Vendor  Title / Vendor  Title / Vendor        |
| ₹1,250.00       ₹490.00         ₹3,400.00       ₹850.00               |
+-----------------------------------------------------------------------+
```

### Wireframe 2: Product Detail Page (`/products/:slug`)
```text
+-----------------------------------------------------------------------+
| Home / Ceramics / Terracotta Pour-Over Set                            |
+-----------------------------------+-----------------------------------+
| [ 4:5 Main Product Image ]        | Studio Clay (Mumbai, MH)          |
|   (CloudFront OAC)                | Terracotta Pour-Over Set (Fraunces|
|                                   | ₹1,850.00   SKU: SC-PO-01         |
| [Thumb1] [Thumb2] [Thumb3]        | Variants: [ Natural ] [ Slate ]   |
|                                   | Status: In Stock (12 listed —     |
|                                   |         confirmed at checkout)    |
|                                   | Qty: [-] 1 [+]  [ Add to Cart ]   |
|                                   | Demo Tax: GST Demo 12% profile    |
+-----------------------------------+-----------------------------------+
```

### Wireframe 3: Multi-Vendor Checkout (`/checkout`)
```text
+-----------------------------------------+-----------------------------+
| 1. Delivery Address (India)             | ORDER SUMMARY (INR)         |
| [x] Priya Sharma, Pune, MH - 411001     | Items Subtotal:  ₹2,340.00  |
|                                         | Demo Tax (CGST+SGST): ₹280.80|
| 2. Vendor Suborders                     | Shipping (2 stores): ₹120.00|
|  - Studio Clay (MH->MH: CGST 6%+SGST 6%)| TOTAL:           ₹2,740.80  |
|  - Loom & Linen (KA->MH: IGST 12%)      |                             |
|                                         | *Demo tax breakdown only*   |
| 3. Payment (Stripe Test Mode Cards)     | [ Reservation: 14:32 left ] |
|  [ Stripe Payment Element ]             | [ Pay ₹2,740.80 ]           |
+-----------------------------------------+-----------------------------+
```

### Wireframe 4: Vendor Inventory Console (`/vendor/inventory`)
```text
+---------------+-------------------------------------------------------+
| VENDOR        | Inventory Console        [ Search SKU... ] [Low Stock]|
| > Overview    +-------------------------------------------------------+
| > Products    | SKU        Variant       OnHand Reserved Avail Action |
| > Inventory*  | SC-PO-01   Natural         15      3      12  [Adjust]|
| > Orders      | SC-PO-02   Slate [LOW]      4      2       2  [Adjust]|
| > Ledger      | SC-MG-01   Mug [OUT]        2      2       0  [Adjust]|
| > Settings    +-------------------------------------------------------+
| [Storefront]  | *All adjustments write immutable inventory_movements* |
+---------------+-------------------------------------------------------+
```

### Wireframe 5: Admin Vendor Applications (`/admin/applications`)
```text
+---------------+-------------------------------------------------------+
| ADMIN         | Vendor Applications  [Pending (3)] [Approved] [Reject]|
| > Overview    +---------------------------+---------------------------+
| > Apps*       | Store Name   State  Date  | Selected: Jaipur Looms    |
| > Vendors     | Jaipur Looms RJ     12-13 | Applicant: user@ex.com    |
| > Moderation  | Kaveri Craft KA     12-12 | Origin State: Rajasthan   |
| > Orders      |                           | Notes: [                ] |
| > Reconcile   |                           | [Approve]    [Reject]     |
| > Audit Logs  |                           | *Adds VENDOR, keeps CUST* |
+---------------+---------------------------+---------------------------+
```
