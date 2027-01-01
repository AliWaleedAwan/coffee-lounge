# Coffee Lounge: the complete project guide

Start here. This guide explains what the system does, how it is built, where every part is, how
to change it safely, how a change reaches the shop, and what changed in each version. It is
written for a developer who joins the project, and for the owner who wants to know what exists.

Contents: [1 What it is](#1-what-it-is) · [2 How it works](#2-how-it-works) ·
[3 Who uses it](#3-who-uses-it) · [4 An order from start to end](#4-an-order-from-start-to-end) ·
[5 Every screen](#5-every-screen-and-its-file) · [6 Settings](#6-settings) ·
[7 Folders](#7-folders) · [8 The server](#8-the-server) · [9 The web app](#9-the-web-app) ·
[10 The database](#10-the-database) · [11 Run it on your PC](#11-run-it-on-your-pc) ·
[12 How to make a change](#12-how-to-make-a-change) · [13 Checks](#13-checks-and-tests) ·
[14 Releases](#14-releases-and-the-shops-update) · [15 The shop PC](#15-the-shop-pc) ·
[16 Rules](#16-rules-that-must-not-be-broken) · [17 Version history](#17-version-history) ·
[18 Other documents](#18-the-other-documents)

---

## 1. What it is

A point-of-sale and management system for one coffee shop. It runs on **one Windows PC** in the
shop. Tablets and phones use it in a browser over the shop's Wi-Fi. It works without internet;
internet is only needed for updates, e-mailed reports and the off-site backup.

It covers: guest ordering by QR code, waiter ordering, kitchen status, the cashier's till, bills,
discounts, refunds, cash shifts, receipts and kitchen tickets, takeaway, delivery, customers,
menu, recipes, stock, purchasing, expenses, a ledger, assets, reports, staff and permissions,
backups and updates.

## 2. How it works

```text
Guest phones ──http :8080──┐
Waiter/kitchen devices ─┐  │        ┌────────────── the shop PC (Windows) ─────────────┐
                        └──┼─https─►│ API server (Node, Fastify)  ports 8080 and 8443  │
Counter app (Electron) ────┘ :8443  │      │                                           │
                                    │ PostgreSQL 17  ◄──  worker (print, mail, backup) │
                                    └──────────────────────────────────────────────────┘
```

- **One source of truth.** Everything is in PostgreSQL on the shop PC. Devices keep no data of
  their own, so two devices can never disagree.
- **Two ports.** 8080 is for guests (menu, order, ask for the bill, nothing else). 8443 is for
  staff, with the shop's own certificate.
- **Two server programs.** The *API* answers the screens. The *worker* does slow jobs: printing,
  e-mail, backups, nightly checks.
- **Live updates.** When something changes, the server sends every open screen a short hint
  (Server-Sent Events). The screen then loads the new data by itself. That is why an order shows
  on the till, and "Preparing" and "Ready" show on phones, without a refresh.

| Part | Built with |
| --- | --- |
| Server | TypeScript on Node 24, Fastify, Zod (checks input), `pg` |
| Database | PostgreSQL 17, plain SQL migrations, no ORM |
| Staff and guest web apps | React 19, React Router, TanStack Query, Vite, plain CSS |
| Counter app | Electron: a protected window that opens the staff web app |
| Installer | NSIS and PowerShell |
| Packages | pnpm workspace, through Corepack |

## 3. Who uses it

| Role | Starts on | Does |
| --- | --- | --- |
| Owner | Dashboard | Everything, including permissions, backups and updates |
| Manager | Dashboard | Runs the shop day to day; manages the staff below them |
| Cashier | The till (`/pos`) | Orders, payments, cash shift, takeaway, delivery |
| Waiter | Floor | Takes orders, accepts guest orders, edits and closes tables |
| Kitchen | Pickup | Sees tickets; presses Start, Ready, Picked up |
| Inventory clerk | Inventory | Receives goods, counts, records waste, expenses |
| Guest | The QR page, or the order screen in the shop | Sees the menu, orders, follows the order, asks for the bill; no login |

**Permissions.** Each role has a set of permissions, all listed in [RBAC.md](RBAC.md). The Users
screen shows them as twelve plain switches ("Take orders", "Give discounts" …); the single
permissions are under "More detail". One person can be given or refused a permission apart from
their role. **The server checks every request.** Hiding a button is only for convenience.

**Signing in.** Each device is registered once. Staff sign in with a username and password or a
PIN. On a registered waiter device, waiters tap their name; if they have a PIN, it is asked.

**Tables and waiters.** A table assigned to nobody is served by every waiter. Once a table is
assigned to a waiter, other waiters cannot accept its guest orders, cancel its items or close it.

## 4. An order from start to end

1. **Where it comes from**
   - *Guest:* scans the table's QR code, chooses, sends. The order goes straight to the
     kitchen. With **Settings → Staff accept guests' orders first** on, it waits under **Approvals**
     until a waiter, cashier or manager accepts it.
   - *Order screen:* a tablet or PC in the shop keeps `/self-order` open. Anyone gives a name,
     a mobile number and a location there, then chooses items, without a login. The address is under **Floor → Tables & QR codes**. The order
     is kept as a takeaway with a location, and the till takes the payment.
   - *Waiter:* **Floor → Take order** at a free table. The table opens by itself when the order is
     sent. For an occupied table: **Orders**.
   - *Cashier:* on the till, for takeaway or for an open table.
   - Orders entered by staff need no approval.
2. **Location.** The order carries the table's location (Family Hall, Gazebo One …). It can be
   changed while ordering or later.
3. **Kitchen.** Two slips print, one for the kitchen and one for the customer, both without prices.
   The order shows under **Pickup**. **Start** makes the order
   "Preparing" and **Ready** makes it "Ready", on every device at once.
4. **Stock.** Accepting an order reserves the ingredients of its recipes; picking it up uses them.
   If stock is short, nothing is saved and the screen says what is short.
5. **Bill.** All orders of one visit are on one bill. The cashier may give a discount, takes cash,
   card or transfer, in parts if needed, and the receipt prints.
6. **Closing.** The table closes by itself when the bill is paid. A table where nothing is on the
   bill is closed with **Close table**. If guests leave after ordering, cancel the items first.

A *session* is one visit (one table, one bill). A *round* is one order sent during that visit.
You will see both words all over the code. Every allowed step is in
[ORDER_STATE_MACHINE.md](ORDER_STATE_MACHINE.md).

## 5. Every screen and its file

Paths are inside `apps/web/src/`.

### Staff

| Screen | Address | File | What it does |
| --- | --- | --- | --- |
| Login, PIN, register a device | `/login` `/pin` `/register` | `screens/LoginScreen.tsx`, `PinScreen.tsx`, `RegisterScreen.tsx` | Signing in |
| Waiter names | on `/pin` | `screens/WaiterPicker.tsx` | Tap a name, then a PIN if set |
| Frame around every screen | all | `screens/Shell.tsx` | Top bar, menu, warnings, bell |
| Floor | `/floor` | `screens/floor/FloorScreen.tsx` | Tables by location; take order, open, edit, move, close |
| Tables & QR codes | tab on Floor | `screens/floor/TablesTab.tsx` | Add tables, set locations, print QR cards |
| New order at a free table | `/tables/:id/order` | `screens/session/TakeOrderScreen.tsx` | Opens the table when the order is sent |
| One table's orders | `/sessions/:id` | `screens/session/SessionScreen.tsx` | Add items, change the location, cancel items |
| Approvals | `/approvals` | `screens/approvals/ApprovalsScreen.tsx` | Accept or decline guest orders |
| Pickup (kitchen) | `/pickup` | `screens/pickup/PickupScreen.tsx` | Start, Ready, Picked up |
| **Cashier's till** | `/pos` | `screens/pos/PosScreen.tsx` | The whole menu on one screen (`menu-fit.ts` sizes the boxes), takeaway, service and delivery orders, discount, tip, payment, pending and paid orders |
| Bills & payments | `/counter` | `screens/counter/CounterScreen.tsx` | Open bills, split payment, discounts |
| Cash shift | `/counter/shift` | `screens/counter/ShiftScreen.tsx` | Open, count and close the drawer |
| Refunds | `/counter/refunds` | `screens/counter/RefundsScreen.tsx` | Ask for, approve and pay refunds |
| Live operations | `/operations` | `screens/operations/OperationsScreen.tsx` | The shop right now; things waiting for a manager |
| Deliveries | `/deliveries` | `screens/delivery/DeliveryScreen.tsx` | Phone orders, riders, returns |
| Customers | `/customers` | `screens/oldpos/CustomersScreen.tsx` | Names, mobiles, addresses |
| Menu & recipes | `/menu` | `screens/menu/` | Items, sizes, prices, photos, choices, promotions, recipes |
| Inventory | `/inventory` | `screens/inventory/` | Items, receiving, waste, counts, suppliers, import |
| Expenses | `/expenses` | `screens/expenses/ExpensesScreen.tsx` | Shop spending with a photo of the bill |
| Ledger | `/ledger` | `screens/ledger/LedgerScreen.tsx` | Every movement of money |
| Assets | `/assets` | `screens/assets/AssetsScreen.tsx` | Furniture and equipment |
| Reports | `/reports` | `screens/reports/ReportsScreen.tsx` | Sales, profit, stock, staff; Excel, PDF, CSV, e-mail; day-wise files in `MonthFilesPanel.tsx` |
| Old POS sales | `/old-sales` | `screens/oldpos/OldSalesScreen.tsx` | History brought from the old till |
| Users & roles | `/users` | `screens/users/` | Staff, waiter PINs, the twelve switches |
| Devices | `/devices` | `screens/DevicesScreen.tsx`, `screens/devices/` | Connect a phone or tablet; revoke one |
| Settings | `/settings` | `screens/settings/SettingsScreen.tsx` | Section 6 |
| Receipt design | `/receipt-design` | `screens/settings/ReceiptDesignScreen.tsx` | Logo, extra text, sizes |
| Hardware | `/hardware` | `screens/hardware/HardwareScreen.tsx` | Printers, scanner, cash drawer |
| Print jobs | `/print-jobs` | `screens/printing/PrintJobsScreen.tsx` | Failed prints, print again |
| Audit log | `/audit` | `screens/audit/AuditScreen.tsx` | Who did what, and when |
| System health | `/system-health` | `screens/HealthScreen.tsx`, `UpdateCard.tsx` | Disk, backups, updates |

The addresses are set in `app/App.tsx`; the menu and who sees each entry in `nav/areas.ts`.

### Guest

The order screen in the shop (`/self-order`) is `guest/SelfOrder.tsx`. Guest pages open over plain HTTP,
where browsers leave out features such as `crypto.randomUUID`: use `newId()` (`api/new-id.ts`), and open
them in browser tests through `fromAnotherDevice()`.

The whole guest page is `guest/GuestApp.tsx` (its requests are in `guest/api.ts`). The menu list,
the item window and the cart are shared with the waiters: `order/Composer.tsx`.

### Printed paper

`apps/server/src/modules/printing/documents.ts` lays out the receipt, refund slip,
cash shift report and day-end summary. `slips.ts` lays out the two order slips, and `glyphs.ts` draws
them with the PC's fonts so that they look like the old till's. `receipt-data.ts` decides what goes on a receipt:

- shop name, address and phone (from Settings), order details, and the cashier;
- the customer's name, phone and location, when known;
- items, total, payments and change;
- the subtotal and discount only when a discount was given; rounding only when there is any;
- the fixed "Powered by Eerel" line (`POWERED_BY`).

## 6. Settings

Changed on **Settings**, stored in the table `cl.system_settings`, defined in
`apps/server/src/modules/settings/service.ts`.

| Group | Setting |
| --- | --- |
| Shop | Name, address, phone and colour; time zone; when the business day starts; guest ordering hours; AM/PM or 24-hour time |
| Orders | The next order number; whether staff accept guests' orders first; letters on the slips; how long a price is held; when a waiting order is escalated; when an unpaid counter-QR order cancels; pickup alert; "picked up means served" |
| Tables | **Locations**, one per line; show menu photos; alert for tables open too long |
| Billing | Rounding of bills; refund reasons |
| Stock | When a count difference needs approval |
| Assets | Categories and places |
| Privacy | How long delivery customers' details are kept |
| Security | When each kind of device logs out by itself |

**Locations** start as Family Hall, Bachelor Room, Gazebo One to Four, Front Lawn, Side Lawn,
Veranda Left Side and Veranda Right Side. Give each table its location under **Floor → Tables &
QR codes**. A QR scan then uses it by itself.

**Photos** are added per item: **Menu & recipes → Edit → Photo**. An item without a photo shows
only its name and price.

## 7. Folders

| Folder | Contents |
| --- | --- |
| `apps/web` | Staff and guest screens; `e2e/` holds the browser tests |
| `apps/server` | API, worker, `migrations/` (the database), `test/` |
| `apps/desktop` | The counter app |
| `packages/shared` | Money, dates and units, used by every app |
| `deploy/windows` | Installer, updater, restore, Windows tests |
| `scripts` | Project checks, development database, export from the old POS |
| `docs` | This guide and the detailed documents |
| `.github/workflows` | `ci.yml` (checks) and `release.yml` (checks, then publishes) |

Not in Git, on purpose: `.env*` (settings and passwords), `.local/`, `node_modules/`, `out/`
(built installers) and `Quotation/`.

## 8. The server

`apps/server/src/main.ts` starts the API and `worker.ts` starts the worker. `platform/` holds what
every module needs (database, errors, audit, live updates, settings). Each folder in `modules/` is
one subject:

| Module | Subject |
| --- | --- |
| `identity` | Login, PINs, devices, roles, permissions |
| `floor` | Tables, QR codes, sessions, locations, waiter assignments |
| `orders` | Rounds, approval, kitchen tickets, pickup, cancelling |
| `billing` | Bills, discounts, payments, refunds, cash shifts, takeaway |
| `catalog` | Menu, sizes, choices, photos, promotions |
| `stock` | Ingredients, recipes, batches, counts, waste, cost |
| `purchasing` | Suppliers, receiving, returns |
| `products` | Scan a barcode to add a product |
| `delivery` | Deliveries, riders, customers |
| `printing` | Printed documents, printers, print jobs |
| `expenses`, `ledger`, `assets` | Spending, money movements, equipment |
| `reports`, `mail` | Reports, exports, scheduled e-mails |
| `settings`, `audit`, `operations`, `system`, `live` | Settings, audit log, manager's view, health, live updates |
| `backup` | Backups, test restores, off-site copy |
| `imports`, `oldpos` | CSV import; import from the old till |
| `demo` | The demo shop and its switcher |

In a module, `routes.ts` receives and checks the request, the other files do the work, and
`index.ts` lists what other modules may use. A module may import another only through its
`index.ts`; an automatic check enforces this. Every address of the API is in [API.md](API.md).

## 9. The web app

| Folder in `apps/web/src` | Contents |
| --- | --- |
| `screens/` | One folder per screen (section 5) |
| `order/` | Menu, cart and order list, shared by guests, waiters and the counter |
| `components/` | Small shared parts: fields, PIN pad, search, locations |
| `api/client.ts` | Every request to the server goes through `api()` |
| `live/` | Live updates and the bell |
| `connection/` | "Connection lost" and backup warnings |
| `styles/tokens.css` | Colours, fonts and spacing |
| `styles/base.css` | The look of every screen |

Data is loaded with `useQuery`. `meta: { topics: ['floor'] }` on a query means "load this again
when the server says the floor changed". A new screen that leaves it out will not update by itself.

Backup and printer warnings show only on the shop PC and to owners and managers (`mainSystem` in
`Shell.tsx`), never on a waiter's or a guest's device.

## 10. The database

`apps/server/migrations/` holds numbered SQL files, run in order, each once. The shop's update
runs the new ones by itself. **Never edit or renumber a migration that has been released.** To
change the database, add the next number.

| Numbers | Subject |
| --- | --- |
| 0001–0006 | Foundation, permissions, settings, logins |
| 0007–0015 | Menu, stock, floor, orders, kitchen, printing, billing, shifts, delivery |
| 0016–0022 | Settings, items, purchasing, batches, counts, costs |
| 0023–0029 | Ledger, refunds, expenses, assets, privacy, day-end, e-mail |
| 0030–0036 | Backups, demo, kitchen start, cash drawer, updates |
| 0037–0041 | Old POS, logout times, clock, item codes, order numbers |
| 0042 | "Ready" in the kitchen; locations |
| 0043 | Photo switch; the shop's own locations |
| 0044 | The shop's locations also where the list had been changed |
| 0045 | Day-wise Excel files: their folders and the rows written |
| 0046 | Order numbers without a date; the order screen; the customer's slip |
| 0047 | Service orders without a table; delivery locations; tips |
| 0048 | Managers may install a new version |

Money is stored as exact decimals, never as floating-point numbers. Use `Decimal` and `money` from
`@cl/shared`. Every table is explained in [DATABASE.md](DATABASE.md).

## 11. Run it on your PC

You need Git, **Node.js 24** and **PostgreSQL 17**.

1. Get the code, on the branch that has the latest version:

   ```bash
   git clone -b feat/demo-polish https://github.com/AliWaleedAwan/coffee-lounge.git
   cd coffee-lounge
   corepack enable
   corepack pnpm install
   ```

2. Create the databases. Put a password of your choice in `.local/dev-db-password`, then run
   `scripts/dev/create-dev-db-role.ps1` on Windows, or the `.sh` file on Mac and Linux.
3. Copy `.env.example` to `.env` and put the same password in both addresses.
4. Prepare the database and create your own login:

   ```bash
   corepack pnpm --filter @cl/server db:migrate
   corepack pnpm --filter @cl/server admin create-owner --username owner --name "Owner"
   ```

   For a full made-up shop with a menu, tables, staff and sales, run
   `corepack pnpm --filter @cl/server demo-shop` instead of `create-owner`.
   See [phase-8/DEMO.md](phase-8/DEMO.md).

5. Start the server and the web app, each in its own window:

   ```bash
   corepack pnpm --filter @cl/server dev
   corepack pnpm --filter @cl/web dev
   ```

6. Open <http://localhost:5173>, press **Register this PC as the counter** and sign in. Changes to
   screens show at once.

The guest page is served on port 8080 from the *built* web app, so run
`corepack pnpm --filter @cl/web build` first. Never connect a development copy to the shop's
real database.

## 12. How to make a change

1. Start from the latest code: `git switch feat/demo-polish`, then `git pull`.
2. Make a branch: `git switch -c fix/short-name`.
3. Change the code, look at it in the browser, and run the checks (section 13).
4. Push the branch and open a pull request **into `feat/demo-polish`** (not `main`, which is behind).
5. Wait until every check on the pull request is green, then ask for a review.

Common small changes:

| To change | Edit |
| --- | --- |
| A colour, font or spacing everywhere | `apps/web/src/styles/tokens.css` |
| The size or place of something on a screen | `apps/web/src/styles/base.css`; find the `className` in the screen's file |
| The till's item tiles | `.pos-grid` and `.pos-tile` in `base.css` |
| The till's category list | `.pos-cats` and `.pos-cat` in `base.css`; the number of columns is in `PosScreen.tsx` |
| The widths of the till's three columns | `grid-template-columns` under `.pos` in `base.css` |
| Words on a screen | The screen's file (section 5) |
| The receipt's layout | `documents.ts`, then update its sample files (below) |
| A menu entry | `apps/web/src/nav/areas.ts` |

Larger changes need more than one place:

- **A new setting:** a migration that inserts it, an entry in `settings/service.ts`, a line in
  [DECISIONS.md](DECISIONS.md) §4, and the list in `test/db/seeds.test.ts`.
- **A new API address:** the route **with its permission**, a line in [API.md](API.md), and the
  permission review, updated with
  `UPDATE_RBAC_REVIEW=1 corepack pnpm exec vitest run --project server apps/server/test/identity/rbac-review.test.ts`.
- **A printed document:** update the samples with
  `UPDATE_GOLDEN=1 corepack pnpm exec vitest run --project server apps/server/test/printing`
  and read the difference before committing.

## 13. Checks and tests

| Command | Checks |
| --- | --- |
| `corepack pnpm verify` | Everything below except the browser tests |
| `corepack pnpm format:check` | Code layout; `corepack pnpm format` repairs it |
| `corepack pnpm lint` | Common mistakes |
| `corepack pnpm typecheck` | Types |
| `corepack pnpm check:deps` | Modules import each other only as allowed |
| `corepack pnpm check:trace` | Every requirement has a test |
| `corepack pnpm test` | Server tests (real PostgreSQL) and web tests |
| `corepack pnpm e2e` | Browser tests that click through the app like a person |

GitHub runs `verify` and five real Windows installations on every pull request, in about 25
minutes. **It does not run the browser tests**, so run those yourself after changing a screen.

## 14. Releases and the shop's update

Pushing a tag such as `v1.0.20` starts `release.yml`. It runs every check, and only if all pass
does it build the installer, sign it and publish it to the public repository
`coffee-lounge-releases`. **Only the project owner should push a tag.**

The version number comes from the tag. The shop PC looks for a new version every hour. The owner
or a manager presses **System health → Update now**. The update refuses to start while bills or the cash shift
are open, saves the database first, and puts the old version back if anything fails.

The signing key is a GitHub secret. The shop PC accepts only installers signed with it.

## 15. The shop PC

- Three Windows services start by themselves: PostgreSQL, `coffeelounge-api`, `coffeelounge-worker`.
- Backups go, encrypted, to a USB drive named `CL-BACKUP`. The key to open them is on the owner's
  USB key only. Without the key no backup can be opened.
- Scripts for the technician are in the installed `setup` folder: `disk-report.ps1`, `restore.ps1`,
  `uninstall.ps1`.
- When something goes wrong: [phase-7/RUNBOOKS.md](phase-7/RUNBOOKS.md).

## 16. Rules that must not be broken

1. **Never commit passwords, keys, `.env` files or customers' data.**
2. **Never edit a released migration.** Add a new one.
3. **Every API address needs a permission.** A test refuses one without.
4. **Paid bills never change.** Corrections are refunds or reversing entries.
5. **Prices and totals are worked out by the server**, never trusted from a phone.
6. **Money uses decimals**, never ordinary number arithmetic.
7. **Kitchen tickets never show prices or customers' details.**
8. **Changes that matter write to the audit log** in the same database transaction.
9. Leave `modules/billing`, `modules/ledger`, `modules/stock`, `migrations` and `deploy` alone for
   small screen work.

## 17. Version history

| Version | Date | What changed |
| --- | --- | --- |
| Design and build | 19 Oct – 1 Nov 2026 | Foundation, order to cash, stock, finance, reports, backups |
| 1.0.0 | 2 Nov 2026 | First installer: setup wizard, scan to add and sell, hardware page, cash drawer, signed updates |
| 1.0.1 | 2 Nov | First installation from the wizard repaired; app icon |
| 1.0.2 | 6 Nov | Can use a PostgreSQL 17 already on the PC |
| 1.0.3 | 10 Nov | Installs on PCs with a damaged PATH and in any Windows language; stuck jobs released |
| 1.0.4 | 11 Nov | Imports the old till's products |
| 1.0.5 | 11 Nov | Old POS import on screen, with customers and sales history |
| 1.0.6 | 13 Nov | Setup needs 10 GB instead of 20 |
| 1.0.7 | 13 Nov | Setup asks where to install |
| 1.0.8 | 22 Nov | Database on another drive; counter app never stays white; logout time per kind of device |
| 1.0.9 | 27 Nov | Old files are cleaned up; updates download in the background |
| 1.0.10–1.0.12 | 27 Nov | Small updates that download only what changed; the counter PC registers itself |
| 1.0.13 | 4 Dec | Bell with sounds; item codes and search; items beside the bill; waiter phone set up by QR; QR cards as images; AM/PM setting; business-day start |
| 1.0.14 | 4 Dec | Cash shift opens where cash is taken |
| 1.0.15 | 5 Dec | Add customers on screen; tables in number order |
| 1.0.16 | 12 Dec | The cashier's till; cash without opening a shift first; new order numbers; phones connect in three steps; disk report |
| 1.0.17 | 19 Dec | Closed messages stay closed and are kept in the bell; search on every list; phone QR uses the right Wi-Fi address |
| 1.0.18 | 20 Dec | Orders reach the till by themselves; live Preparing and Ready; twelve permission switches; locations; waiters sign in by name; a release publishes only if every check passes |
| 1.0.19 | 21 Dec | Compact till without the quick menu; Discount button; customer on the receipt; no system warnings on waiter and guest devices; photos on the waiter's menu |
| 1.0.20 | 22 Dec | Waiters take an order without opening the table first, and edit and close tables; tables assigned to nobody are open to every waiter; the shop's locations added everywhere, with a filter on Floor; every till category in view without scrolling; this guide; old planning documents removed |

For each single change, see `git log` or the commits on GitHub.

## 18. The other documents

| Document | Read it for |
| --- | --- |
| [DECISIONS.md](DECISIONS.md) | What the owner decided; the first value of each setting |
| [API.md](API.md), [openapi/phase3.yaml](openapi/phase3.yaml) | Every address of the server |
| [DATABASE.md](DATABASE.md) | Every table |
| [ORDER_STATE_MACHINE.md](ORDER_STATE_MACHINE.md) | What may happen to an order, a table and a bill |
| [RBAC.md](RBAC.md), [phase-5/RBAC_REVIEW.md](phase-5/RBAC_REVIEW.md) | Permissions; every address with its permission (generated) |
| [UI_UX.md](UI_UX.md) | Design rules |
| [RECIPE_INVENTORY.md](RECIPE_INVENTORY.md), [COST_VALUATION.md](COST_VALUATION.md), [FINANCE_REPORTING.md](FINANCE_REPORTING.md) | Stock, cost and report rules |
| [PRINTING_HARDWARE.md](PRINTING_HARDWARE.md) | Printers, paper, scanner, drawer |
| [LOCAL_LAN_HOSTING.md](LOCAL_LAN_HOSTING.md), [WINDOWS_DEPLOYMENT.md](WINDOWS_DEPLOYMENT.md) | Wi-Fi, certificates, the installation |
| [SECURITY.md](SECURITY.md), [BACKUP_RECOVERY.md](BACKUP_RECOVERY.md) | Protection, backup and restore |
| [TEST_PLAN.md](TEST_PLAN.md), [traceability.csv](traceability.csv) | Tests, and which requirement each one proves |
| [KNOWN_ISSUES.md](KNOWN_ISSUES.md) | Known limits |
| [phase-7/](phase-7/) | Owner's guide, staff training, runbooks, checklists |
| [phase-8/DEMO.md](phase-8/DEMO.md) | The demo shop |
| [templates/](templates/README.md), [shop-data/](shop-data/README.md) | CSV files for importing data; the shop's own item list |
| [source/](source/) | The client's requirements |
| [phase-0/02-architecture.md](phase-0/02-architecture.md) | The design behind the code; many comments refer to it |
| The rest of `phase-0`, `phase-1`, and `phase-3` to `phase-6` | Records of decisions, approval and acceptance |

The build plans of each phase, the first drafts and the design mock-ups were removed in 1.0.20
because the documents above replaced them. Some comments in the code still mention "PLAN.md". The
old files can be read in the Git history: `git show v1.0.19:docs/phase-4/PLAN.md`.
