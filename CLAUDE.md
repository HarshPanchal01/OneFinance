# OneFinance

OneFinance is a local-first personal finance management **cross-platform desktop application** built with modern web technologies and wrapped in Electron for a native desktop experience. It prioritizes data privacy by storing all financial data locally in a SQLite database. It is written by two developers: HarshPanchal01 and JamesMeta.

## Supplementary Context Files

Read these files when working on related areas — they are authoritative:

- **`ROADMAP.md`** — What is planned for each release, and the release steps.
- **`INSIGHTS_CONTEXT.md`** — Architecture and layout details for the General Insights and Portfolio Insights views.
- **`DATABASE_MIGRATIONS.md`** — **Required reading before any schema change.** Never modify tables without following the migration workflow.
- **[PrimeVue 4 docs](https://v4.primevue.org/)** — Check for an existing component before building a custom one. Stay on version 4 (see `ROADMAP.md`).

## Model Guidance

- **Opus 5.6, high effort** — UI, date and cross-file work.
- **Sonnet 5.6, medium effort** — Routine changes.
- **Opus 5.6, xhigh effort** — Encryption, auth and database work. Mistakes there can lose data.

## Working Rules

- Plan anything non-trivial and get approval before writing code.
- After a code change, run `npm run typecheck`, `npm run lint` and `npm test`, and fix every error before finishing.
- Never open or change the real data folder (`~/.config/OneFinance` on Linux). See **Running the App Safely** below.
- Delete files with `trash`, not `rm`.
- Keep Yahoo Finance usage low, because too many requests get an IP blocked: batch quotes, reuse what is already cached, and never call it once per row.
- Every feature that saves data must survive an encrypted export and import.

## Tech Stack

- **Frontend:** Vue 3 (Script Setup), TypeScript
- **State Management:** Pinia
- **UI Framework:** PrimeVue + Tailwind CSS
- **Data Visualization:** Chart.js (via PrimeVue Chart)
- **Runtime:** Electron (Main process in TypeScript)
- **Database:** SQLite encrypted with SQLCipher (`better-sqlite3-multiple-ciphers`)
- **Market Data:** `yahoo-finance2` (Main process only)
- **Build Tooling:** Vite, Electron Builder

## Project Architecture

```
electron/
  main.ts          — App entry: window, tray, background tasks, notifications, auth and lock IPC
  preload.ts       — The only bridge: exposes electronAPI to the Renderer
  ipc.ts           — IPC handlers (Renderer ↔ Main)
  db.ts            — All SQLite access, schema, recurring and interest processing
  migration.ts     — Sequential DB migration system
  finance.ts       — All Yahoo Finance calls: quotes, history, FX rates, dividends
  dividendSync.ts  — Dividend auto-capture and the "Check dividends" scan
  auth.ts, crypto.ts, security.ts, rememberPolicy.ts, secureExport.ts — see Database Encryption
  atomicFile.ts, saveFailure.ts — Writing files safely (see Conventions)
  backup.ts        — Automated backups
  preferences.ts   — app-preferences.json (tray, login, auto-lock, reminder locale)
  autostart.ts     — Start on Login

src/
  App.vue                 — Shell: view switching, keyboard shortcuts, Main-process events
  views/
    DashboardView.vue, TransactionsView.vue
    accounts/ auth/ budgets/ calculators/ goals/ investments/ labels/ recurring/ settings/
    dashboard/
      widgets.ts          — Widget registry
      components/         — KPI cards, net-worth hero, the four detail widgets
    insights/
      SpendingInsightsView.vue, InvestmentInsightsView.vue
      components/         — InsightMetricCard, InsightTimeRangeSelector, ChartCardHeader, tables, modals
        charts/           — Chart components (see Data Visualization Rules)
  components/             — Reusable: AppChart, Sidebar, TopBar, CommandPalette, TransactionModal, etc.
  composables/            — useFormatter, useDataManagement (export/import), useFitCount, useShortcuts, etc.
  stores/
    finance.ts            — Primary store: transactions, categories, accounts, investments, filters
    settings.ts           — Theme, privacy mode, region, backup and app preferences
    auth.ts               — Master-password gate state
  commands.ts, shortcuts.ts — Registries for the command palette and keyboard shortcuts
  rules.ts                — Auto-categorization matcher
  types.ts                — Shared TypeScript interfaces
  utils.ts                — Pure helpers: dates, money math, colors, projections
```

## Key Concepts

### Local-First Data
All data lives in a local SQLite file. The app is fully functional offline. Any schema change **must** follow `DATABASE_MIGRATIONS.md`.

### Database Encryption (Master Password)
The SQLite database is encrypted at rest with **SQLCipher** via `better-sqlite3-multiple-ciphers` (a drop-in `better-sqlite3` build — same API). On launch the renderer shows `src/views/auth/MasterPasswordGate.vue` (create on first run, unlock thereafter); the password is sent to Main, which opens the DB with `PRAGMA cipher='sqlcipher'` + `PRAGMA key` (`openDatabase` in `electron/db.ts`) and only **then** runs `initializeDatabase()` and starts the background tasks (`startSession` in `electron/main.ts`). Until unlocked the DB is locked — `getDb()` throws.
- **Password handling:** the master password is held in memory only for the unlocked session (`_passphrase` in `electron/db.ts`, exposed via `getSessionPassword()`); it is **never written to disk**. There is **no recovery** — forgetting it loses the data (surfaced in the create screen's warning).
- **Crypto primitives:** `electron/crypto.ts` — AES-256-GCM + scrypt (`encryptString`/`decryptString`/`createVerifier`/`verifyPassword`), unit-tested in `tests/crypto.test.ts`. Backups and exports store their scrypt cost (2^17, at most 2^20 when reading); files up to v2.1.0 have none and use 2^15. The verifier stays on the old format, because the database next to it can be used to guess the password just as well, and v2.1.0 can then still open the folder. GCM authentication means a wrong password or any tampered byte **throws** on decrypt (never silent corruption).
- **Verifier:** a known value encrypted with the password (`createVerifier`) is stored in the `security.json` sidecar (`electron/security.ts`, the `preferences.ts` pattern). It lets a password be checked without opening the DB. **It is only a quick check: the database decides** (`openWithPassword` in `electron/auth.ts`). Only `SQLITE_NOTADB` means a wrong password (`WrongPasswordError`); anything else, such as a full disk, is a `DatabaseUnavailableError` and must not blame the password. If `security.json` is missing, damaged, or still holds the old password after a crash, the typed password is tried on the database itself and the file is repaired. The gate offers to create a password only when `passwordExists()` is false, so never while an encrypted database exists. Never try an unconfirmed password when there is no database file, because opening creates it.
- **Exports & backups are encrypted** with the master password via `electron/secureExport.ts` (`wrapExport`/`readImport`): a readable JSON envelope `{ onefinance, encrypted, formatVersion, data }` wraps the encrypted payload so import detects it, decrypts, then runs the existing `verifyImportData` (`src/utils.ts`) version check unchanged. **Plaintext files with a `databaseVersion` also import** (such as `test_data.json`). Exports from 1.x don't have one and are refused, because their format was never supported by 2.x. Auto/manual backups (`electron/backup.ts` `runBackup`) are encrypted too.
- **Enabling on existing data:** creating a master password on a pre-existing plaintext DB renames it to `one-finance.pre-encryption.bak` (**never deleted**, `setAsidePlaintextDb`) and starts a fresh encrypted DB. The app can't read the old data afterwards.
- **Change password:** Settings → Change Master Password (`ChangePasswordModal.vue`) → `auth:changePassword` → `rekeyDatabase` (`electron/db.ts`) + new verifier. **Never rekey the live file:** a rekey rewrites every page, and a crash or a full disk halfway can leave a file that no password opens. It is done on a copy (`one-finance.db.rekey`), which is checked with the new password and then replaces the original in one rename. SQLite opens a missing or empty file as a new database, so the copy must exist, and its size is compared right before the swap. A copy left by a crash is removed at the next unlock. The success step offers to **re-encrypt existing backup files** from the old password to the new (`backups:reencrypt` in `electron/main.ts` → `readImport` with old, `wrapExport` with new) so old backups stay usable; OneFinance is single-password (no cross-user/cross-password import). **Delete Database** also clears `security.json` so the next launch starts fresh at the create screen.
- **Auth IPC:** `auth:getStatus` (also returns `rememberPolicy` + `canRemember`) / `auth:create` / `auth:unlock` (both take a `RememberPolicy`) / `auth:tryAutoUnlock` / `auth:setRememberPolicy` / `auth:changePassword` (Main), exposed in `preload.ts`, wrapped by `src/stores/auth.ts`.
- **Remember-password policy (#13):** lets the app stay unlocked across launches without re-typing. A single `rememberPolicy` (`'session'` (default) | `'15m'` | `'1h'` | `'8h'` | `'1d'` | `'1w'`; shared type + `REMEMBER_POLICY_OPTIONS` in `src/types.ts`) is chosen in **Settings → Security** (`auth:setRememberPolicy`, which reuses the in-memory session password — no re-type). When the policy isn't `session`, Main encrypts the password with Electron **`safeStorage`** (OS keychain — macOS Keychain / Windows DPAPI / Linux libsecret) and stores the blob plus an **absolute** `rememberExpiry` in `security.json` (`rememberedKey`/`rememberExpiry`/`rememberPolicy`) — **never plaintext, never in the DB**. Pure window logic (`computeExpiry`/`isRememberValid`/`POLICY_DURATION_MS`) lives in `electron/rememberPolicy.ts`, unit-tested in `tests/rememberPolicy.test.ts`.
  - **`canRemember()` guard (`electron/keychain.ts`):** does a trial encryption and, on Linux, looks at the mark at the start of the result. `v11` (keyring) and `v12` (desktop portal) are safe; `v10` is a key that is the same on every computer. **Never trust `isAsyncEncryptionAvailable()` or `getSelectedStorageBackend()` alone:** without a keyring they still say yes and name a real backend. When unavailable, remembering is disabled and the policy normalizes to `session` — the app never writes a recoverable password to disk; the Settings control shows an "unavailable" note instead.
  - **The keychain is asynchronous** and may wait for the user. The password screen waits for it at most 30 seconds (without an answer, the chosen policy is kept but no key is saved), unlocking doesn't wait at all, and `rememberRequest` (`electron/main.ts`) drops a result that a lock, a password change or a newer choice has overtaken. Never save a remembered key without that check.
  - **Auto-unlock:** on launch the gate calls `auth:tryAutoUnlock` before showing any form; if a still-valid key exists Main decrypts it, **re-verifies it against the verifier** (defense in depth), then opens the database. Any failure falls back to the manual unlock screen. It also clears the stored key, unless only the data file couldn't be opened, as on a full disk. Auto-unlock does **not** extend the window — the absolute expiry only resets when the password is typed (or changed); change-password re-encrypts the remembered key with the new password.
- **Lock on idle + manual lock (#146):** mid-session re-locking. `auth:lock` (Main) calls `lockDatabase()` (clears `_passphrase`, closes the DB so `getDb()` throws again); the 1-minute heartbeat (`startRecurringTransactionsTask`) and the renderer's 30-min investment refresh both no-op while locked (guarded by `isUnlocked()` / `authUnlocked`). **Idle detection is renderer-side** (`src/composables/useIdleLock.ts`): activity listeners reset a timer that fires `auth.lock()` after `autoLockMinutes` of inactivity (`0` = Off; `AUTO_LOCK_OPTIONS` in `src/types.ts`, stored in `app-preferences.json` via `preferences.ts`). **Manual lock**: a "Lock Now" button in Settings → Security and the `Ctrl+Shift+L` shortcut. **OS-initiated**: Main's `powerMonitor` `suspend`/`lock-screen` events lock and push `app-locked` to the renderer (`lock-screen` is macOS/Windows only — on Linux a plain screen-lock has no Electron event, so it relies on `suspend` + idle auto-lock). The gate reappears via `App.vue`'s `watch(auth.isUnlocked)`; re-unlock uses the normal `auth:unlock` flow with **auto-unlock suppressed** (`MasterPasswordGate`'s `allowAutoUnlock=false` after first launch, so a lock isn't instantly undone by the remembered key). Any lock goes through `lockSession()` (Main), which also **clears the remembered key** (`clearRemembered`) so a **restart** requires the password even within a still-valid Stay-Unlocked window; re-typing on unlock re-arms it. `App.vue` splits one-time init (`initializeApp`, gated by `appInitialized`) from per-unlock data refresh (`refreshAfterUnlock`).

### IPC Communication
The Renderer (Vue) never touches the database directly. It calls `window.electronAPI` methods (defined in `preload.ts`), which trigger handlers in `electron/ipc.ts` → `electron/db.ts`.

### Renderer Restrictions
The page can reach all data through `electronAPI`, so nothing but the app may run in it.
- **Content Security Policy** (`vite.config.ts`): only in built versions, so check a change that loads something new with `npm run build`, not only in dev mode. The page can't use `eval`, inline scripts or the network: anything online goes through Main.
- **Navigation and files** (`electron/navigation.ts`): the window can't open another page or a new window, and loads files only from the app's `dist` folder, because the policy alone allows any `file:` address. `openExternal` accepts only `https` links.

### State Management
`src/stores/finance.ts` is the single source of truth. It manages:
- Fetching and caching transactions, categories, summaries
- User actions (add/edit/delete) via IPC, updating local state
- **Category Classification:** `type` is "income", "expense", or "both"
- **Account Classification:**
  - **Liquid** — Cash, Checking, Savings
  - **Liability** — Credit Cards, Loans, Mortgages
  - **Asset** — Non-liquid physical holdings (Property, Vehicles)
  - **Investment** — Financial portfolios with individual holdings
- Global/Year/Period view management
- Transaction filtering: see **Transaction Filters** below

## Development

### Window Constraints
Minimum window size: **1280×720**. Launches maximized by default (`electron/main.ts`). From 2420px wide, `updateZoom` makes everything 10% larger, so a page in a 2560px window is 2327px wide. Check layout changes at 1280×720, 1920×1080 and 2560×1440. The sidebar takes 256px, so Tailwind's window breakpoints fire earlier than the content width suggests. The insights views add their own at 1680px and 2200px, and the dashboard cards use container queries.

### Commands

```bash
npm install        # Install dependencies
npm run dev        # Start Vite dev server + Electron (hot-reload)
npm run build      # Type-check, build Vue, package with Electron Builder
npm run lint       # ESLint
npm run typecheck  # vue-tsc
npm test           # Vitest unit tests (in tests/)
```

### Running the App Safely
The installed app and any locally built package (such as an AppImage) both use the real data folder: `~/.config/OneFinance` on Linux. Dev mode uses a separate `one-finance-dev` folder. To keep a test away from both, give it a throwaway folder:

```bash
XDG_CONFIG_HOME="$(mktemp -d)" npm run dev    # Linux
```

Create any master password, then import `test_data.json` (made-up data) from Settings. Verify UI changes in the running app before closing an issue.

### Database Driver & Packaging
`better-sqlite3-multiple-ciphers` comes prebuilt for every platform and works in Electron and plain Node alike, so nothing is compiled: `.npmrc` turns off all install scripts (npm would otherwise build the driver, which needs Python and a C++ compiler), and `npmRebuild` is `false`. Electron downloads itself the first time it runs. `desktopName` in `package.json` sets both the name of the Linux window and `StartupWMClass` in the menu entry; if they differ, docks show the running app as a second icon. If a new package needs its install script, run it by hand or in the workflows. Each platform section in `electron-builder.json` has its own `files` filter that ships only that platform's binary. The filter must keep `package.json` as a pattern to include, or the whole project folder is packed (`tests/packaging.test.ts`). `tests/database.test.ts` runs the real driver on copies of released files.

### Module Format & Config
The project is **CommonJS** — `package.json` has **no `"type": "module"`**, and the Electron main is bundled to `dist-electron/main.js` as CJS, so adding `"type": "module"` would break the build/runtime. ESM-syntax tool configs are therefore named `.mjs`: `postcss.config.mjs`, `eslint.config.mjs`. `tailwind.config.js` stays `.js` (Tailwind loads it via its own ESM-aware loader).

## Conventions

- **Components:** Vue 3 `<script setup lang="ts">` only.
- **Imports:** Always use the `@` alias (e.g., `@/components/AppChart.vue`). Never relative paths.
- **Styling:** Tailwind utility classes first. PrimeVue for complex UI elements.
- **Theming & Dark Mode:** Tailwind `dark:` variant for custom elements. PrimeVue overridden in `src/style.css` and `src/main.ts` to sync with Tailwind's `.dark` class. Read theme state from `useSettingsStore()`. PrimeVue runs with `cssLayer: false`, so it injects its own `.dark` design-token block at runtime that wins on source order — dark-mode token overrides in `style.css` (e.g. the `--p-select-*` colors) must be scoped to `html.dark` (specificity `0,1,1`) to beat a plain `.dark`.
- **Typography:** The entire UI uses the **native system font** — `tailwind.config.js` sets `fontFamily.sans` to a system stack (`system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", …`) and `src/style.css` applies it via `html { @apply font-sans }`. There is **no bundled or web/CDN UI font** (a prior Inter Google-Fonts `@import` was removed) — keeps the app offline/local-first. The Poppins in the logo/banner is baked into the PNG artwork only, not loaded as a font.
- **App branding (logos):** The sidebar header and Settings "App Info" card show the **banner lockup** PNG `src/assets/onefinance_lockup_{mac|win}_{dark|light}.png`, chosen reactively by platform (`getPlatform()` → `win` vs `mac`/Linux) and theme (`settingsStore.isDark` → `_dark` = white wordmark, `_light` = navy wordmark). The wordmark replaces the old hand-typed "OneFinance" heading. OS window/tray/notification + installer icons use `assets/onefinance_icon_{mac|win}_light.png` (see the Payment-Reminders note re: `APP_ICON`/`electron-builder.json`); Windows icons must be **square** (1024×1024). The artwork of the macOS/Linux icon is 896px in a 1024px canvas (87.5%, like the icons in common Linux themes); without that margin it looks larger than its neighbors in a dock.
- **Toggle switches:** Custom Tailwind switches (`role="switch"` buttons, `h-6 w-11` rounded pill + white knob; in `SettingsView`/`RecurringView`/`RecurringModal`/`PriceAlertModal`). "On" matches the primary-button blue: `bg-primary-500 dark:bg-primary-500/30` (dark "on" = the dropdown's highlighted-option blue, `--p-select-option-selected-focus-background`); "off" = `bg-gray-200 dark:bg-gray-700`.
- **Writing files (Main):** use `writeFileAtomic` (`electron/atomicFile.ts`), never `fs.writeFileSync`, for anything the user would miss. It throws on failure: show that with `reportSaveFailure` (`electron/saveFailure.ts` → `save-failed` → the `ErrorModal` in `App.vue`), and never let it stop the app from locking or unlocking.
- **File dialogs (Main):** always pass a `defaultPath` based on `dialogFolder()` (`electron/main.ts`), or Electron opens them in Downloads every time.
- **Async Operations:** All DB operations are async. Use try/catch in Pinia actions.
- **Modals:** Never use `window.confirm` or `window.alert` — they block the Electron main process loop. Always use `ConfirmationModal.vue` or `ErrorModal.vue`. The confirmation modal supports `showDontAskAgain` for persistent preferences via `localStorage`.
- **DRY:** No duplicated logic, state, or data structures. Derive values from existing state.
- **Date Handling:** Dates are plain local `YYYY-MM-DD` strings. Use the helpers in `src/utils.ts`: `toIsoDateString` (a `Date` → its local day), `getDateRange`, `addDaysIso`, `eachDayIso`, `isoYear`, `formatDayLabel`. Never call `new Date("YYYY-MM-DD")` or `toISOString()` for a local day: both work in UTC, which is a different day in the evening in Toronto. The one exception is `electron/dividendSync.ts`, because Yahoo's days are UTC. Test date code with `TZ=America/Toronto` and `TZ=UTC`.
- **Comments:** Only add a comment when the WHY is non-obvious. No docstrings, no "what" comments.

### Data Visualization Rules

- **Base component:** Always use `src/components/AppChart.vue` as the wrapper. It handles styling, responsiveness, and tooltip formatting.
- **Chart components:** Live in `src/views/insights/components/charts/`. They transform store data into Chart.js format.
- **Privacy Mode:** Read `settingsStore.privacyMode` at the top of chart option `computed` properties. Doughnut/Pie charts bypass tooltip censoring for readability.
- **Interactivity:** Chart clicks (slices, bars) should navigate to Transactions view with filters pre-applied via the store.
- **View files** (e.g., `DashboardView.vue`) only import and place chart components — no chart config or data transformation logic inside views.
- **Dashboard exception:** the net-worth hero (`NetWorthHeroChart.vue`) goes through `AppChart`, but the dashboard's tiny KPI **sparklines** (in `DashboardKpiCard.vue`) and the Spending-widget progress bars are intentionally hand-rolled (inline SVG / CSS), not `AppChart`, to avoid a Chart.js instance per micro-visualization.
- **Pie and doughnut charts:** use `PieWithLegend.vue`, which sizes the chart and its legend to the card and shows the title above the circle. The card puts its dropdown in the top right corner, on the same row. **Other chart cards** use `ChartCardHeader.vue` (left slot, centered title, controls).
- **Sizing:** chart rows share the spare window height (`flex-auto` + a minimum height) instead of a fixed `h-[…]`. Put the chart in `relative flex-1` > `absolute inset-0`, or the canvas stops the card from shrinking again.
- **Heatmap exception:** the insights **Spending Calendar** (`SpendingHeatmapChart.vue`) is a hand-rolled Tailwind grid, not `AppChart` — Chart.js has no calendar-heatmap type (issue #150). See `INSIGHTS_CONTEXT.md` for its details.

## UX & Navigation Patterns

### Layout
- **Sidebar:** Dashboard, Accounts, Investments, Transactions, Schedules, Budgets, Goals, Insights (a group: General + Portfolio), Calculators, Labels, Settings, then the ledger years.
- **TopBar:** Only visible in Transactions view. Cleared on navigation away. Filters: Label (also Uncategorized), Account, Date, Amount, Type.
- **Scrolling:** Main content area is anchored. Individual views manage their own internal scroll. Summary cards/headers stay locked.

### Transaction Filters
- **One source:** `transactionFilter` in the store (`null` = no filter). The TopBar, the chips, charts and other views all change it through `searchTransactions` (replaces it) or `updateTransactionFilter` (changes parts of it), and never keep a copy. Setting it opens the Transactions view (the `isSearching` watcher in `App.vue`).
- **Period:** the sidebar's month or year is a filter too (`periodRange`) and combines with the others. It and a date filter replace each other. It ends when the user leaves the Transactions view, because `transactions` holds only that period and the insights read it.
- **Chips:** `ActiveFilters.vue` shows every active filter with its own ×. A new filter needs a chip, or the user can't see or remove it.
- **Keeping the list current:** call `reloadTransactions()` after anything that changes transactions. It fetches the period and repeats the search. Never add or replace rows by hand.
- **Uncategorized:** `uncategorized: true` finds transactions without a category, except plain transfers, which never have one.

### Dashboard (Widget Overview)
`src/views/DashboardView.vue` is a period-scoped overview; its widgets live in `src/views/dashboard/components/`. Layout (top→bottom): header (title + Customize + period selector + Add) · KPI strip (Income / Expenses / Cash Flow) · net-worth hero · details row (Recent Transactions / Spending / Upcoming Bills / Watchlist). The hero takes about a quarter of the window height (`clamp(12.5rem, 27vh, 24rem)`) and the details row fills the rest, so the whole view fits one screen with no page scroll. The cards show as many rows as fit (`useFitCount`, at least 5 transactions, 6 categories and 3 goals) and scroll inside when the window is small. `RecentTransactionsWidget.vue` uses the `compact` form of `TransactionItem.vue`.
- **Period selector:** reuses `InsightTimeRangeSelector` (given an optional `options` prop) bound to `store.dashboardRange` (+ `dashboardCustomRange` for Custom). It scopes the KPIs and the cash-flow line in the hero; the hero chart always shows the full net-worth history. The Spending widget is **not** scoped by it (always this month).
- **Spending widget** (`SpendingWidget.vue`): a single unified list of the **current month's** top expense categories (deliberately month-fixed, ignoring the period selector, so spend stays comparable to the monthly budgets). Budgeted categories show `spent / limit` and fill against their limit — **red when over**; unbudgeted ones show the amount with a muted share-of-total bar. The header has **View all** (→ Transactions); a row click opens that category's transactions. (Replaced the earlier separate `TopSpendingWidget` + `BudgetProgressWidget`.)
- **Watchlist** (`WatchlistWidget.vue`): one row per symbol, including fully sold ones. The button on a row hides it, and **Show hidden** brings it back. Hidden symbols are kept in `app_meta` (key `hiddenSymbols`), not in `localStorage`, because that isn't encrypted and shouldn't reveal what the user owns. They are part of exports and backups (`ImportData.hiddenSymbols`, optional).
- **Store** (`finance.ts`, kept separate from the sidebar-driven `periodSummary`/`monthlyTrends` so Insights isn't clobbered): `dashboardRange` / `dashboardCustomRange`; `dashboardTransactions` (all txns — drives the KPI + Spending computeds); `dashboardTrends` (rolling, for the KPI sparklines); `quotePreviousCloses` (in-memory previous-close per symbol, captured during `refreshInvestmentPrices` — powers the watchlist day change with **no** extra Yahoo call). `dashboardKpis` computed exposes Income/Expenses/Cash Flow, each with a delta vs the previous equivalent period (`getPreviousDateRange`, clamped **to-date** for `thisMonth`/`thisYear`), plus the current Net Worth. There is deliberately no net-worth delta, because the history can't model market moves within a period; the hero shows the period's cash flow instead. `loadDashboard()` full-loads on mount (getAllTransactions + rolling trends + net-worth trend + holdings); `refreshDashboardData()` lightly refreshes only `dashboardTransactions` after each transaction mutation (the 6 mutation actions + `clearPeriod`).
- **Net-worth hero:** `NetWorthHeroChart.vue` is a gradient area line (via `AppChart`) with right-aligned abbreviated axis labels, sitting behind a typewriter greeting, the Net Worth headline + the period's cash flow, and a one-line privacy-aware insight. A left-side `bg-gradient` wash keeps the text legible over the chart.
- **Click-through (via `App.vue` handlers):** `DashboardView` emits `navigate` / `request-edit-account` / `view-investments(symbol?)` / `view-recurring(id?)`. Spending rows filter Transactions; an account/holding/schedule click navigates and **pre-expands + blinks** the target row. The blink reuses the global `.highlight-blink` class + the `useHighlight` composable (`src/composables/useHighlight.ts`), shared by Accounts / Investments / Schedules.
- **Shared classes** (`src/style.css`): `.btn-view-all` (card-header button), `.fit-card` + `.hide-below-290/340/440` (container queries: icons, limits and account names step aside when the card itself is narrow), `.slim-scroll` (thin scrollbar), `.highlight-blink` (attention blink), `.animate-rise` (hero entrance), `.type-cursor` (typewriter caret). (Earlier Net-Worth-Composition and Accounts-glance widgets were dropped from the dashboard — that breakdown lives on the Accounts page.)
- **Customizable widgets (#148):** a header **Customize** button (`pi-sliders-h`) opens `DashboardCustomizeModal.vue` — per-widget show/hide toggles + up/down reorder for the four detail-row cards, with **Reset to default**, **Cancel** (discards a draft copy), and **Save**. The **widget registry** (`src/views/dashboard/widgets.ts`) is the single source of truth (`DashboardWidgetId`, `label`, `zone: 'top' | 'detail'`; `top` = KPI strip + hero, toggle-only fixed position; `detail` = the reorderable row) used for both rendering and the edit UI. Layout state lives in `useDashboardLayout.ts` (module-singleton refs, `localStorage` key `dashboardLayout`, shape `{ hidden: id[], detailOrder: id[] }`); `normalizeDetailOrder` drops stale ids and appends newly-registered detail widgets so they appear by default. `DashboardView` gates the KPI strip / hero on `isVisible(...)` and renders the detail row by iterating `orderedVisibleDetailIds` (a `v-if`/`v-else-if` switch keeps each widget's distinct props/events + flex sizing); an empty-state hint shows when everything is hidden. Deliberately **scoped to preserve the one-screen layout** — no cross-zone reorder (a full vertical-stack variant was considered and rejected).

### Category Budgets
Monthly spending limit per expense category with current-month progress tracking (`src/views/budgets/`).
- **Schema:** `budgets` table — `id`, `categoryId` (FK, **UNIQUE**, `ON DELETE CASCADE`), `amount REAL`, `period TEXT DEFAULT 'monthly'`. One budget per category. Part of schema 2.0.
- **Backend:** `getBudgets` / `upsertBudget` (INSERT … ON CONFLICT(categoryId) DO UPDATE) / `deleteBudget` in `db.ts` → `ipc.ts` → `preload.ts`.
- **Store:** `budgets` ref + `fetchBudgets`/`saveBudget`/`removeBudget`; **`budgetProgress`** computed joins budgets with the **current calendar month's** spend (reuses `getExpenseBreakdownForRange('thisMonth', dashboardTransactions)` — no extra DB call), sorted by % of limit. `removeCategory` mirrors the cascade locally. `dashboardTransactions` is the shared "all transactions" source; the Budgets view ensures it's loaded via `refreshDashboardData()`.
- **View:** `BudgetsView.vue` — richer summary header (month, spent/limit, remaining, days left, overall pace bar, over-budget count); "Budgeted" cards show progress (over-budget = red ring/tint + red bar) with an edit pencil, and the whole card click-throughs to that category's current-month Transactions (`@navigate-transactions` → App.vue); "No budget set" cards show this-month spend and open `BudgetModal` (which supports a category **picker** in add mode via the header **Add Budget** button, or a locked category when opened from a card).
- **Export/import:** `budgets` serialized in the manual export (`useDataManagement.ts`) + Main backup (`electron/backup.ts`); `ImportData` + `verifyImportData` validate them **only if present** (older 2.0 exports predate the feature); import remaps `categoryId` through the existing category id-map.

### Savings Goals
Target amount + optional date per goal, with progress tracking and a linear on-pace projection (`src/views/goals/`). A **dedicated top-level view** (sidebar `goals`, `pi-flag`, after Budgets) — deliberately **not** merged into Budgets (an earlier tabbed-in-Budgets prototype was dropped as too cramped).
- **Schema:** `savings_goals` table — `id`, `name TEXT`, `targetAmount REAL`, `targetDate TEXT` (nullable ISO), `accountId` (FK → `accounts`, nullable, **`ON DELETE SET NULL`**), `currentAmount REAL` (manual saved amount; **0 for linked goals**), `startingAmount REAL` (baseline saved at creation — anchors the pace projection), `createdDate TEXT`. Part of schema 2.0. The `accounts` table is created before it so the FK resolves.
- **Backend:** `getSavingsGoals` / `upsertSavingsGoal` (id present → UPDATE, else INSERT) / `deleteSavingsGoal` in `db.ts` → `ipc.ts` → `preload.ts`.
- **Progress model:** a goal is either **linked** — `currentSaved` = the linked account's live `balance` (auto-tracks; only **liquid** accounts are offered in the picker, investment/asset/liability excluded) — or **manual** — `currentSaved` = `currentAmount`, bumped via an **Add Funds** quick-add (`ContributeModal`) or edited directly.
- **Projection (pure + unit-tested):** `computeGoalProjection(goal, currentSaved, now)` in `src/utils.ts` (tested in `tests/goals.test.ts`) returns `pct` / `remaining` / `reached` / `requiredMonthly` / `dueWithinMonth` / `onTrack`. **Linear**, not compound (savings targets aren't necessarily invested): required monthly = `remaining / monthsLeft`; measured pace = `(currentSaved − startingAmount) / monthsSinceCreated`; on-track if `currentSaved + pace × monthsLeft ≥ target`. **`dueWithinMonth`** (deadline ≤ 1 month) makes the UI show the flat amount still needed instead of an inflated `$X/mo` rate.
- **Store:** `goals` ref + `fetchGoals`/`saveGoal`/`removeGoal`; **`goalProgress`** computed joins each goal with its linked-account balance + `computeGoalProjection`. Loaded in `initialize`; cleared in `deleteAllDataFromTables`. **`removeAccount`** snapshots the deleted account's balance into `currentAmount` before nulling `accountId` (the DB `SET NULL` alone would silently zero a linked goal's progress). Editing that swaps the linked account re-anchors `startingAmount`.
- **View:** `GoalsView.vue` (summary header: total saved/target, remaining, reached count, overall bar) + budget-styled progress cards (flag icon, progress bar, `saved / target · % · remaining`, projection line, `+`/pencil actions), `GoalModal` (name, target, optional date, tracking source, manual "Saved So Far") and `ContributeModal`.
- **Dashboard:** goals are merged into the **Top Spending** widget (`SpendingWidget.vue`, renamed from "Spending"; its old **Budgets** button was removed) as a compact "Savings Goals" subsection (top 3 to 5 by %, depending on the space, click → Goals view).
- **Export/import:** `goals` serialized in the manual export (`useDataManagement.ts`) + Main backup (`electron/backup.ts`); `ImportData` + `verifyImportData` validate them **only if present**; import remaps `accountId` through the account id-map (drops the link if unmapped).

### Auto-Categorization Rules (#143)
"Title contains / starts with / equals X → category Y" rules that pre-fill the category in the transaction modal.
- **Schema:** `categorization_rules` table — `pattern`, `matchType`, `categoryId` (FK, `ON DELETE CASCADE`), `priority`, `isActive`. Part of schema 2.0.
- **Matching (pure + unit-tested):** `src/rules.ts` (`tests/rules.test.ts`). Case-insensitive; the lowest `priority` wins; empty patterns never match.
- **In the modal:** a suggestion only fills an empty category or replaces its own earlier suggestion. It never overrides a category the user picked.
- **UI:** ordered list in `LabelsView.vue` (reorder and on/off save immediately) + `RuleModal.vue`. Export/import remaps `categoryId`.

### Protected Default Categories & Account Types
The `Other` category (savings-interest fallback) and the core account types `Chequing`/`Savings` (liquid), `Credit Card` (liability), `House` (asset), `Non-Registered`/`Registered` (investment) — **can't be deleted or renamed** (color/icon/type stay editable). Matched **by name** via `PROTECTED_CATEGORY_NAMES` / `PROTECTED_ACCOUNT_TYPE_NAMES` + `isProtectedCategoryName`/`isProtectedAccountTypeName` in `src/types.ts` (no schema flag — the seeded set is fixed). Guards live in `deleteCategory`/`updateCategory`/`deleteAccountTypeById`/`editAccountType` (`db.ts`, name change ignored / delete refused) **and** the Labels UI (delete button hidden + `pi-lock` badge; modal name input disabled).

### Transaction Creation
- **Category Filtering:** Auto-filters by selected type (Income/Expense).
- **Transfers:** Category hidden; "To Account" shown. Can be logged as Expense (debt payments) or Income (investment withdrawals) with an optional category.
- **Asset & Investment Restrictions:** These account types are Transfers-only. No direct Income/Expense transactions.
- **Create Another:** Checkbox to keep modal open after save, clearing only title and amount.

### Asset & Liability Tracking
- **Classification Toggle:** Liquid / Liability / Asset / Investment — consistent color-coding.
- **Classification Lock:** Cannot change after account creation (protects historical data integrity).
- **Liability Balance:** User enters positive number; app stores and calculates as negative. Displayed positive in UI.
- **Color Coding:** Green = Liquid, Blue = Asset, Red = Liability, Yellow = Investment.

### Savings Account Interest
- **Storage:** Three nullable columns on `accounts`: `interestRate REAL` (annual rate as decimal, e.g. `0.04` = 4%), `interestCompounding TEXT` (`'monthly'|'quarterly'|'semi-annually'|'annually'`), `nextInterestDate TEXT` (ISO date of next due period).
- **Processing:** `processSavingsInterest()` in `electron/db.ts` runs on startup (inside `initializeDatabase()`), after every `insertAccount`/`editAccount` call, and in the 1-minute background interval alongside recurring transactions. It emits `savings-interest-processed` to the renderer when transactions are created.
- **Algorithm:** For each account with `interestRate > 0` and `nextInterestDate <= today`, walks forward from `nextInterestDate` one compounding period at a time (catch-up loop). At each period it queries the account balance **as of that date** (`LEFT JOIN transactions WHERE date <= periodDate`) so compounding accumulates correctly across historical backfill. Creates an `income` transaction titled `'Interest'` with category = "Other" (if it exists). Skips periods where `balance ≤ 0` or `interest < $0.01`.
- **Historical backfill:** When first enabling interest on an existing account, the user sets an **Interest Start Date** (defaults to today). `nextInterestDate` is stored as `startDate + one period`. On the next launch/save the catch-up loop backfills all periods up to today.
- **UI:** Interest section appears in the account form for liquid accounts only. Annual rate entered as a percentage (divided by 100 before storage). Start Date field is hidden when editing an account that already has interest configured (preserves existing `nextInterestDate`). The next scheduled date is shown instead.
- **Import/export:** The three fields are serialized naturally with accounts. `insertAccount` defaults all three to `null` via `?? null` so older exports without these fields import cleanly.

### Recurring Transactions
- **Schema:** `recurring_transactions` table — `title`, `amount`, `type`, `categoryId`, `accountId`, `transferAccountId`, `frequency` (`'weekly'|'bi-weekly'|'monthly'|'yearly'`), `startDate`, `nextRunDate` (ISO date), `isActive`, `isExpenseTransfer`, `isIncomeTransfer`, plus three payment-reminder columns: `reminderEnabled BOOLEAN`, `reminderDaysBefore INTEGER` (days before `nextRunDate` to notify; `0` = on the due date), `lastNotifiedDate TEXT` (stores the `nextRunDate` value already notified for).
- **Processing:** `processRecurringTransactions()` in `electron/db.ts` runs inside `startRecurringTransactionsTask()` (1-minute `setInterval` in `electron/main.ts`) and on startup. Returns `true` if any transactions were created. When true, Main emits `recurring-processed` to all windows; the renderer listens and refreshes store data.
- **Background task pattern:** `startRecurringTransactionsTask` is the shared 1-minute heartbeat. Each processor (`processRecurringTransactions`, `processSavingsInterest`, `checkAndRunBackup`) returns a boolean; Main emits an event per processor only when it did work. New background processors should follow this same pattern.
- **Desktop Notifications (Payment Reminders):** A per-schedule reminder fires a native OS notification before a schedule is due. `getDueReminders()` in `electron/db.ts` returns active, reminder-enabled schedules where `today >= nextRunDate - reminderDaysBefore` and `lastNotifiedDate !== nextRunDate`; it stamps `lastNotifiedDate = nextRunDate` so each cycle notifies at most once (re-eligible after `processRecurringTransactions` advances `nextRunDate`). Main's `runReminderCheck()` shows an Electron `Notification` per due schedule and runs **before** `processRecurringTransactions` in the heartbeat (so `reminderDaysBefore = 0` fires before the transaction posts), plus on startup as a catch-up. `app.setAppUserModelId(app.getName())` is set in `whenReady` for Windows toasts; the window, tray, and notifications use `APP_ICON` — Windows → `assets/onefinance_icon_win_light.png`, macOS/Linux → `assets/onefinance_icon_mac_light.png` (square rasterized brand icons) — since `nativeImage` only decodes raster formats (PNG/ICO), not SVG. Resolved from `process.env.APP_ROOT` and packaged via electron-builder `files`. `electron-builder.json` points its `mac`/`win`/`linux` `icon` at these same square PNGs and generates the per-OS installer `.icns`/`.ico` from them. `showNotification` (`electron/main.ts`) logs the `failed` event, because macOS only shows notifications from code-signed apps. The body is locale-aware (`<narrowSymbol amount> due <relative phrase> on <Month D, YYYY>`, e.g. `$200.00 due in 2 weeks on June 28, 2026`); since region/currency live in the renderer, App.vue pushes them to Main via the `reminders:setLocale` IPC on load and whenever they change. To keep the notification symbol **identical to the on-screen UI** (avoiding e.g. `US$12` vs `$12` for the same amount), the renderer sends `settingsStore.formattingLocale` — the single **language-forced `en-<REGION>`** locale (English symbols/labels, regional separators) shared by `useFormatter` and the notification (a raw `resolvedLocale` collapses USD's narrow symbol differently per locale). Main **persists** the locale+currency in `app-preferences.json` (`reminderLocale`/`reminderCurrency`, defaulting to `en-US`/`USD`) so the startup catch-up — which can fire before the renderer reports in — formats the same way as later notifications. Main emits `reminder-notified` (renderer refreshes schedules to sync `lastNotifiedDate`); clicking a notification focuses the window and emits `navigate-reminders` (renderer navigates to the Schedules view). Reminder settings serialize with `recurring_transactions`; `lastNotifiedDate` resets to `null` on import.
- **Background delivery (tray + launch on login):** Because notifications only fire while the process runs, OneFinance can keep a tray-resident background presence. `electron/preferences.ts` owns `app-preferences.json` in `userData` (`{ minimizeToTray, openAtLogin, autoLockMinutes, reminderLocale, reminderCurrency }`, backup-settings pattern), loaded before the renderer. In `electron/main.ts`: a `Tray` (icon + "Open OneFinance"/"Quit" menu) is created on startup; the window's `close` handler hides to tray instead of quitting when `minimizeToTray` is on (an `isQuitting` flag, set by the tray Quit item and `before-quit`, allows real exit); `window-all-closed` is guarded by `minimizeToTray`. `applyOpenAtLogin()` (`electron/autostart.ts`) uses Electron's login-item API on Windows/macOS and writes an XDG `autostart/one-finance.desktop` entry on Linux (the native API is Windows/macOS-only). An AppImage runs from a temporary folder, so the entry holds the path in `APPIMAGE`, and `refreshLinuxEntry()` updates it at startup, because each version has a new file name. IPC: `prefs:get`/`prefs:set` (main.ts). Store: `minimizeToTray`/`openAtLogin` refs in `settings.ts` with a watcher syncing via `saveAppPreferences` after `loadAppPreferences()`. UI: "Keep Running in Tray" + "Start on Login" toggles in the General Preferences card in `SettingsView.vue`. Both default `false` (opt-in). NOTE: native notifications have **no permission prompt on Linux** (libnotify/D-Bus has no per-app permission model; macOS/Windows do gate them), and the notification's **app name** only resolves correctly in packaged builds (dev shows "Electron").
- **UI:** `src/views/recurring/RecurringView.vue` — lists all recurring transactions, allows create/edit/delete/toggle-active; active schedules with a reminder show a `pi-bell` indicator. `RecurringModal.vue` has a Payment Reminder toggle + "Remind me N days before" input.

### Automated Backups
- **Settings file:** `backup-settings.json` in `app.getPath('userData')` — owned by the Main process (not SQLite, not localStorage). Loaded before the renderer exists so the background timer works on startup.
- **Schema:** `{ enabled, folder, frequency: 'daily'|'weekly', lastBackupDate, hasSeenBackupPrompt }` — managed by `electron/backup.ts` (`loadSettings`/`saveSettings`).
- **File naming:** `one-finance-auto-YYYY-MM-DD_HH-MM-SS.json` and `one-finance-manual-YYYY-MM-DD_HH-MM-SS.json`. Always local time (never UTC) to avoid off-by-one-day bugs at night.
- **Auto rotation:** Keep max 5 auto backup files. The oldest are deleted only after the new one is written. Files are sorted lexicographically (= chronological given the timestamp format).
- **Manual backups:** If a manual backup already exists in the folder, the user is asked to override (the latest manual one is deleted after the new one is written) or keep both. X on that modal cancels without backing up. Second-precision in filename prevents same-minute collisions.
- **Scheduling:** Not clock-based. `checkAndRunBackup()` in `electron/backup.ts` fires on app startup and inside the existing 1-minute recurring-transaction interval (`startRecurringTransactionsTask` in `electron/main.ts`). Daily: fires if `lastBackupDate < today`. Weekly: fires if `diffMs ≥ 7 days`.
- **Silent backup event:** When an auto backup fires, Main emits `silent-backup-complete` to all renderer windows. `App.vue` listens and calls `settingsStore.refreshLastBackupDate()` to update the displayed last-backup date.
- **First-run prompt:** On first launch (`!hasSeenBackupPrompt`), `App.vue` sets the flag then opens `BackupSetupModal.vue` before any navigation. User can choose a folder (enables immediately) or dismiss. The flag is persisted so the modal never shows again.
- **IPC surface:** `backup:getSettings`, `backup:saveSettings`, `backup:runNow`, `backup:getLatestManualBackup` (via `electron/ipc.ts`); `backup:selectFolder` (native folder picker, via `electron/main.ts`). All exposed on `window.electronAPI` via `electron/preload.ts`.
- **Store:** `src/stores/settings.ts` holds reactive refs (`backupEnabled`, `backupFolder`, `backupFrequency`, `lastBackupDate`, `hasSeenBackupPrompt`). A watcher syncs the first four to `saveBackupSettings` only after `loadBackupSettings()` has completed (`_backupSettingsLoaded` flag prevents premature writes).
- **UI:** A subsection within the Data Management card in `SettingsView.vue` — toggle + Backup Now button, folder picker, frequency selector (three equal-height tiles). Amber warning shown when enabled but no folder is set. Last backup date displayed beside Backup Now.
- **Privacy:** `AppChart` accepts a `disablePrivacy?: boolean` prop (default `false`). Calculator charts pass `:disable-privacy="true"` — privacy blur is intentionally excluded from calculators since users enter hypothetical data.

### Investment Portfolio Management
- **Holdings:** Tracks quantity and trade history per holding (stocks, ETFs, crypto). `investmentHoldings` in the store always holds **every** account's holdings, because balances, price refreshes and exports read it. Filter where you show it, never when loading it.
- **Market Data:** `yahoo-finance2` fetches real-time quotes in the Main process. Refreshed on startup and every 30 min. All read calls (`search`, `quote`, `quoteSummary`, `chart`) pass `{ validateResult: false }` so Yahoo schema drift degrades gracefully (returns raw data) instead of throwing `FailedYahooValidationError` and breaking search/quotes; the result is cast to `any`.
- **Historical prices use `chart()`, not the deprecated `historical()`** (`getHistoricalPrices` in `electron/finance.ts`): `historical()` throws `"Historical returned a result with SOME (but not all) null values"` on partial-null rows — e.g. the in-progress current-day candle whose `close` isn't finalized yet — whereas `chart()` returns the raw `quotes`, so we filter `close == null` (and dateless) rows out ourselves. Same `{ date, close }[]` shape; on error it returns `[]`. Each close is filed under the day **on its own exchange** (`exchangeDayFormatter`): Yahoo stamps daily FX candles at London midnight, which in summer is 23:00 UTC the evening before, so the UTC day would put every summer rate a day early. All of `finance.ts` is unit-tested in `tests/finance.test.ts`, which mocks `yahoo-finance2` (via `vi.hoisted` + `vi.mock`) so the tests are fully offline and make no network calls.
- **Symbol Search:** `searchSymbols` (`electron/finance.ts`) filters results to **investable quote types only** (`EQUITY`, `ETF`, `MUTUALFUND`, `CRYPTOCURRENCY`) — indices (`^GSPE`), currencies, futures, etc. are excluded so they can't be added as holdings (the Add Holding modal only submits a symbol picked from search results).
- **Data Backfill:** On refresh, the store recalculates each account's history from its last recorded day and saves one snapshot per local day into `investment_history`. `refreshInvestmentPrices({ backfillFrom })` goes back further for given accounts, and `{ rebuildHistory: true }` redoes everything. Prices are fetched from 7 days before the window, so a window that starts on a closed market still has a prior close to use. An import does not refresh prices, so its history fills in at the next refresh or restart.
- **Reverse-Engineered Historical Cash:** Calculated by walking backwards through `getAllTransactions` from current state.
- **Offline Cache:** `lastPrice` and `lastUpdated` persisted per holding in DB.
- **Uninvested Cash:** Total Balance minus current market value of holdings. Adjustable via modal; saved to `investment_adjustments` (not global transactions). A new adjustment is dated today; an import keeps each one's original date (the optional `date` of `adjustAccountCash`). Trades saved with "don't affect cash" write an offsetting adjustment, marked with a `TRADE_OFFSET_NOTES` note and dated today rather than on the trade date.
- **Activity History:** Asset-level trades, unified account-level timeline, and dedicated cash flow ledger.
- **Performance Benchmarking:** Modified Dietz Method for Period Return and Net Value Change. Excludes cash flow distortion.
- **Deterministic Colors:** Via string hashing in `utils.ts` — consistent across all views.
- **Price-Change Alerts:** Per-holding desktop notifications when a holding gains/loses ≥ a set percent over **daily / weekly / monthly** timeframes (independent thresholds; fire on gain or loss). Nine columns on `investment_holdings`: `alertDailyPct`/`alertWeeklyPct`/`alertMonthlyPct` (null = off), cached `refClose1w`/`refClose1m`/`refDate`, and `alertDailyNotified`/`alertWeeklyNotified`/`alertMonthlyNotified` (per-day spam guard). **API-frugal** (see Yahoo usage rules): the daily reference is the live quote's `previousClose` (now exposed by `getQuotes`/`getQuote` in `finance.ts` — no extra call); weekly/monthly come from a **single ~35-day `getHistoricalPrices` fetch per symbol, at most once per day** (cached in `refClose*`/`refDate`). Evaluation piggybacks on the renderer-driven `refreshInvestmentPrices()` (`src/stores/finance.ts`, every 30 min, runs in tray) and runs **every day including weekends** so 24/7 markets (crypto) are covered; closed markets (stocks) self-suppress since a static price yields ~0% change. Each crossing queues `{symbol,timeframe,pct,fromPrice,toPrice}`; the store calls `notifications:showPriceAlerts` and Main shows one native `Notification` per symbol+timeframe (click → `navigate-investments` → Investments view). UI: a `pi-bell` button per holding row (blue when alerts are set) in `PortfolioView.vue` opens `PriceAlertModal.vue` (toggle + % per timeframe). On import, thresholds carry over but `refClose*`/`refDate`/`*Notified` reset to null.
- **Multi-Currency Holdings (#152):** each holding stores its native quote `currency` (nullable column on `investment_holdings`; populated at Add-Holding and on every price refresh — null = unknown, treated as user currency). **FX rates are frugal:** `fxPairSymbol`/`getFxRates` in `electron/finance.ts` (unit-tested) reuse `getQuotes` on Yahoo FX symbols (`USDCAD=X`) — one batch call for the distinct pairs, riding the 30-min `refreshInvestmentPrices()` cycle, cached in `localStorage` (`fxRatesCache`) so offline startup still converts. **Conversion is store-level** (`src/stores/finance.ts`): `fxRateFor`/`convertToUserCurrency`/`holdingMarketValue`/`holdingFxMissing` are the single entry points — account balances, uninvested cash, insight charts/modals, and the history backfill all go through them; **never compute `quantity * lastPrice` raw**. `getNetWorthTrend` (Main) takes the renderer's `userFxRateMap()` over IPC so the hero trend matches converted balances. Missing rate → 1:1 fallback + amber `*` flag. A **user-currency change** triggers `refreshInvestmentPrices({ rebuildHistory: true })` (App.vue watch) so `investment_history` re-denominates (stored values are user-currency at the current rate — no historical FX, accepted trade-off). UI shows the **native price** with a small currency-code suffix (`formatCurrencyIn(amount, currency?)` + `isForeignCurrency` in `useFormatter`; the locale's own disambiguation prefix — e.g. `US$` under `en-CA`, ICU-dependent — is stripped since the suffix already marks it) and the **converted market value** (native amount in the tooltip).
- **Trade-date FX for cost basis (#172):** each trade row (`investment_transactions`) stores its native `currency` + a captured trade-date `fxRate` (trade currency → user currency; null/null = legacy user-currency row, rate 1), so book value / gain-loss include the currency move since purchase (broker/ACB semantics). **Average Cost displays in the holding's native currency** (parallel un-converted book-value walk in `MarketVsBookList`) so it compares directly against the native closing price. **Price *and* fees are native** and convert together — the whole trade is `(qty × price ± fees) × fxRate`. Capture happens **once at creation** (`addInvestmentTransaction` in the store: caller-passed currency (AddHoldingModal sends its fresh quote currency) else the holding's; rate 1 if same as user currency; **today-dated trades use the live cached rate — no Yahoo call**; else `getHistoricalFxRate` → fallback live cached rate) via `getHistoricalFxRates(from, to, dates)` in `electron/finance.ts` (**one `chart()` call spanning all dates**, close-on-or-before for weekends/holidays via the shared `closeOnOrBefore` in `src/utils.ts`, 0-value candles rejected; unit-tested). The signed cash impact is the pure `tradeCashImpact(tx)` in `src/utils.ts` (unit-tested `tests/trades.test.ts`) — used by `fetchAccounts`, the history-backfill `pastCash` walk, `HistoricalHoldingsModal`, and the modals' "don't affect cash" offsets (which use the **returned row's** captured rate); the SQL sites (`getNetWorthTrend` cash flow + fees, the three `amount` queries via the shared `tradeAmountSql()` fragment) multiply by `COALESCE(fxRate, 1)`. **Never sum `qty × price` raw.** **Self-healing rates:** `app_meta.tradeFxTarget` (key/value `app_meta` table) records which user currency the stored rates target; `investments:recomputeTradeFx(currency, force?)` runs at the top of every `refreshInvestmentPrices()` (zero Yahoo calls when healthy) — full re-derive when the target mismatches (currency change, incl. one that failed offline) or `force` (**after every import**, since imported rates target the exporter-time currency), else it only heals null-`fxRate` rows (offline creation). The marker only advances when every candidate row resolved, so failures retry next cycle; one historical fetch per distinct trade currency; legacy null-currency rows always stay rate 1. Trade entry shows native price/fee inputs (`AmountInput`'s `currency` prop) + a converted cash-impact preview (live-rate estimate; the persisted rate is the trade-date one); `MarketVsBookList`'s native Average Cost falls back to the converted average when a holding mixes trade currencies (legacy + native rows). Export/import round-trips `currency`/`fxRate` (import saves the rows directly, without a new capture), then the forced recompute re-targets them. Shares the FX-at-date helper with #149 (dividends pay in native currency).
- **Dividend / investment income (#149):** per-holding dividend income, captured **auto** or **manual**. **Schema:** `investment_dividends` table (`holdingId`, `date`, `amount`, `perShare` nullable, `currency`/`fxRate` nullable — same native-amount + pay-date-rate convention as trades, `source` `'auto'|'manual'`) + a `divSyncedThrough` column on `investment_holdings` (once-per-day sync marker). Part of schema 2.0. **Auto-capture** (`syncDividends` in `electron/dividendSync.ts`, called at the top of `refreshInvestmentPrices()` after the trade-FX heal): `getDividendEvents(symbol, since, today)` in `electron/finance.ts` surfaces Yahoo `chart()` dividend events (one call **per symbol per day**, guarded by `divSyncedThrough`; sold-out holdings stop syncing once the marker passes their last trade; **throws** on fetch failure so a bad run doesn't advance the marker). Each event is sized by `sharesHeldOn(trades, exDate)` (pure, `src/utils.ts`), deduped on `(holdingId, date)`, and its pay-date FX resolved in one `getHistoricalFxRates` batch per currency. `divSyncedThrough` is **inclusive** — the sync skips `ev.date <= divSyncedThrough` (never-synced holdings fall back to `< firstTradeDate`) so a user-deleted boundary-date row isn't resurrected. It only ever advances to the **last finished UTC day** (yesterday): Yahoo lists an ex-date once the market opens, so marking today as synced would skip that dividend for good (v2.0.0 did this when the app was opened daily). **"Check dividends"** in the Investments header (`findMissedDividends` → `MissedDividendsModal.vue`) scans each holding's whole ownership period for events with no record. It saves nothing by itself: nothing is ticked at first, and rows that a manual dividend or a cash adjustment may already cover are flagged. The ticked rows go through `addMissedDividends`, which also recalculates history from the earliest one. One Yahoo call per symbol, so it runs only on request. **Manual** add/**edit**/delete via `DividendModal.vue` (opened from the holding's Activity History; per-share convenience fill from shares-held, auto-fill suppressed during edit hydration so it can't clobber a stored total). Store: `investmentDividends` ref, `addInvestmentDividend`/`editInvestmentDividend`/`removeInvestmentDividend`, `captureDividendFx` (shared FX-stamp mirroring the trade path — rate 1 if native==user, live for today, else `getHistoricalFxRate`), `holdingDividendTotal`/`accountDividendTotal`/`totalDividends`. **Cash:** `dividendCashImpact(d)` (pure, unit-tested `tests/trades.test.ts`) + the `dividendAmountSql()` SQL fragment credit uninvested cash on the pay date everywhere trades/adjustments are summed (`fetchAccounts`, the history-backfill `currentTrueCash`/`pastCash` walk, `HistoricalHoldingsModal`, `getNetWorthTrend`). **Never sum `amount` raw — always via `dividendCashImpact`/`dividendAmountSql`.** Because Modified Dietz (`InvestmentInsightsView`) only nets **external transfers** as contributions, dividend cash automatically counts as **return**, not contribution. Activity queries (`getHoldingActivity` for the per-holding ledger, `getCombinedInvestmentHistory`/`getAllCombinedInvestmentHistory`/`getCombinedCashHistory`) union a `'dividend'` recordType (violet chip in `TradeHistoryModal`). The first sync **backfills full ownership history** and re-extends `investment_history` (the store widens the backfill window to `syncDividends`'s returned earliest date per account). **FX self-heal:** `recomputeTradeFx` heals dividend rows alongside trades under the same `app_meta.tradeFxTarget` marker (advances only when both fully resolve). Export/import round-trips `dividends` (validated only-if-present for older 2.0 exports; import remaps `holdingId`, carries `divSyncedThrough`, then the forced recompute re-targets rates). **No DRIP modeling** — a reinvestment is the dividend + a normal buy. Dividends are gross (Yahoo doesn't report withholding); delete the auto row + enter net manually if needed. Pence quotes are normalized at the boundary — see #175 below.
- **GBp/pence normalization (#175):** London Stock Exchange instruments quote in **pence** with a native currency of `GBp` (occasionally `GBX`), which the #152/#172/#149 FX paths would otherwise treat as `GBP` and inflate every converted value (market value, cost basis, dividends) **100×**. Normalized **once at the Yahoo boundary** in `electron/finance.ts` via shared `isPenceCurrency`/`fromPence`/`toMajorCurrency` helpers: `getQuote`/`getQuotes` divide `price`+`previousClose` and relabel `currency` → `GBP`; `getHistoricalPrices`/`getDividendEvents` gate on the chart `meta.currency` (so whole-currency FX pairs like `GBPUSD=X` — which `getHistoricalFxRates` reuses `getHistoricalPrices` for — are **untouched**). Because the boundary emits `GBP` + whole pounds, all downstream storage/pairing/conversion is unchanged and needs no pence-awareness. A holding stored as `GBp` before the fix re-labels to `GBP` on the next price refresh; existing pence **trade/dividend** rows don't self-heal (a stored pence value is indistinguishable from a normalized one) — delete + re-add, or re-import. Unit-tested in `tests/finance.test.ts`.

### Bulk Transaction Actions
- Multi-select via checkboxes. Floating "Bulk Actions" toolbar appears when selection is active.
- Bulk delete, bulk category reassign, bulk account reassign.
- Maps to optimized `WHERE id IN (...)` queries in `electron/db.ts`.

### Financial Calculators Dashboard (`src/views/calculators/`)
- Purely client-side. No database writes.
- **Navigation persistence:** `CalculatorsView` is rendered with `v-show` (not `v-if`) in `App.vue` so the component instance stays mounted and all input refs survive navigation between views.
- **Blank on startup:** All inputs default to `null`. Results column shows a placeholder until the user clicks Calculate (`hasCalculated` ref gates the results section).
- **Calculate button pattern:** `chartKey = ref(0)` is incremented on every Calculate click, forcing `AppChart` to fully remount with fresh data and trigger animations.
- **Scale snapshot:** `calculatedScale` ref is set to `xAxisScale.value` at Calculate time. All computeds (`milestonePointRadii`, `chartOptions`) read from `calculatedScale`, not `xAxisScale`, so toggling the scale dropdown doesn't update the chart until Calculate is clicked again.
- **Validation:** `onCalculate` validates all inputs before calling `calculate()` and shows errors via `ErrorModal`. Required: principal > 0 (loan), at least one of principal/contribution (compound interest), time period > 0. Blocked: any negative numeric field.
- **Collapsible sections:** All three calculators use `isExpanded = ref(true)`. The header row is a clickable toggle (`@click="isExpanded = !isExpanded"`) with a `pi-chevron-down/right` icon. The entire content block is wrapped in `v-show="isExpanded"`. Collapse state persists within the session because the components stay mounted via `v-show` in `App.vue`.
- **Compound Interest:** Smoothed area chart (Real Value / Contributions / Future Value). Duration field is raw period count — months when scale is 'months', years when 'years' (no ×12 conversion on toggle). Slider max adjusts dynamically (100 years / 600 months).
- **Loan & Mortgage Amortization:** Base vs accelerated amortization curves, inflation-adjusted balance. `AmortizationResult` stores `hasCustomPayment`, `actualPayment`, and `xScale` (snapshot) so chart computeds don't react to live input changes. Same period interpretation and slider max logic as compound interest.
- **Debt Payoff Planner:** Dynamic debt list (add/remove rows). Compares avalanche (highest-rate-first) vs snowball (smallest-balance-first) strategies using a fixed monthly budget (all minimums + extra payment). When a debt is paid off, its freed minimum cascades to the next target automatically — no explicit tracking needed.
  - **Input snapshots:** `calculate()` copies everything the results need into `payoffResult`. The `strategyBreakdown` computed reads only that, not the live `debts`/`extraPayment` refs, so the explanation card doesn't react to keystrokes between calculations.
  - **Equal or not:** `isSamePayoff` (`src/utils.ts`) compares the results. Never decide it by the first debt each strategy targets, because they can start with the same one and then diverge, even without an extra payment.
  - **Live scale toggle:** `displayScale` ref drives months↔years subsampling (every 12th data point) directly on the chart computed — no re-calculation or `calculatedScale` snapshot needed, since the simulation data is always monthly.
  - **Chart height:** Pass an explicit pixel height (e.g., `height="280px"`) to both the AppChart wrapper div and the `height` prop. `height="100%"` does NOT work when the parent only has `min-height` (no definite height), which is the case when `lg:items-start` is used on the outer grid.
  - **Layout:** Outer grid uses `lg:grid-cols-4 lg:items-start`. `items-start` prevents the input card from stretching to match the taller results column. The left side wraps the input card + post-calculate explanation card in a `flex flex-col gap-4` container at `lg:col-span-2`.

### Localization & Region Settings
- Single region dropdown in Settings sets date format, number separators, and currency symbol.
- Month names and UI labels remain in English.
- Narrow currency symbols only (e.g., `$10.00` not `US$10.00`).

### Built-in Calculator (Inline)
- Amount inputs support math expressions (`10 + 5 * 2`).
- Evaluated on blur or Enter by the small parser in `src/calculate.ts`. An invalid sum goes back to the last valid amount.
- Currency symbol prefix updates dynamically per selected region.

### Command Palette (#147)
`Ctrl+K` (or `Cmd+K`) toggles a searchable overlay for quick navigation + actions (`src/components/CommandPalette.vue`, a hand-rolled `Teleport` modal matching the app's other custom modals — no PrimeVue dep). Commands come from a single registry (`src/commands.ts`: `Command` = `id`/`label`/`section` (`'Navigation' | 'Actions'`)/`icon`/optional `keywords`/`perform(ctx)`). `App.vue` builds the `CommandContext` (`navigate`→`navigateTo`, `newTransaction`, `togglePrivacy`, `lock`) and runs the chosen command. Covers all 12 nav views + New Transaction / Toggle Privacy / Lock. Fuzzy filter (substring rank + subsequence fallback); ↑/↓ + Enter to run, Esc/backdrop to close; selection snaps to the top match on each keystroke; section headers show only on the unfiltered list (a query reorders by score, so sections would interleave). The palette's per-command shortcut hint is derived from the shared shortcut registry (see below) via `useShortcuts().partsForCommand(cmd.id)` — OS-aware and reflecting any custom remap, no longer hardcoded on the command.

### Keyboard Shortcuts (#151)
**Single source of truth** is `src/shortcuts.ts` — a `SHORTCUTS: ShortcutDef[]` registry (`id`, `description`, `defaultCombo`, optional `commandId` linking to `src/commands.ts`) consumed by all three former copies: the keydown handler (`App.vue`), the palette hints (`CommandPalette.vue`), and the Settings → Keyboard Shortcuts remap UI (`SettingsView.vue`). A `ShortcutCombo` is `{ key, mod, shift, alt }` where **`mod` = Cmd on macOS, Ctrl on Windows/Linux**. The file also holds the pure, unit-tested helpers (`comboFromEvent`/`eventMatchesCombo`/`comboToParts`/`serializeCombo`/`parseCombo`/`combosEqual`, tested in `tests/shortcuts.test.ts`).
- **Composable** `src/composables/useShortcuts.ts` (module-singleton, mirrors `useDashboardLayout`): merges defaults with custom overrides persisted in `localStorage` (key `keyboardShortcuts`, stores only overrides as serialized combos). Resolves `isMac` once via `getPlatform()`. Exposes `bindings` (effective combos), `partsFor`/`partsForCommand` (OS-aware chip labels), `matchEvent(e)→ShortcutId|null`, `findConflict`, `setBinding`/`resetBinding`/`resetAll`.
- **Handler:** `App.vue`'s `handleKeydown` is now `const id = matchEvent(e); if (id) { preventDefault; runShortcut(id) }` — **exact** modifier matching (so `Ctrl+A` and `Ctrl+Shift+A` stay distinct; unbound combos like plain `Ctrl+C` fall through to the browser). `command-palette` toggles the palette; everything else runs its linked command's `perform`. While the palette is open only `command-palette` gets through (no double-fire).
- **OS-aware:** labels render `⌘`/`⌥`/`⇧` on macOS vs `Ctrl`/`Alt`/`Shift` elsewhere; binding uses `metaKey` on macOS, `ctrlKey` otherwise.
- **Remapping UI** (Settings → Keyboard Shortcuts): per-row edit captures the next keypress (capture-phase listener + `stopImmediatePropagation` so the global handler doesn't also fire; requires the accelerator + a non-modifier key; `Esc` cancels), with **conflict detection** (`findConflict` → inline "already used by X", refuse — no silent overwrite), per-row **reset** (enabled only when customized), and **Reset all** (via `ConfirmationModal`). The key chips **are** the edit button (VS Code style: click to record, no pencil); the reset ↺ sits in a fixed-width slot **left** of the chips (chips stay flush-right, aligned with "Reset all"), fading in on row-hover only when customized. The Transactions-only `/` focus-search is **not** in the registry (context-scoped to `TopBar.vue`); it's shown as a static hint.
- **Reset can't silently shadow:** `setBinding` refuses conflicts, but `reset` doesn't check — a restored default could reclaim a combo another shortcut was custom-bound to, which `matchEvent` (first-match by registry order) would then shadow. `pruneResetConflicts` (pure, unit-tested in `src/shortcuts.ts`) drops any override colliding with the restored default on reset (defaults never collide, so the cleared shortcut falls back to a distinct binding). **Known edge (left as-is):** a binding on the literal `+` key doesn't survive `serializeCombo`/`parseCombo` (the `+` separator collides) — reverts to default on reload.

Defaults (labels shown Windows/Linux-style; macOS substitutes `⌘`/`⇧`):

| Shortcut | Action |
|---|---|
| `Ctrl+K` | Command Palette (toggle) |
| `Ctrl+N` | New Transaction modal |
| `Ctrl+D` | Dashboard |
| `Ctrl+T` | Transactions |
| `Ctrl+S` | Schedules |
| `Ctrl+B` | Budgets |
| `Ctrl+G` | Goals |
| `Ctrl+I` | General Insights |
| `Ctrl+P` | Portfolio Insights |
| `Ctrl+Shift+C` | Calculators |
| `Ctrl+L` | Labels |
| `Ctrl+Shift+A` | Accounts |
| `Ctrl+Shift+I` | Investments |
| `Ctrl+Shift+S` | Settings |
| `Ctrl+Shift+P` | Privacy Mode toggle |
| `Ctrl+Shift+L` | Lock OneFinance |
| `/` | Focus Search (Transactions only; disabled when in input fields) |

### Sidebar Context Menu
- Right-click a year: "View Year Details" (navigate to filtered Transactions) or delete the year.
