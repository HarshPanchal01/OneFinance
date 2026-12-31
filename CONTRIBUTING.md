# Contributing to OneFinance

Thank you for your interest in contributing to OneFinance! This document covers the architecture, conventions, and workflow you'll need.

## Tech Stack

- **Frontend:** Vue 3 (`<script setup>`), TypeScript, PrimeVue, Tailwind CSS
- **State Management:** Pinia
- **Charts:** Chart.js (via PrimeVue Chart)
- **Desktop Runtime:** Electron (Main process in TypeScript)
- **Database:** SQLite encrypted with SQLCipher (`better-sqlite3-multiple-ciphers`)
- **Build Tooling:** Vite, Electron Builder · **Tests:** Vitest

## Architecture

### The one rule that matters most

**The renderer never touches the database, filesystem, or network directly.** All privileged work happens in the Electron main process. The flow is always:

```
Vue component → Pinia store → window.electronAPI (preload.ts) → ipc.ts → db.ts / finance.ts / backup.ts
```

New backend capability = a handler in `electron/ipc.ts` (or `main.ts` for window/OS concerns), exposed in `electron/preload.ts`, wrapped by a Pinia store action.

### Main process (`electron/`)

| File | Responsibility |
|---|---|
| `main.ts` | App entry: window/tray lifecycle, background heartbeat, notifications, auth/lock orchestration |
| `preload.ts` | The only bridge — exposes `window.electronAPI` to the renderer |
| `ipc.ts` | IPC handlers (Renderer ↔ Main) |
| `db.ts` | All SQLite access, schema init, recurring/interest processors |
| `migration.ts` | Sequential DB migration system (see below) |
| `crypto.ts` | AES-256-GCM + scrypt primitives for exports/verifier |
| `auth.ts` | Decides whether a password opens the database |
| `security.ts` | `security.json` sidecar (password verifier, remembered key) |
| `rememberPolicy.ts` | Stay-unlocked expiry logic (pure, unit-tested) |
| `secureExport.ts` | Encrypted export/import envelope |
| `atomicFile.ts`, `saveFailure.ts` | Writing files in one step, and telling the user when that fails |
| `backup.ts` | Automated backup scheduling, rotation, settings |
| `finance.ts` | Yahoo Finance quotes, price history, FX rates, dividends (all calls batched/cached — keep API usage frugal) |
| `dividendSync.ts` | Dividend auto-capture and the scan for missed dividends |
| `preferences.ts` | `app-preferences.json` (tray, login, auto-lock, locale) |
| `autostart.ts` | Start on Login |

### Renderer (`src/`)

| Path | Responsibility |
|---|---|
| `views/` | Page-level components (dashboard, transactions, budgets, goals, investments, insights, calculators, settings, …) |
| `components/` | Reusable UI (`AppChart.vue`, modals, sidebar, command palette) |
| `stores/finance.ts` | Primary store: transactions, accounts, categories, budgets, goals, investments |
| `stores/settings.ts` | Theme, privacy mode, region/locale, backup + app preferences |
| `stores/auth.ts` | Master-password gate state (lock/unlock) |
| `composables/` | Shared logic (`useShortcuts`, `useIdleLock`, `useDashboardLayout`, …) |
| `commands.ts` / `shortcuts.ts` | Single registries for the command palette and keyboard shortcuts |
| `rules.ts` | Pure auto-categorization matcher |
| `types.ts` / `utils.ts` | Shared interfaces and helpers (dates, colors, money math) |

## Prerequisites

- **Node.js** v24+
- **npm** v11+

## Getting Started

```bash
# fork, then:
git clone https://github.com/<your-username>/OneFinance.git
cd OneFinance
npm install
npm run dev   # Vite dev server + Electron with hot-reload
```

Dev mode keeps its data in its own `one-finance-dev` folder, separate from the installed app. Create any master password, then import `test_data.json` (made-up data) from Settings to have something to work with. A locally built package uses the same folder as the installed app, so back up your data before running one.

