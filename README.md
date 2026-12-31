<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/onefinance_lockup_mac_dark.png">
  <img src="assets/onefinance_lockup_mac_light.png" alt="OneFinance" width="420">
</picture>

**A local-first, fully encrypted personal finance manager for your desktop.**

[![CI](https://github.com/HarshPanchal01/OneFinance/actions/workflows/ci.yml/badge.svg)](https://github.com/HarshPanchal01/OneFinance/actions/workflows/ci.yml)
[![Latest Release](https://img.shields.io/github/v/release/HarshPanchal01/OneFinance)](https://github.com/HarshPanchal01/OneFinance/releases/latest)
[![License: MIT](https://img.shields.io/github/license/HarshPanchal01/OneFinance)](LICENSE)
![Platforms](https://img.shields.io/badge/platform-Windows%20%7C%20Linux%20%7C%20macOS%20(build%20from%20source)-lightgrey)

</div>

---

OneFinance keeps your entire financial life — accounts, transactions, budgets, goals, investments — in a single SQLite database on **your** machine, encrypted at rest with a master password. There are no accounts, no cloud, no telemetry. It works fully offline, and goes online mainly to fetch market data for investments you choose to track ([details](#privacy-local-first-by-design)).

## Table of Contents

- [Features](#features)
  - [Dashboard](#dashboard)
  - [Accounts](#accounts)
  - [Transactions](#transactions)
  - [Budgets](#budgets)
  - [Savings Goals](#savings-goals)
  - [Schedules & Payment Reminders](#schedules--payment-reminders)
  - [Investments](#investments)
  - [Insights](#insights)
  - [Financial Calculators](#financial-calculators)
  - [Auto-Categorization Rules](#auto-categorization-rules)
  - [Security](#security)
  - [Encrypted Backups & Export/Import](#encrypted-backups--exportimport)
  - [Localization](#localization)
  - [Command Palette & Keyboard Shortcuts](#command-palette--keyboard-shortcuts)
  - [Themes & Privacy Mode](#themes--privacy-mode)
- [Every Screen in Dark and Light](#every-screen-in-dark-and-light)
- [Privacy: Local-First by Design](#privacy-local-first-by-design)
- [Installation](#installation)
- [Development](#development)
- [Contributing](#contributing)
- [Security Policy](#security-policy)
- [License](#license)

## Features

The screenshots show version 2.2.0 with made-up data. They follow your GitHub theme; [every screen in both themes](#every-screen-in-dark-and-light) is further down.

### Dashboard

A one-screen overview of your money: income, expenses, and cash-flow KPIs with period-over-period deltas, a net-worth hero chart over your full history, and detail widgets for recent transactions, top spending (budget-aware, with your savings goals alongside), upcoming bills, and an investment watchlist. Every widget clicks through to the underlying data. A Customize panel lets you show, hide, and reorder widgets to taste, and stocks you no longer want to follow can be hidden from the watchlist.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="assets/screenshots/dashboard_light.webp">
  <img src="assets/screenshots/dashboard_dark.webp" alt="Dashboard with key metrics, net worth, recent transactions, top spending, upcoming bills and watchlist">
</picture>

### Accounts

Keep everything you own and owe in one place: chequing, savings, and cash; credit cards, loans, and mortgages; property and vehicles; and investment accounts. Together they make up your net worth. Savings accounts can earn interest automatically at the rate and compounding schedule you set, and you can add your own account types.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="assets/screenshots/accounts_light.webp">
  <img src="assets/screenshots/accounts_dark.webp" alt="Accounts grouped into liquid, liability, asset and investments, with the total net worth">
</picture>

### Transactions

Log income, expenses, and transfers across all your accounts, with powerful filtering by label, account, date, amount, and type. Multi-select transactions for bulk delete or bulk category/account reassignment. Amount fields double as inline calculators — type `120 / 3 + 5.99` and it evaluates in place.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="assets/screenshots/transactions_light.webp">
  <img src="assets/screenshots/transactions_dark.webp" alt="Transactions filtered by category, with four selected for a bulk action">
</picture>

### Budgets

Set a monthly spending limit per category and track the current month against it: progress bars, pace indicator, days left, and a clear over-budget flag. Budgeted categories surface directly in the dashboard's spending widget so you always know where you stand.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="assets/screenshots/budgets_light.webp">
  <img src="assets/screenshots/budgets_dark.webp" alt="Monthly budgets with one category over its limit">
</picture>

### Savings Goals

Define a target amount and optional deadline per goal. Progress tracks either a linked account's live balance or manual contributions, and a linear on-pace projection tells you the required monthly saving and whether you're on track to make the date.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="assets/screenshots/goals_light.webp">
  <img src="assets/screenshots/goals_dark.webp" alt="Savings goals with progress and the monthly amount needed">
</picture>

### Schedules & Payment Reminders

Recurring transactions (weekly, bi-weekly, monthly, yearly) post themselves automatically — rent, salary, subscriptions. Each schedule can fire a native desktop notification a configurable number of days before it's due, so bills never surprise you. Optional tray and start-on-login settings keep OneFinance running in the background, so schedules post and reminders fire even with the window closed.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="assets/screenshots/schedules_light.webp">
  <img src="assets/screenshots/schedules_dark.webp" alt="Scheduled transactions, some with payment reminders">
</picture>

### Investments

Track portfolios of stocks, ETFs, mutual funds, and crypto with live quotes. Holdings quote in their native currency and convert automatically to yours, including trade-date exchange rates for accurate cost basis. Dividends are captured automatically from market data (or entered manually) and credited to your cash, and a one-click check finds any that were never recorded. Per-holding price alerts notify you when a position moves past your daily, weekly, or monthly threshold. Performance is measured with the Modified Dietz method so deposits and withdrawals don't distort returns.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="assets/screenshots/investments_light.webp">
  <img src="assets/screenshots/investments_dark.webp" alt="Investment accounts with holdings, prices, dividends and cash">
</picture>

### Insights

Visualize where your money goes: cash-flow and net-worth trends, expense breakdowns by category, and a GitHub-style spending calendar heatmap that makes heavy-spend days obvious at a glance. A separate Portfolio Insights view shows your return over any period, your allocation by asset and sector, and the book value of every holding. Click a category, bar, or day to see the transactions behind it.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="assets/screenshots/general_insights_light.webp">
  <img src="assets/screenshots/general_insights_dark.webp" alt="General Insights with cash flow, net worth, expense breakdown and spending calendar">
</picture>

<picture>
  <source media="(prefers-color-scheme: light)" srcset="assets/screenshots/portfolio_insights_light.webp">
  <img src="assets/screenshots/portfolio_insights_dark.webp" alt="Portfolio Insights with return, book value, allocation, growth and sectors">
</picture>

### Financial Calculators

Built-in compound interest, loan/mortgage amortization (with accelerated-payment comparison), and debt payoff planning (avalanche vs. snowball) — all client-side, nothing saved, safe for hypotheticals.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="assets/screenshots/calculator_compound_light.webp">
  <img src="assets/screenshots/calculator_compound_dark.webp" alt="Compound interest calculator">
</picture>

### Auto-Categorization Rules

Teach OneFinance your merchants once: "title contains *X* → category *Y*" rules pre-fill the category when you enter a matching transaction. Rules are ordered by priority, toggleable, and always overridable — a suggestion never fights your explicit choice.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="assets/screenshots/labels_light.webp">
  <img src="assets/screenshots/labels_dark.webp" alt="Categories, account types and auto-categorization rules">
</picture>

### Security

Your database is encrypted at rest with **SQLCipher**, keyed by a master password that is never stored in plaintext. The app can lock itself after an idle period you choose, locks when your computer sleeps (on Windows and macOS also when the screen locks), and locks instantly with `Ctrl+Shift+L`. An optional stay-unlocked policy (15 minutes up to 1 week) keeps the password encrypted with your **operating system's keychain**, so you can skip re-typing on trusted machines; locking the app clears it. There is deliberately no password recovery: nobody, including us, can read your data without the password.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="assets/screenshots/unlock_light.webp">
  <img src="assets/screenshots/unlock_dark.webp" alt="Unlock screen asking for the master password">
</picture>

### Encrypted Backups & Export/Import

Automatic daily or weekly backups to a folder you choose, plus one-click manual backups — all encrypted with your master password (AES-256-GCM), keeping the five most recent automatic ones. If you change your master password, OneFinance offers to re-encrypt your existing backups with the new one. Export and import round-trip your complete dataset. Files exported by version 1.x can't be imported.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="assets/screenshots/settings_preferences_light.webp">
  <img src="assets/screenshots/settings_preferences_dark.webp" alt="Settings for preferences, security, export, import and automatic backups">
</picture>

### Localization

Pick your region once and the whole app follows: date format, number separators, and currency symbol, consistently across every view, chart, and desktop notification.

### Command Palette & Keyboard Shortcuts

`Ctrl+K` opens a fuzzy-searchable palette covering every view and common actions (new transaction, toggle privacy, lock). Every shortcut is remappable in Settings, with OS-aware bindings (`⌘` on macOS, `Ctrl` elsewhere) and conflict detection.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="assets/screenshots/command_palette_light.webp">
  <img src="assets/screenshots/command_palette_dark.webp" alt="Command palette over the dashboard">
</picture>

<picture>
  <source media="(prefers-color-scheme: light)" srcset="assets/screenshots/settings_light.webp">
  <img src="assets/screenshots/settings_dark.webp" alt="Keyboard shortcut settings">
</picture>

### Themes & Privacy Mode

Light and dark themes, applied consistently across every view, chart, and control — pick one or follow your system. On large windows, such as a maximized one on a 2560×1440 monitor, everything is drawn 10% larger. A privacy mode blurs your amounts for over-the-shoulder safety:

<picture>
  <source media="(prefers-color-scheme: light)" srcset="assets/screenshots/privacy_mode_light.webp">
  <img src="assets/screenshots/privacy_mode_dark.webp" alt="Dashboard with amounts blurred by privacy mode">
</picture>

## Every Screen in Dark and Light

Click a screenshot to see it in full size.

### Dashboard & Accounts

<table>
  <tr><th width="50%">Dark</th><th width="50%">Light</th></tr>
  <tr><td colspan="2" align="center"><b>Dashboard</b></td></tr>
  <tr>
    <td><img src="assets/screenshots/dashboard_dark.webp" alt="Dashboard, dark theme"></td>
    <td><img src="assets/screenshots/dashboard_light.webp" alt="Dashboard, light theme"></td>
  </tr>
  <tr><td colspan="2" align="center"><b>Customize Dashboard</b></td></tr>
  <tr>
    <td><img src="assets/screenshots/customize_dashboard_dark.webp" alt="Customize Dashboard, dark theme"></td>
    <td><img src="assets/screenshots/customize_dashboard_light.webp" alt="Customize Dashboard, light theme"></td>
  </tr>
  <tr><td colspan="2" align="center"><b>Accounts</b></td></tr>
  <tr>
    <td><img src="assets/screenshots/accounts_dark.webp" alt="Accounts, dark theme"></td>
    <td><img src="assets/screenshots/accounts_light.webp" alt="Accounts, light theme"></td>
  </tr>
</table>

### Transactions & Schedules

<table>
  <tr><th width="50%">Dark</th><th width="50%">Light</th></tr>
  <tr><td colspan="2" align="center"><b>Transactions</b></td></tr>
  <tr>
    <td><img src="assets/screenshots/transactions_dark.webp" alt="Transactions, dark theme"></td>
    <td><img src="assets/screenshots/transactions_light.webp" alt="Transactions, light theme"></td>
  </tr>
  <tr><td colspan="2" align="center"><b>New Transaction</b></td></tr>
  <tr>
    <td><img src="assets/screenshots/new_transaction_dark.webp" alt="New Transaction, dark theme"></td>
    <td><img src="assets/screenshots/new_transaction_light.webp" alt="New Transaction, light theme"></td>
  </tr>
  <tr><td colspan="2" align="center"><b>Schedules</b></td></tr>
  <tr>
    <td><img src="assets/screenshots/schedules_dark.webp" alt="Schedules, dark theme"></td>
    <td><img src="assets/screenshots/schedules_light.webp" alt="Schedules, light theme"></td>
  </tr>
</table>

### Budgets & Goals

<table>
  <tr><th width="50%">Dark</th><th width="50%">Light</th></tr>
  <tr><td colspan="2" align="center"><b>Budgets</b></td></tr>
  <tr>
    <td><img src="assets/screenshots/budgets_dark.webp" alt="Budgets, dark theme"></td>
    <td><img src="assets/screenshots/budgets_light.webp" alt="Budgets, light theme"></td>
  </tr>
  <tr><td colspan="2" align="center"><b>Savings Goals</b></td></tr>
  <tr>
    <td><img src="assets/screenshots/goals_dark.webp" alt="Savings Goals, dark theme"></td>
    <td><img src="assets/screenshots/goals_light.webp" alt="Savings Goals, light theme"></td>
  </tr>
</table>

### Investments

<table>
  <tr><th width="50%">Dark</th><th width="50%">Light</th></tr>
  <tr><td colspan="2" align="center"><b>Investments</b></td></tr>
  <tr>
    <td><img src="assets/screenshots/investments_dark.webp" alt="Investments, dark theme"></td>
    <td><img src="assets/screenshots/investments_light.webp" alt="Investments, light theme"></td>
  </tr>
  <tr><td colspan="2" align="center"><b>Activity History</b></td></tr>
  <tr>
    <td><img src="assets/screenshots/holding_activity_dark.webp" alt="Activity History, dark theme"></td>
    <td><img src="assets/screenshots/holding_activity_light.webp" alt="Activity History, light theme"></td>
  </tr>
  <tr><td colspan="2" align="center"><b>Price Alerts</b></td></tr>
  <tr>
    <td><img src="assets/screenshots/price_alerts_dark.webp" alt="Price Alerts, dark theme"></td>
    <td><img src="assets/screenshots/price_alerts_light.webp" alt="Price Alerts, light theme"></td>
  </tr>
</table>

### Insights

<table>
  <tr><th width="50%">Dark</th><th width="50%">Light</th></tr>
  <tr><td colspan="2" align="center"><b>General Insights</b></td></tr>
  <tr>
    <td><img src="assets/screenshots/general_insights_dark.webp" alt="General Insights, dark theme"></td>
    <td><img src="assets/screenshots/general_insights_light.webp" alt="General Insights, light theme"></td>
  </tr>
  <tr><td colspan="2" align="center"><b>Portfolio Insights</b></td></tr>
  <tr>
    <td><img src="assets/screenshots/portfolio_insights_dark.webp" alt="Portfolio Insights, dark theme"></td>
    <td><img src="assets/screenshots/portfolio_insights_light.webp" alt="Portfolio Insights, light theme"></td>
  </tr>
</table>

### Calculators

<table>
  <tr><th width="50%">Dark</th><th width="50%">Light</th></tr>
  <tr><td colspan="2" align="center"><b>Compound Interest</b></td></tr>
  <tr>
    <td><img src="assets/screenshots/calculator_compound_dark.webp" alt="Compound Interest, dark theme"></td>
    <td><img src="assets/screenshots/calculator_compound_light.webp" alt="Compound Interest, light theme"></td>
  </tr>
  <tr><td colspan="2" align="center"><b>Loan &amp; Mortgage Amortization</b></td></tr>
  <tr>
    <td><img src="assets/screenshots/calculator_loan_dark.webp" alt="Loan &amp; Mortgage Amortization, dark theme"></td>
    <td><img src="assets/screenshots/calculator_loan_light.webp" alt="Loan &amp; Mortgage Amortization, light theme"></td>
  </tr>
  <tr><td colspan="2" align="center"><b>Debt Payoff Planner</b></td></tr>
  <tr>
    <td><img src="assets/screenshots/calculator_debt_dark.webp" alt="Debt Payoff Planner, dark theme"></td>
    <td><img src="assets/screenshots/calculator_debt_light.webp" alt="Debt Payoff Planner, light theme"></td>
  </tr>
</table>

### Labels & Settings

<table>
  <tr><th width="50%">Dark</th><th width="50%">Light</th></tr>
  <tr><td colspan="2" align="center"><b>Labels</b></td></tr>
  <tr>
    <td><img src="assets/screenshots/labels_dark.webp" alt="Labels, dark theme"></td>
    <td><img src="assets/screenshots/labels_light.webp" alt="Labels, light theme"></td>
  </tr>
  <tr><td colspan="2" align="center"><b>Keyboard Shortcuts</b></td></tr>
  <tr>
    <td><img src="assets/screenshots/settings_dark.webp" alt="Keyboard Shortcuts, dark theme"></td>
    <td><img src="assets/screenshots/settings_light.webp" alt="Keyboard Shortcuts, light theme"></td>
  </tr>
  <tr><td colspan="2" align="center"><b>Preferences, Security &amp; Backups</b></td></tr>
  <tr>
    <td><img src="assets/screenshots/settings_preferences_dark.webp" alt="Preferences, Security &amp; Backups, dark theme"></td>
    <td><img src="assets/screenshots/settings_preferences_light.webp" alt="Preferences, Security &amp; Backups, light theme"></td>
  </tr>
</table>

### Security & Navigation

<table>
  <tr><th width="50%">Dark</th><th width="50%">Light</th></tr>
  <tr><td colspan="2" align="center"><b>First Start</b></td></tr>
  <tr>
    <td><img src="assets/screenshots/create_password_dark.webp" alt="First Start, dark theme"></td>
    <td><img src="assets/screenshots/create_password_light.webp" alt="First Start, light theme"></td>
  </tr>
  <tr><td colspan="2" align="center"><b>Unlock</b></td></tr>
  <tr>
    <td><img src="assets/screenshots/unlock_dark.webp" alt="Unlock, dark theme"></td>
    <td><img src="assets/screenshots/unlock_light.webp" alt="Unlock, light theme"></td>
  </tr>
  <tr><td colspan="2" align="center"><b>Command Palette</b></td></tr>
  <tr>
    <td><img src="assets/screenshots/command_palette_dark.webp" alt="Command Palette, dark theme"></td>
    <td><img src="assets/screenshots/command_palette_light.webp" alt="Command Palette, light theme"></td>
  </tr>
  <tr><td colspan="2" align="center"><b>Privacy Mode</b></td></tr>
  <tr>
    <td><img src="assets/screenshots/privacy_mode_dark.webp" alt="Privacy Mode, dark theme"></td>
    <td><img src="assets/screenshots/privacy_mode_light.webp" alt="Privacy Mode, light theme"></td>
  </tr>
</table>

## Privacy: Local-First by Design

- **All data stays on your device**, in one SQLCipher-encrypted SQLite file.
- **No account, no sign-up, no cloud sync, no telemetry.** The app is fully functional offline.
- **Market data comes from Yahoo Finance:** quotes, price history, dividends, and exchange rates, only if you use the Investments feature. Yahoo sees the symbols you look up, never your quantities or balances.
- **One other download:** on Windows and Linux, the built-in spell checker fetches its word list from Google once, the first time the app starts. What you type is never sent.
- **Backups and exports are encrypted** with the same master password as the database.

## Installation

Download the latest version from the [Releases](https://github.com/HarshPanchal01/OneFinance/releases) page.

| OS | Install |
|---|---|
| **Windows** | Download and run the `.exe` installer. To update, run the newer installer; your data stays in place. |
| **Linux** | Download the `.AppImage`, make it executable (`chmod +x`), and run it. Needs glibc 2.34 or later (Ubuntu 22.04, Debian 12, Fedora 35, or newer) and `libfuse2`, which many systems no longer include: `sudo apt install libfuse2t64` on Ubuntu 24.04 and Debian 13 or newer, `sudo apt install libfuse2` on older ones, or `sudo dnf install fuse-libs` on Fedora. |
| **macOS** | macOS 13 or later. No prebuilt binaries — clone the repository and [build from source](#development) (`npm run dist:mac`). |

## Development

### Prerequisites

- **Node.js** v24+
- **npm** v11+

### Setup

```bash
git clone https://github.com/HarshPanchal01/OneFinance.git
cd OneFinance
npm install
npm run dev   # Vite dev server + Electron with hot-reload
```

### Scripts

| Command | Description |
|---|---|
| `npm run dev` | Start the app in development mode (hot-reload) |
| `npm run build` | Type-check, build, and package with Electron Builder |
| `npm run typecheck` | TypeScript type-checking (`vue-tsc`) |
| `npm run lint` | ESLint with auto-fix |
| `npm run lint:check` | ESLint, check only (what CI runs) |
| `npm test` | Unit tests (Vitest) |
| `npm run dist:win` / `dist:linux` / `dist:mac` | Build platform installers into `release/` |

## Contributing

Contributions are welcome! See [CONTRIBUTING.md](CONTRIBUTING.md) for the architecture overview, coding conventions, and pull-request workflow, and the [Code of Conduct](CODE_OF_CONDUCT.md) for community guidelines.

## Security Policy

Found a vulnerability? Please report it privately — see [SECURITY.md](SECURITY.md).

## License

Distributed under the MIT License. See [`LICENSE`](LICENSE) for more information.
