# Database Migrations

OneFinance moves existing databases to a new schema with numbered steps that run in order, so people who update the app keep their data.

**Never change an existing table without a migration step.**

## How It Works

- The schema version is `databaseVersion` in `electron/db.ts`, currently `2.0`. It is separate from the app version: app v2.1.0 still uses schema 2.0.
- Each database stores its own version in the `version` table.
- After unlocking, `initializeDatabase()` compares the two. If the database is older, it calls `migrateDatabase()` in `electron/migration.ts`, which runs every missing step in order.
- `initializeDatabase()` then creates any missing tables. A new database gets the final schema this way, with no migration.

Migrations run after the database is unlocked: once `openDatabase(password)` succeeds, `startSession()` in `electron/main.ts` calls `initializeDatabase()`.

## Changing the Schema

Schema 2.0 has shipped, so **don't add anything to `migrate1to2()`**. Databases already on 2.0 never run it again, so they would miss the change.

1. **New databases:** update the `CREATE TABLE` statements in `initializeDatabase()`.
2. **Existing databases:** raise `databaseVersion` (for example `2.0` → `3.0`), add an `if (currentVersion < 3.0)` block to `migrateDatabase()`, and write the SQL in a new `migrate2to3()` function.
3. **Make the step all or nothing:** run it in a transaction and let errors stop it. `migrate1to2()` logs errors and carries on, and the version still goes up, so don't copy that part.
   - **Rebuilding a table:** foreign keys are on, so `DROP TABLE` also deletes the rows in other tables that point to it with `ON DELETE CASCADE`. Turn them off (`PRAGMA foreign_keys = OFF`) before the transaction starts, because the setting is ignored inside one, and turn them on again after.
4. **Export and import:** add the new data to the manual export (`src/composables/useDataManagement.ts`), the automatic backup (`electron/backup.ts`), `importDatabaseData` in `src/stores/finance.ts`, and `verifyImportData` in `src/utils.ts`.
5. **Older files:** see the next section.
6. **Mention it in the release notes.** Going back to an older app version afterwards needs a copy of the data folder from before the update.

All changes in one release can share one version number.

## Exports and Backups

Every export and backup carries `databaseVersion`, and `verifyImportData` only accepts files with **exactly** the current one. Raising it therefore blocks every backup made before the update.

So the first release that changes the schema must also teach the import to upgrade older files, from 2.0 up. This isn't built yet (see [ROADMAP.md](ROADMAP.md)).

## Going Back to an Older App

The app doesn't refuse a database from a newer schema. An older app would open it and mark it with its own older version, and the next update would then run the migration a second time. Always restore the data folder copy when going back.

## Testing a Migration

Use a throwaway data folder, never your real one (see "Running the App Safely" in [CLAUDE.md](CLAUDE.md)).

1. Run the previous release in the throwaway folder, import `test_data.json`, and close the app.
2. Start the new code with the same folder. Check that it unlocks, that the data is still there, and that the new feature works.
3. Repeat with an empty folder, to test a new database.
4. Export from both, and import each file into an empty database.