More detail on each feature is in [CLAUDE.md](CLAUDE.md), on the insights views in [INSIGHTS_CONTEXT.md](INSIGHTS_CONTEXT.md), and on upcoming releases in [ROADMAP.md](ROADMAP.md).

## Available Scripts

| Command | Description |
|---|---|
| `npm run dev` | Development mode with hot-reload |
| `npm run typecheck` | `vue-tsc --noEmit` |
| `npm run lint` | ESLint with auto-fix |
| `npm run lint:check` | ESLint check-only (what CI runs) |
| `npm test` | Vitest unit tests (`tests/`) |
| `npm run build` | Type-check + build + package |

## Database Changes

Schema changes must go through the **sequential migration system** in `electron/migration.ts` — never alter a table ad hoc. A schema change means adding a numbered migration step (so existing users' databases upgrade in order) *and* updating `initializeDatabase()` in `electron/db.ts` (so fresh databases are created in the final shape). Any feature that adds persisted data must also round-trip through the encrypted export/import (`src/composables/useDataManagement.ts` + `electron/backup.ts`), tolerating older exports where the data is absent. Read [DATABASE_MIGRATIONS.md](DATABASE_MIGRATIONS.md) first: it has the full steps and the pitfalls.

## Coding Conventions

- **Components:** Vue 3 `<script setup lang="ts">` only.
- **Imports:** Always the `@` alias (`@/components/...`) — never relative paths.
- **Styling:** Tailwind utility classes first; PrimeVue for complex widgets. Support dark mode (`dark:` variant) in anything you touch.
- **Modals:** Never `window.confirm`/`window.alert` (they block the main process loop) — use `ConfirmationModal.vue` / `ErrorModal.vue`.
- **Dates:** Use the helpers in `src/utils.ts` (`toIsoDateString`, `getDateRange`, `addDaysIso`, …). Never use `new Date("YYYY-MM-DD")` or `toISOString()` for a local day: both work in UTC and can give the wrong day.
- **Charts:** Always wrap `src/components/AppChart.vue`; chart data transformation lives in chart components, not views. Use `PieWithLegend.vue` for pies and doughnuts.
- **Layout:** Check changes at 1280×720 (the minimum), 1920×1080 and 2560×1440.
- **Async:** All DB operations are async; wrap store actions in try/catch.
- **External APIs:** Keep Yahoo Finance usage frugal — batch quotes, cache historical data once per day, no per-row calls.
- **Comments:** Only when the *why* is non-obvious. No docstrings, no "what" comments.
- **DRY:** Derive from existing state; no duplicated logic or data structures.

## Branch & PR Workflow

1. Active development targets the current **release branch** (`release/X.Y.Z`; see [ROADMAP.md](ROADMAP.md) for which one), not `main` — `main` tracks the latest published release. Branch off the release branch:
   ```bash
   git checkout release/X.Y.Z
   git checkout -b 123-short-issue-title
   ```
   Branch names follow `<issue-number>-<kebab-summary>`.
2. Make your changes; keep commits focused.
3. Before pushing, make sure the CI gate passes locally:
   ```bash
   npm run typecheck && npm run lint:check && npm test
   ```
4. Open a PR **into the release branch**, fill in the template, and link the issue. CI (typecheck, lint, tests) must be green.

## Reporting Bugs & Requesting Features

- **Bugs:** open an issue with the **Bug Report** form (steps to reproduce, expected behavior, OS + app version).
- **Feature ideas:** use the **Feature Request** form.
- **Planned development work:** maintainers use the **Development Story** form to spec implementation and acceptance criteria.
- **Security vulnerabilities:** never a public issue — see [SECURITY.md](SECURITY.md).

## License

By contributing, you agree that your contributions will be licensed under the MIT License. See [`LICENSE`](LICENSE) for more information.
