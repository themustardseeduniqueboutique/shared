# Rules for anyone changing this repo (people and AI assistants)

This is `shared`, the library used by the register (`pos`), the cloud API (`api`), and the
back office (`backoffice`). The full project plan lives in the `pos` repo at `docs/MASTER.md`.

## This repo is PUBLIC
- Never commit secrets, API keys, merchant keys, Erply credentials, customer data, or
  store-specific settings (tax rates, store address). Only code and types belong here.

## Money
- Money is always integer cents (`Cents`). Never floating point. Use `mulDivRound`,
  `percentOf`, and `allocate` from `src/money.ts` for any division or percentage.
- Tax rates are data (parts per million), never hardcoded. Tax rounding is UNVERIFIED for
  Oklahoma; see the comment at the top of `src/pricing.ts`.

## Payments
- No card data, ever. `PaymentTerminal` results carry only outcome, processor reference,
  auth code, brand, and last 4. Do not add fields for card numbers, track data, or CVV.
- An `unknown` outcome means money may have moved. Resolve it with `lookup()` before retrying.

## Changing the contract
- `src/schemas.ts` is the API contract. Changing it affects all three other repos.
  Prefer adding optional fields over renaming or removing.
- Consumers pin this repo to a specific commit. After merging a change, update the pin in
  each consumer on purpose; nothing updates automatically.

## Before you commit
- `npm run typecheck && npm test` must pass. Add tests for any math change.
- Verify vendor/API behavior against real docs; if unverified, say so in a comment.
