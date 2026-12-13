# UI/UX Design System & Screen Inventory: Storefront — Inventory Platform

**Document ID:** `DOC-08`  
**Phase:** Phase 0 — Project Discovery and Blueprint  
**Status:** Draft for Review

---

## 1. Visual Direction: Modern Editorial Commerce

Storefront pairs **editorial restraint** (generous whitespace, crisp typography, tactile neutral surfaces, purposeful imagery) with **high-clarity operations consoles** for vendors and admins.

**Explicitly Avoided:** Neon colors, glowing borders, heavy gradients, glassmorphism everywhere, floating 3D shapes, oversized rounded cards on every section, and generic SaaS templates.

---

## 2. Mandatory Color Palette: *Seashell Garnet Afternoon*

### Base Supplied Palette
| Name | Hex | Deliberate Role |
|---|---|---|
| **Deep Teal** | `#30525C` | **Primary Brand & Structural Anchor** — Primary headers, active nav states, primary dark buttons, key table headers |
| **Sea Teal** | `#09A1A1` | **Primary Interactive Accent** — Links, focus rings (with contrast check), active indicators, positive/in-stock accents |
| **Ocean Blue** | `#5484A4` | **Secondary Interactive / Data Viz** — Secondary actions, chart series, informational badges |
| **Soft Blue** | `#ACC0D3` | **Subtle Highlight & Tint** — Subtle info banners, selected row tint (at low opacity), secondary chart fills |
| **Warm Sand** | `#F6C992` | **Editorial Warmth & Low-Stock/Attention** — Editorial promotional bands, featured badges, low-stock warning surface |
| **Dusty Rose** | `#D396A6` | **Muted Editorial Accent & Alert Tint** — Subtle category accents, soft error/cancellation badge backgrounds |

### Semantic & Neutral Token System (WCAG 2.2 AA Target)
| Token | Hex | Usage & Contrast Note |
|---|---|---|
| `--bg-canvas` | `#FAF9F7` | Warm off-white page canvas |
| `--bg-surface` | `#FFFFFF` | Cards, drawers, modals, data tables |
| `--bg-subtle` | `#F2F0EC` | Table headers, secondary panels, skeletons |
| `--border-default` | `#D8D4CC` | Hairline 1px borders, form inputs (`>= 3:1` non-text contrast with `#7A766E` active border) |
| `--text-primary` | `#1B2A2F` | Body & headings on light surfaces (Contrast vs `#FAF9F7` > 13:1) |
| `--text-secondary` | `#4A5D63` | Captions, metadata, table sublabels (Contrast vs `#FFFFFF` > 6.5:1) |
| `--text-on-dark` | `#FAF9F7` | Text on `#30525C` Deep Teal buttons/headers (Contrast > 8:1) |
| `--status-success` | `#0F766E` | Paid, Delivered, In Stock (darker than `#09A1A1` for ≥ 4.5:1 text contrast on white) |
| `--status-warning` | `#9A5B13` | Low Stock, Pending (paired with `#F6C992` 25% tint background) |
| `--status-error` | `#9F2D46` | Out of Stock, Failed, Rejected (harmonized with Dusty Rose `#D396A6` tint) |

*Note on `#09A1A1` & `#F6C992`:* Because `#09A1A1` on white is ~3.2:1 (passes WCAG 1.4.11 non-text/large text, fails 4.5:1 small text) and `#F6C992` is a light sand, **small text never uses `#09A1A1` or `#F6C992` directly as text color**; instead `#09A1A1` is used for icons/borders/focus indicators and `#30525C` / `#0F766E` / `#1B2A2F` are used for readable text.

---

## 3. Typography, Spacing & Grid

- **Display Font:** `Fraunces` or `Instrument Serif` (editorial headings on Storefront homepage & product titles).
- **Interface & Operations Font:** `Inter` or `Plus Jakarta Sans` (clean, legible UI, forms, vendor/admin tables).
- **Monospace / Tabular Numerals:** `JetBrains Mono` / `font-variant-numeric: tabular-nums` for SKUs, prices, stock counts, and order IDs.
- **Scale:** `12px` (xs/badges), `14px` (sm/table cells), `16px` (base body), `20px` (h4), `24px` (h3), `32px` (h2), `44px` (h1 editorial).
- **Spacing:** 4px base unit (`4, 8, 12, 16, 24, 32, 48, 64`).
- **Grid & Breakpoints:** 12-column desktop grid (`max-width: 1320px`, `24px` gutter); breakpoints: `sm: 640px`, `md: 768px`, `lg: 1024px`, `xl: 1280px`.

---

## 4. Console vs. Storefront Differentiation

