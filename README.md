# @boutique/shared

Shared TypeScript code for the boutique POS system:

- `money.ts`: integer-cents helpers (rounding, percentages, proportional allocation, formatting)
- `pricing.ts`: cart pricing (line + cart discounts, tax) and partial-return refund math
- `tender.ts`: split tenders and cash change
- `payments.ts`: processor-neutral `PaymentTerminal` interface (TSYS Genius adapter to come)
- `schemas.ts`: API contract (zod schemas) for catalog, staff, auth, and sale sync
- `verify.ts`: arithmetic checks the API runs on every synced sale
- `receipt.ts`: customizable receipt templates (text with placeholders, images, tables, items, totals, payments, barcodes, QR codes) and the renderer; "Total discounts" is required
- `receipt-html.ts`, `code128.ts`: HTML preview / browser printout with real barcodes and QR codes
- `exchange.ts`: sale and return in one transaction (returned lines, signed totals, `exchange` kind)
- `returns.ts`: return quotes (each unit's exact share of net, discounts and tax rate by rate) and
  where a refund goes (which payments funded the items, split per payment)
- `loyalty-receipt.ts`: the points and store credit a transaction moves for its customer, worked
  out the way the API books them, for the receipt
- `archive.ts`: Erply's sales history as read-only archived receipts (look-ups, past purchases,
  returns from Erply receipts)
- `open-price.ts`: items whose price the cashier enters at the sale (alterations, gift wrap, misc.)
- `discount-reasons.ts`: the reason chips for manual discounts (Damaged, Price match, Staff, Loyalty, Other) and how a reason is stored (SELL-05)
- `design-tokens.ts`: the one design system (U-01): colours, type scale, spacing, radii, focus ring,
  touch sizes, motion and layers, with the contrast pairs they are tested against. The build writes
  them as CSS custom properties to `dist/tokens.css`: `import '@boutique/shared/tokens.css'` (the
  register sets `data-app="register"` on `<html>` for its larger sizes). How to use them:
  `docs/agents/design-system.md` in the `pos` repo
- `design-check.ts`: the design check (U-01) the apps run over their source: hard-coded colours, font
  sizes and old variable names, counted against a baseline that may only shrink
- `display-format.ts`: one way to show dates and times ("Dec 7, 2026", "2:05 PM",
  "Dec 7, 2026, 2:05 PM") in the store's time zone; money is `formatUsd` ("$1,234.50")

## Use from another repo

```json
"dependencies": {
  "@boutique/shared": "github:themustardseeduniqueboutique/shared#<commit-sha>"
}
```

npm runs this package's `prepare` script on install, which builds `dist/`.

## Develop

```bash
npm install
npm run typecheck
npm test
```

Rules for contributors (people and AI assistants): [AGENTS.md](AGENTS.md).
