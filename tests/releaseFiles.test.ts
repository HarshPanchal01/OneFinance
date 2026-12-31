import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { readImport } from "../electron/secureExport";
import { verifyPassword } from "../electron/crypto";
import { verifyImportData, type ImportData } from "@/utils";

const PASSWORD = "Tëst pass'word 1";
const read = (...parts: string[]) => fs.readFileSync(path.join(__dirname, "fixtures", ...parts), "utf-8");

describe.each(["v2.0.0", "v2.1.0"])("a backup made by %s", (version) => {
  it("still decrypts and passes the import checks", () => {
    const data = readImport(read(version, "backup.json"), PASSWORD) as ImportData;
    expect(verifyImportData(data, 2.0)).toEqual({ success: true });
    expect(data.transactions).toHaveLength(4);
    expect(data.transactions).toContainEqual(expect.objectContaining({ title: "Groceries, it's 5 o'clock", notes: "日本 🍜" }));
    for (const key of ["dividends", "budgets", "goals", "categorizationRules"] as const) {
      expect(data[key]).toHaveLength(1);
    }
  });

  it("can have hidden watchlist stocks added, but only as text", () => {
    const data = readImport(read(version, "backup.json"), PASSWORD) as ImportData;
    expect(verifyImportData({ ...data, hiddenSymbols: ["TSLA"] }, 2.0).success).toBe(true);
    expect(verifyImportData({ ...data, hiddenSymbols: [{} as string] }, 2.0).success).toBe(false);
  });

  it("is refused with another password", () => {
    expect(() => readImport(read(version, "backup.json"), "another password")).toThrow();
  });
});

it("an export made by 1.x is refused, without advice that can't work", () => {
  const data: ImportData = { accounts: [], transactions: [], categories: [], accountTypes: [], ledgerYears: [] };
  const { success, reason } = verifyImportData(data, 2.0);
  expect(success).toBe(false);
  expect(reason).toContain("1.x");
  expect(reason).not.toMatch(/re-export|update/i);
});

it("the security.json made by v2.1.0 still checks its password", () => {
  const { verifier } = JSON.parse(read("v2.1.0", "security.json"));
  expect(verifyPassword(verifier, PASSWORD)).toBe(true);
  expect(verifyPassword(verifier, "another password")).toBe(false);
});
