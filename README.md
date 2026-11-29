# @boutique/shared

Shared TypeScript code for the boutique POS system:

- `money.ts`: integer-cents helpers (rounding, percentages, proportional allocation, formatting)
- `pricing.ts`: cart pricing (line + cart discounts, tax) and partial-return refund math
- `tender.ts`: split tenders and cash change
- `payments.ts`: processor-neutral `PaymentTerminal` interface (TSYS Genius adapter to come)
- `schemas.ts`: API contract (zod schemas) for catalog, staff, auth, and sale sync
- `verify.ts`: arithmetic checks the API runs on every synced sale
- `receipt.ts`: receipt layout, which always includes a "Total discounts" line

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
