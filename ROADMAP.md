# OneFinance Roadmap

What each release is for, in order, and how to ship one. Version numbers and support dates were checked on 2026-12-30, so check them again before starting a release.

## v2.2.2: transaction filters

All done, no schema change.

1. **Add Transaction** is also there while a filter is active, and the list shows the new transaction right away.
2. **Visible filters:** every filter is a chip with its own ×, also a month from the sidebar or a schedule. A month combines with the other filters.
3. **Uncategorized:** a new choice in the label filter. The expense breakdown and the dashboard's Top Spending open it. "Others" in the breakdown opens its transactions too.
4. **Deleting a transaction** from its row works again. The confirmation was lost when bulk actions were added.
5. **Smaller fixes:** no more search that can't be cleared, a month no longer lists other years' new transactions, and Insights no longer opens with one month of data after a shortcut.

## v2.3.0: major dependency updates

One at a time, each in its own PR, with all checks run in between. Remove the "ignore majors" rule from `.github/dependabot.yml` at the end, but keep ignoring PrimeVue, PrimeIcons and `@primeuix/themes` majors.

| Order | Update | Worth it? | Why |
|---|---|---|---|
| 1 | Pinia 3 → 4 | Yes, small | Mostly packaging changes. `@vue/devtools-api` must be installed next to it. |
| 2 | Vitest 4 → 5 | Yes, small | Only affects tests. Mocks are now cleared before each test, so check the tests that count calls. |
| 3 | Vite 7 → 8, `vite-plugin-electron` 0.29 → 1 | Yes, medium | Keeps the build tools supported and builds faster. The bundler is new, so test the packaged app and not only dev mode. `vite-plugin-electron-renderer` can probably go, since the renderer uses no Node modules. |
| 4 | ESLint 9 → 10 | Yes, small | The config format and both plugins already support it. Expect a few new warnings. |
| 5 | TypeScript 5.9 → 6 | Yes, small | The newest version the other tools accept. |
| 6 | `@primevue/themes` → `@primeuix/themes` 2 | Yes, small | The current package is deprecated. Version 2 is the MIT-licensed replacement for PrimeVue 4. |
| 7 | Tailwind 3 → 4 | Yes, but last | The largest change: the config moves into CSS, some classes are renamed, and default borders and focus rings change. Every view needs checking at three window sizes. Little visible benefit, so it can wait if time is short. |
| – | TypeScript 7 | Not yet | `vue-tsc` and `typescript-eslint` (below 6.1 only) don't support it. Look again when both do. |
| – | PrimeVue 5 and PrimeIcons 8 | No | They are no longer MIT licensed. Even the free tier needs a license key that is renewed every year, which doesn't suit a public MIT project. Stay on PrimeVue 4 and PrimeIcons 7. The app only uses the chart wrapper, date picker, popover, select and tooltip, so replacing them later is realistic. |

## Later

Not scheduled. Open an issue before starting one.

- Update Electron about every six months. Version 45 is supported until 2027-04-27.
- Take `better-sqlite3-multiple-ciphers` 13.2.1 when it is stable: it recovers better from a password change that fails halfway.
- Remove the overrides for `tar`, `minimatch` and `semver` in `package.json` when `electron-builder` 27 is stable.
- Use the newer AppImage format of `electron-builder` when it is out of beta. It doesn't need `libfuse2`.
- Test the AppImage on a stock Ubuntu 24.04, which blocks Electron's sandbox, and reminders in a self-built Mac copy.
- Let an import upgrade files from an older schema. **Required before the first schema change after 2.0** (see [DATABASE_MIGRATIONS.md](DATABASE_MIGRATIONS.md)).
- Refuse to open a database from a newer schema, so going back to an older app version is safe.
- Show a message when an automatic backup fails. Today it is only logged.
- Refresh prices and history right after an import.
- Date the offset of a "don't affect cash" trade on the trade date instead of today.
- Fetch price history once a day instead of at every 30-minute refresh.

## How to Release

Replace `X.Y.Z` with the version. Releases are built from the release branch, not `main`, so the tag marks exactly what shipped.

**Before**
1. Everything is merged into `release/X.Y.Z`, CI is green, and the docs and README screenshots match the app.
2. `SECURITY.md` lists the new version as supported.
3. The version is already set on the release branch: run `npm version X.Y.Z --no-git-tag-version`, then commit and push. The workflow can't push it itself, because release branches only accept direct pushes from admins.
4. If the schema changed, update a copy of an older database and import an older backup.

**Build**

5. On GitHub, go to Actions → **Build and Release** → Run workflow. Choose the branch `release/X.Y.Z`, enter `vX.Y.Z`, and leave "Create as draft release" on.
6. The workflow creates the tag and builds the Windows installer and Linux AppImage into a draft release. macOS is built from source.
7. **If a build fails:** a rerun reuses the existing tag, so it would build the old code again. If you pushed a fix, delete the tag first (`git push origin --delete vX.Y.Z`), then run the workflow again.

**Check and publish**

8. Back up the data folder (`~/.config/OneFinance` on Linux) before running the draft build, because it uses your real data. Close the app first, tray icon included.
9. Test the draft build: unlock, look through every view, and make a backup.
10. Edit the release notes, then publish.
11. Merge `release/X.Y.Z` into `main` with a PR, then create the next release branch from `main`.

**Going back:** install the previous version and restore the copy of the data folder.

## Released

- **v2.2.1** (2026-12-31): holdings that seemed to disappear, no more word list download, a debt planner that compares results, and a clear message for 1.x exports. Full list in the [release notes](https://github.com/HarshPanchal01/OneFinance/releases/tag/v2.2.1).
- **v2.2.0** (2026-12-31): safer password changes and backups, stronger encryption of backups and exports, a locked-down app window, Electron 45, larger display on large windows, hidden watchlist stocks, and a working Start on Login for the AppImage. Full list in the [release notes](https://github.com/HarshPanchal01/OneFinance/releases/tag/v2.2.0).
- **v2.1.0** (2026-12-31): layout that uses the space on large and small windows, local-day date fixes, missed dividends fixed plus "Check dividends", "Last 12 Months" instead of "YTD", and updated docs. Full list in the [release notes](https://github.com/HarshPanchal01/OneFinance/releases/tag/v2.1.0).
- **v2.0.0** (2026-07-12): database encryption with a master password, lock on idle, encrypted backups, dashboard redesign, budgets, savings goals, dividends, multi-currency holdings, spending calendar, auto-categorization rules, command palette, and custom shortcuts. Full list in the [release notes](https://github.com/HarshPanchal01/OneFinance/releases/tag/v2.0.0).
- **v1.1.0** (2026-04-20) and **v1.0.0** (2026-01-24)