| Aspect | Customer Storefront | Vendor & Admin Consoles |
|---|---|---|
| **Layout** | Top editorial nav + full-bleed hero/split bands + generous 32–48px section spacing | Persistent collapsible left sidebar (240px) + compact top utility bar + high-density workspace |
| **Visuals** | Large 4:5 product photography, Warm Sand editorial callouts, clean drawer cart | Tabular-numeral data tables, status pills, inline stock adjustment controls, Recharts/SVG analytics |
| **Density** | Comfortable / airy | Operational / scannable (sticky table headers, bulk filters, pagination) |

---

## 5. Accessibility & Interaction Standards (WCAG 2.2 AA)

- **Focus Visible & Not Obscured (SC 2.4.7, 2.4.11):** Custom `2px solid #09A1A1` outline with `2px` offset on all interactive elements; sticky headers reserve `scroll-padding-top` so focused elements are never hidden.
- **Keyboard Navigation:** Full `Tab` / `Shift+Tab`, `Escape` to close drawers/modals, arrow-key navigation in menus/tabs, `aria-live="polite"` for cart/toast updates.
- **Forms & Tables:** Explicit `<label>` associations, inline error messages linked via `aria-describedby`, sortable table headers with `aria-sort`.

---

## 6. Complete Screen Inventory

### Customer Storefront (13 Screens)
1. **Homepage (`/`)**: Editorial hero, curated collections, featured vendors, category strip.
2. **Catalog / Category (`/categories/:slug`)**: Faceted sidebar filters (price, vendor, in-stock), sort bar, responsive product grid.
3. **Search Results (`/search`)**: Query summary, active filter chips, empty-state suggestions.
4. **Product Detail (`/products/:slug`)**: Gallery, vendor attribution link, variant selector, live stock badge, add-to-cart, description tabs.
5. **Vendor Storefront (`/stores/:slug`)**: Store banner/logo, bio, store-scoped product catalog.
6. **Shopping Cart (`/cart` & Slide-over Drawer)**: Items grouped by vendor, quantity steppers, stock warnings, itemized totals.
7. **Checkout (`/checkout`)**: Address selector/form, per-vendor order summary, Stripe Payment Element, reservation countdown indicator.
8. **Payment Result (`/checkout/result`)**: Server-verified polling state (`Confirming...` $\rightarrow$ `Order Confirmed` or `Payment Failed` with retry).
9. **Order History (`/account/orders`)**: Paginated list with parent order status and vendor count.
10. **Order Details (`/account/orders/:id`)**: Parent summary + per-vendor suborder cards with tracking numbers & cancel/refund actions.
11. **Profile & Addresses (`/account/profile`, `/account/addresses`)**: Profile form, address book CRUD.
12. **Auth (`/login`, `/register`)**: Split editorial layout, inline validation.
13. **Become a Vendor (`/vendor/apply`)**: Onboarding application form.

### Vendor Operations Console (9 Screens)
1. **Vendor Overview (`/vendor`)**: Revenue KPIs, order status summary, low-stock alert panel.
2. **Product List (`/vendor/products`)**: Searchable table with status filter (`DRAFT`, `ACTIVE`, `ARCHIVED`).
3. **Product Editor (`/vendor/products/new`, `/:id/edit`)**: Multi-section form, S3 drag-and-drop image uploader, variant/SKU matrix.
4. **Inventory Console (`/vendor/inventory`)**: Table showing `on_hand`, `reserved`, `available`, threshold, and quick adjust modal.
5. **Low-Stock View (`/vendor/inventory/low-stock`)**: Filtered actionable restock queue.
6. **Inventory Movements (`/vendor/inventory/:variantId/movements`)**: Immutable ledger table.
7. **Incoming Orders (`/vendor/orders`)**: Status tabs (`PAID`, `PROCESSING`, `SHIPPED`, `DELIVERED`).
8. **Order Fulfillment Detail (`/vendor/orders/:id`)**: Line items, shipping address, status transition & tracking form.
9. **Analytics & Store Settings (`/vendor/analytics`, `/vendor/settings`)**: Sales trend chart, top SKUs, branding/S3 upload.

### Admin Governance Console (9 Screens)
1. **Marketplace Overview (`/admin`)**: GMV, active vendors, order volume, payment/webhook health.
2. **Vendor Applications (`/admin/applications`)**: Review queue with approve/reject modal (reason required).
3. **Vendor Management (`/admin/vendors`)**: Active/suspended stores, suspend/reactivate controls.
4. **Customer Management (`/admin/users`)**: User directory, role & active status management.
5. **Category Management (`/admin/categories`)**: Hierarchical category tree CRUD.
6. **Product Moderation (`/admin/products`)**: Marketplace-wide product table with moderate/unpublish action.
7. **Order & Payment Monitoring (`/admin/orders`, `/admin/payments`)**: Cross-vendor order & Stripe PaymentIntent inspector.
8. **Refund Queue (`/admin/refunds`)**: Customer refund requests with approve (triggers Stripe refund) / reject.
9. **Audit Logs (`/admin/audit-logs`)**: Filterable immutable log viewer with JSON diff drawer.
