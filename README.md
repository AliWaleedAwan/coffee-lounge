# Coffee Lounge

Offline-first point-of-sale and management system for a coffee shop: guest QR ordering, waiter
tablets, kitchen status, the cashier's till, bills and receipts, stock and recipes, finance and
reports. It runs entirely on the shop's own network from one Windows PC.

**New here? Read [the project guide](docs/PROJECT_GUIDE.md).** It explains every screen and folder,
how to run the project, how to change it safely, how a change reaches the shop, and what changed
in each version.

The latest code is on the branch `feat/demo-polish`. Open pull requests into that branch.

```text
apps/web         staff and guest screens
apps/server      API, background worker, database migrations
apps/desktop     the counter app (Electron)
packages/shared  money, dates and units
deploy/windows   installer and updater
docs/            the guide and the detailed documents
```

```bash
corepack pnpm install
corepack pnpm verify
```
