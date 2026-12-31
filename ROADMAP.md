# OneFinance Roadmap

What each release is for, in order, and how to ship one. Version numbers and support dates were checked on 2026-12-30, so check them again before starting a release.

## v2.2.0: security and platform updates

This release touches the database, passwords and backups, so do one step at a time, each in its own PR, and test each on copies of a v2.1.0 profile. Each step must still open a v2.1.0 database and import v2.0.0 and v2.1.0 backups (see `tests/fixtures/`). No schema change is needed.

1. **Password file and backups (done).** `security.json`, settings, backups and exports are written in one step, and a failed save shows a message. The database decides whether a password is right, so a damaged `security.json` can't lock anyone out. A password change works on a copy that replaces the database once it is checked, so a crash or a full disk can't leave a database that no password opens, which could happen in v2.1.0. Old backups are deleted only after the new one is written.
2. **Database driver:** `better-sqlite3-multiple-ciphers` 12 → 13. A trial opened, read and rekeyed a v12 database, and v12 could read the result.
   - Remove the `postinstall` rebuild and set `npmRebuild: false`. The driver now comes prebuilt for every platform, and the rebuild fails.
   - Ship only the binary each installer needs, without the driver's source code. Otherwise it adds 35 MB.
   - The driver now also loads in plain Node, so add tests that open the real v2.1.0 files.
   - Take 13.2.1 if it is stable by then: it recovers better from a password change that fails halfway.
   - Ready-made Linux builds need glibc 2.35 or later (Ubuntu 22.04 or newer). Add that to the README.
3. **Electron:** 39 → 45, or the newest stable version at the time. Support for 39 ended on 2026-05-05; 45 is supported until 2027-04-27. After this, plan an Electron update about every six months.
   - Electron 45 deprecates the `safeStorage` calls that Stay Unlocked uses, and 46 removes them. Move to the async ones, and check that Stay Unlocked still turns itself off on Linux without a keyring.
   - Remove `openAsHidden`, which no longer exists.
   - From 42, Electron no longer downloads itself during `npm install`. Check `npm run dev` from a clean install, CI, and the release workflow.
   - From 43, file dialogs open in Downloads unless they are given a folder, so give them one.
   - macOS 13 is the new minimum. From 42, macOS only shows notifications from signed apps, so reminders may stop in self-built copies. Log the failure, and test it on a Mac or list it as untested in the release notes.
4. **`npm audit` findings:** 10 on 2026-12-30. Electron 45 clears two, and raising our own `tar` override to 8 clears one. The other 7 are moderate, only affect the packaging tools, and need `electron-builder` 27, which is still in alpha.
5. **Key derivation:** raise the scrypt cost from 2^15 to 2^17 and store the settings in each file, with an upper limit, so older backups still open. This protects backups and exports; the database uses SQLCipher's own key derivation. v2.1.0 can't open backups made after this, so say that in the release notes.
6. **Renderer hardening:** add a Content Security Policy to production builds, block unexpected navigation and new windows, and only open `https` links externally.
   - The policy blocks the `new Function` in `AmountInput.vue`, so replace that with a small tested parser first.
   - PrimeVue adds its styles at runtime, so inline styles must stay allowed.
7. **Linux AppImage:** set `linux.executableArgs` to `[]`, so the app menu entry no longer turns the sandbox off. The launcher still does that on systems that block it. Test on a stock Ubuntu 24.04.
   - Start on Login saves the AppImage's temporary path, which is gone after the app closes. Save the path of the AppImage file instead.
   - Say in the README that the AppImage needs `libfuse2`. The newer `electron-builder` format doesn't, but it is still in beta.
8. **Display:** after the Electron update, so the layout is only checked once.
   - Make the app 10% larger when the window is about 2400px or wider.
   - Center the titles of Portfolio Allocation, Sector Diversification and Expense Breakdown above the circle.
9. **Watchlist:** add a way to hide a stock and to show it again, without deleting its trades. Fully sold stocks can't be removed today. Also leave them out of Portfolio Allocation.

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

- **v2.1.0** (2026-12-31): layout that uses the space on large and small windows, local-day date fixes, missed dividends fixed plus "Check dividends", "Last 12 Months" instead of "YTD", and updated docs. Full list in the [release notes](https://github.com/HarshPanchal01/OneFinance/releases/tag/v2.1.0).
- **v2.0.0** (2026-07-12): database encryption with a master password, lock on idle, encrypted backups, dashboard redesign, budgets, savings goals, dividends, multi-currency holdings, spending calendar, auto-categorization rules, command palette, and custom shortcuts. Full list in the [release notes](https://github.com/HarshPanchal01/OneFinance/releases/tag/v2.0.0).
- **v1.1.0** (2026-04-20) and **v1.0.0** (2026-01-24)
