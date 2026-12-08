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
- A change here must never stop api, pos or backoffice building against shared `main`. Adding a
  member to a union, list or `Record` that a consumer handles exhaustively breaks it as surely as a
  rename: land those together with the consumer change.

## Before you commit
- `npm run typecheck && npm test` must pass. Add tests for any math change.
- `npm run check:consumers` must pass (exit 0) when the api, pos and backoffice checkouts sit next to
  this one: it builds this repo and typechecks each of them against it, then restores their install.
- There is no CI (GitHub Actions is off, owner 2026-11-30; the workflow file was removed, M-21): these
  checks are the gate. Run `npm audit --audit-level=high` by hand before the consumers' pins move to a
  new commit (the old workflow ran it on every push).
- Verify vendor/API behavior against real docs; if unverified, say so in a comment.
