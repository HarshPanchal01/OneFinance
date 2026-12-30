import { describe, it, expect, vi, beforeAll, beforeEach, afterEach, afterAll } from "vitest";

const { statements } = vi.hoisted(() => ({ statements: [] as { sql: string; args: unknown[] }[] }));

vi.mock("electron", async () => {
  const os = await import("node:os");
  return { app: { getPath: () => os.tmpdir() } };
});

// db.ts loads its native driver through createRequire. Swap in one that only records
// statements, so nothing is read from or written to disk.
vi.mock("node:module", async (original) => {
  class RecordingDatabase {
    pragma() {}
    close() {}
    prepare(sql: string) {
      const record = (result: unknown) => (...args: unknown[]) => {
        statements.push({ sql, args });
        return result;
      };
      return { run: record({ lastInsertRowid: 1 }), get: record({}), all: record([]) };
    }
  }
  return { ...(await original<typeof import("node:module")>()), createRequire: () => () => RecordingDatabase };
});

import { adjustAccountCash, lockDatabase, openDatabase, searchTransactions } from "../electron/db";

const originalTz = process.env.TZ;
beforeAll(() => { process.env.TZ = "America/Toronto"; });
afterAll(() => {
  if (originalTz === undefined) delete process.env.TZ;
  else process.env.TZ = originalTz;
});

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-30T21:00:00-05:00"), toFake: ["Date"] });
  openDatabase("test");
  statements.length = 0;
});
afterEach(() => {
  lockDatabase();
  vi.useRealTimers();
});

describe("database dates at 9pm in Toronto", () => {
  it("saves a cash adjustment under today, not tomorrow", () => {
    adjustAccountCash(1, 25, "Broker correction");
    const insert = statements.find(s => s.sql.includes("INSERT INTO investment_adjustments"));
    expect(insert?.args).toEqual([1, "2026-12-30", 25, "income", "Broker correction"]);
  });

  it("ends an open-ended search at today", () => {
    searchTransactions({ fromDate: "2026-12-01" });
    expect(statements[0].args).toEqual(["2026-12-01", "2026-12-30"]);
  });
});
