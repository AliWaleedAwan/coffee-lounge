# Coffee Lounge

Offline-first point of sale and management system for one coffee shop, live on one Windows PC.
Start with [docs/PROJECT_GUIDE.md](docs/PROJECT_GUIDE.md): it maps every screen, module and setting
to its file. Other documents are listed in its section 18.

These rules override general advice, including the advice in `.claude/agents/`.

## Branches and releases

- Work from `feat/demo-polish` and open pull requests into it. `main` is behind.
- Never push a `v*` tag: it publishes a release to the shop. Only the project owner does that.

## Commands

Use `corepack pnpm`, not npm. Needs Node 24 and PostgreSQL 17 (setup: guide, section 11).

| Command                                                 | Does                                               |
| ------------------------------------------------------- | -------------------------------------------------- |
| `corepack pnpm verify`                                  | Format, lint, types, module rules, traces, tests   |
| `corepack pnpm exec vitest run --project server <path>` | Some tests; projects: shared, web, desktop, server |
| `corepack pnpm e2e`                                     | Browser tests; CI does not run them                |

Run `verify` before calling a change done, and the browser tests after changing a screen. Server
tests need `TEST_DATABASE_URL` and a real PostgreSQL; never mock the database.

## Architecture

- `apps/server` (Fastify API and worker), `apps/web` (React staff and guest apps), `apps/desktop`
  (Electron shell without business logic), `packages/shared` (money, dates, units).
- One shop, one PC, no cloud, no internet at run time. Do not propose microservices, Redis,
  containers, an ORM or CDN assets.
- A server module imports another only through its `index.ts`. Apps never import each other.
- Staff routes (8443) and guest routes (8080) are separate listeners. Keep them apart.
- Live updates are hints, not data: the server publishes topics and screens refetch. Give every
  `useQuery` its `meta: { topics: [...] }`, or the screen will not update by itself.

## Rules that must not be broken

1. **Migrations are forward-only.** Never edit, renumber or reverse a released one; add the next
   number in `apps/server/migrations/`. No down migrations.
2. **Money and quantities use `Decimal` and `money` from `@cl/shared`,** never JavaScript numbers.
   The server works out every price and total.
3. **Settled bills and posted money, stock and audit rows never change.** Correct them with refunds
   or reversing entries.
4. **Every API route declares its permission.** Scope is checked again inside the transaction.
5. **Commands that change business data are idempotent** (`Idempotency-Key`, `handleCommand`). The
   change, its audit entry and its live-update hint commit in one transaction.
6. **Lock rows with `tx.lock`, in the order of `LOCK_ORDER`** (`src/platform/db/tx.ts`).
7. **SQL is parameterised.** Never build it from user input.
8. **Kitchen tickets never show prices or customer details.** Card numbers are never stored.
9. **Never commit** passwords, keys, `.env` files or customer data. Never connect a development
   copy to the shop's database.
10. Leave `billing`, `ledger`, `stock`, `migrations` and `deploy` alone for small screen work.

## When you change

- **An API route:** update `docs/API.md` and the generated permission review (guide, section 12).
- **A setting:** migration, `settings/service.ts`, `docs/DECISIONS.md` §4, `test/db/seeds.test.ts`.
- **A printed document:** regenerate the golden files and read the difference before accepting it.
- **Behaviour the owner decided:** check `docs/DECISIONS.md` first, and ask before departing from it.

Text on screens is plain, short English. Dates follow the shop's business day, not midnight.
