import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { writeFileAtomic } from "../electron/atomicFile";

let dir: string;
let file: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "onefinance-atomic-"));
  file = path.join(dir, "data.json");
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

function errorWithCode(code: string) {
  return Object.assign(new Error(code), { code });
}

describe("writeFileAtomic", () => {
  it("creates and replaces a file, leaving nothing else behind", () => {
    writeFileAtomic(file, "one");
    writeFileAtomic(file, "twö");
    expect(fs.readFileSync(file, "utf-8")).toBe("twö");
    expect(fs.readdirSync(dir)).toEqual(["data.json"]);
  });

  it.each(["writeFileSync", "fsyncSync", "renameSync"] as const)(
    "keeps the old contents and cleans up when %s fails",
    (step) => {
      fs.writeFileSync(file, "old");
      vi.spyOn(fs, step).mockImplementationOnce(() => { throw errorWithCode("ENOSPC"); });
      expect(() => writeFileAtomic(file, "new")).toThrow("ENOSPC");
      expect(fs.readFileSync(file, "utf-8")).toBe("old");
      expect(fs.readdirSync(dir)).toEqual(["data.json"]);
    }
  );

  it.skipIf(process.platform === "win32").each([0o600, 0o664])("keeps permissions of %o and writes through a symlink", (mode) => {
    const link = path.join(dir, "link.json");
    fs.writeFileSync(file, "old");
    fs.chmodSync(file, mode);
    fs.symlinkSync(file, link);
    writeFileAtomic(link, "new");
    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(file, "utf-8")).toBe("new");
    expect(fs.statSync(file).mode & 0o777).toBe(mode);
  });

  it("works on drives without file modes", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(fs, "fchmodSync").mockImplementation(() => { throw errorWithCode("ENOTSUP"); });
    fs.writeFileSync(file, "old");
    writeFileAtomic(file, "new");
    expect(fs.readFileSync(file, "utf-8")).toBe("new");
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("doesn't replace a read-only file", () => {
    fs.writeFileSync(file, "old", { mode: 0o444 });
    expect(() => writeFileAtomic(file, "new")).toThrow("EACCES");
    expect(fs.readFileSync(file, "utf-8")).toBe("old");
    expect(fs.readdirSync(dir)).toEqual(["data.json"]);
  });

  it("works with the longest file names", () => {
    const long = path.join(dir, `${"x".repeat(250)}.json`);
    writeFileAtomic(long, "one");
    writeFileAtomic(long, "two");
    expect(fs.readFileSync(long, "utf-8")).toBe("two");
  });

  it("accepts drives that can't confirm a write, but not ones that fail it", () => {
    const fsync = vi.spyOn(fs, "fsyncSync");
    fsync.mockImplementationOnce(() => { throw errorWithCode("EINVAL"); });
    writeFileAtomic(file, "new");
    expect(fs.readFileSync(file, "utf-8")).toBe("new");
    fsync.mockImplementationOnce(() => { throw errorWithCode("EIO"); });
    expect(() => writeFileAtomic(file, "newer")).toThrow("EIO");
  });
});

describe("a file that is briefly locked", () => {
  const platform = process.platform;
  const setPlatform = (value: string) => Object.defineProperty(process, "platform", { value });
  afterEach(() => setPlatform(platform));

  it("is retried on Windows", () => {
    setPlatform("win32");
    vi.spyOn(fs, "renameSync").mockImplementationOnce(() => { throw errorWithCode("EPERM"); });
    writeFileAtomic(file, "new");
    expect(fs.readFileSync(file, "utf-8")).toBe("new");
  });

  it("fails after a few tries, or right away elsewhere", () => {
    const rename = vi.spyOn(fs, "renameSync").mockImplementation(() => { throw errorWithCode("EPERM"); });
    setPlatform("win32");
    expect(() => writeFileAtomic(file, "new")).toThrow("EPERM");
    expect(rename).toHaveBeenCalledTimes(4);
    rename.mockClear();
    setPlatform("linux");
    expect(() => writeFileAtomic(file, "new")).toThrow("EPERM");
    expect(rename).toHaveBeenCalledTimes(1);
  });
});
