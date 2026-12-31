import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import fs from "node:fs";
import path from "node:path";

// Runs the real auth handlers from electron/main.ts on files in a temporary folder.
// Electron and the native database driver are replaced with small stand-ins.
const { userData, handlers, sent, keyring, driver } = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const [nodeFs, os, nodePath] = [require("node:fs"), require("node:os"), require("node:path")];
  return {
    userData: nodeFs.mkdtempSync(nodePath.join(os.tmpdir(), "onefinance-auth-")) as string,
    handlers: new Map<string, (...args: unknown[]) => any>(),
    sent: [] as { channel: string; message: unknown }[],
    keyring: { available: true, ready: Promise.resolve() },
    // Set to make the matching database call fail, given the file and the statement.
    driver: { failOn: null as ((file: string, sql: string) => string | false | undefined) | null, quickCheck: "ok" },
  };
});

vi.mock("electron", () => ({
  app: {
    isPackaged: false,
    getPath: () => userData,
    setPath: () => {},
    on: () => {},
    whenReady: () => new Promise(() => {}),
  },
  ipcMain: { handle: (channel: string, fn: (...args: unknown[]) => any) => handlers.set(channel, fn) },
  BrowserWindow: {
    getAllWindows: () => [
      { webContents: { send: (channel: string, message: unknown) => sent.push({ channel, message }) } },
    ],
  },
  safeStorage: {
    // Electron 45 says yes even when the user refuses, and then fails to encrypt.
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async (text: string) => {
      await keyring.ready;
      if (!keyring.available) throw new Error("Encryption is not available");
      return Buffer.from(`v11sealed:${text}`);
    },
    decryptStringAsync: async (data: Buffer) => {
      await keyring.ready;
      return { result: data.toString().replace("v11sealed:", ""), shouldReEncrypt: false };
    },
  },
  powerMonitor: { on: () => {} },
  shell: {}, dialog: {}, Notification: class {}, Tray: class {}, Menu: {},
}));

// Behaves like SQLCipher as far as passwords go: a new file takes the first key it is
// given, an existing one can only be read with its own key, and rekey replaces it.
// The first line of a file stands for its key, and each further line for a page of data.
vi.mock("node:module", async (original) => {
  const PLAINTEXT = "SQLite format 3\0";
  class FakeDatabase {
    key: string | null = null;
    constructor(readonly file: string, { fileMustExist = false } = {}) {
      if (fs.existsSync(file)) return;
      if (fileMustExist) throw Object.assign(new Error("unable to open"), { code: "SQLITE_CANTOPEN" });
      fs.writeFileSync(file, "");
    }
    fail(sql: string) {
      const code = driver.failOn?.(path.basename(this.file), sql);
      if (code) throw Object.assign(new Error(code), { code });
    }
    lines() {
      return fs.readFileSync(this.file, "latin1").split("\n");
    }
    write(pages: string[]) {
      const header = this.key === null ? PLAINTEXT : `random-salt-16by${this.key}`;
      fs.writeFileSync(this.file, [header, ...pages].join("\n"), "latin1");
    }
    read() {
      const [header] = this.lines();
      if (header === "") this.write([]);
      else if (header !== (this.key === null ? PLAINTEXT : `random-salt-16by${this.key}`)) {
        throw Object.assign(new Error("file is not a database"), { code: "SQLITE_NOTADB" });
      }
    }
    pragma(sql: string) {
      this.fail(sql);
      if (sql === "quick_check") { this.read(); return driver.quickCheck; }
      if (sql === "journal_mode = DELETE") return "delete";
      if (sql === "page_count") return fs.statSync(this.file).size;
      if (sql === "page_size") return 1;
      const [, name, value] = /^(key|rekey)='(.*)'$/.exec(sql) ?? [];
      if (!name) return;
      this.key = value.replace(/''/g, "'");
      if (name === "rekey") this.write(this.lines().slice(1));
    }
    prepare(sql: string) {
      this.fail(sql);
      const run = <T>(result: T) => () => { this.read(); return result; };
      return { get: run({ count: 1, version: 2 }), all: run([]), run: run({ changes: 0, lastInsertRowid: 1 }) };
    }
    exec(sql: string) {
      this.fail(sql);
      this.read();
      if (this.lines().length === 1) this.write(["tables"]);
    }
    transaction(fn: () => void) { return fn; }
    close() {}
  }
  return { ...(await original<typeof import("node:module")>()), createRequire: () => () => FakeDatabase };
});

import "../electron/main";
import { getSessionPassword, isUnlocked, lockDatabase } from "../electron/db";
import { registerIpcHandlers } from "../electron/ipc";
import { verifyPassword } from "../electron/crypto";

// Also waits for what the handler left running in the background.
async function call(channel: string, ...args: unknown[]) {
  const result = await handlers.get(channel)!({}, ...args);
  await new Promise((done) => setImmediate(done));
  return result;
}

/** Makes the keychain wait, as when it asks the user for permission. Returns the answer. */
function slowKeychain() {
  let answer = () => {};
  keyring.ready = new Promise((done) => { answer = done; });
  return () => { answer(); keyring.ready = Promise.resolve(); };
}
const dbFile = path.join(userData, "one-finance.db");
const securityFile = path.join(userData, "security.json");
const readSecurity = () => JSON.parse(fs.readFileSync(securityFile, "utf-8"));
const databaseFiles = () => fs.readdirSync(userData).filter((name) => name.startsWith("one-finance.db"));
const notices = () => sent.filter((s) => s.channel === "save-failed").map((s) => String(s.message));

/** Makes the nth and later writes of security.json fail, as on a full disk. */
function failSavesFrom(nth: number) {
  const rename = fs.renameSync;
  let count = 0;
  vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
    if (String(to) === securityFile && ++count >= nth) throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" });
    rename(from, to);
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval"] });
  vi.spyOn(console, "error").mockImplementation(() => {});
  lockDatabase();
  for (const file of fs.readdirSync(userData)) fs.rmSync(path.join(userData, file), { recursive: true });
  sent.length = 0;
  keyring.available = true;
  keyring.ready = Promise.resolve();
  driver.failOn = null;
  driver.quickCheck = "ok";
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});
afterAll(() => fs.rmSync(userData, { recursive: true, force: true }));

describe("creating and unlocking", () => {
  it("offers to create a password only when there is nothing to unlock", async () => {
    expect((await call("auth:getStatus")).hasMasterPassword).toBe(false);
    expect(await call("auth:create", "it's mine")).toEqual({ success: true });
    expect(await call("auth:getStatus")).toMatchObject({ hasMasterPassword: true, isUnlocked: true });
    await call("auth:lock");
    expect(isUnlocked()).toBe(false);
    expect((await call("auth:unlock", "wrong")).success).toBe(false);
    expect(await call("auth:unlock", "it's mine")).toEqual({ success: true });
    expect(notices()).toEqual([]);
  });

  it("sets a plaintext database aside before creating an encrypted one", async () => {
    fs.writeFileSync(dbFile, "SQLite format 3\0", "latin1");
    expect((await call("auth:getStatus")).hasMasterPassword).toBe(false);
    expect(await call("auth:create", "password")).toEqual({ success: true });
    expect(fs.readFileSync(path.join(userData, "one-finance.pre-encryption.bak"), "latin1")).toContain("SQLite format 3");
  });

  it("rejects a wrong password while the database is already open", async () => {
    await call("auth:create", "password");
    expect((await call("auth:unlock", "wrong")).success).toBe(false);
    expect(verifyPassword(readSecurity().verifier, "password")).toBe(true);
  });

  it("never creates a database from a wrong password", async () => {
    await call("auth:create", "password");
    await call("auth:lock");
    fs.rmSync(dbFile);
    expect((await call("auth:unlock", "wrong")).success).toBe(false);
    expect(fs.existsSync(dbFile)).toBe(false);
  });

  it("still unlocks when the settings can't be saved, and says so", async () => {
    await call("auth:create", "password");
    await call("auth:lock");
    failSavesFrom(1);
    expect(await call("auth:unlock", "password")).toEqual({ success: true });
    expect(isUnlocked()).toBe(true);
    expect(notices()).toHaveLength(1);
  });
});

describe("when the data file can't be opened", () => {
  beforeEach(() => call("auth:create", "password", "1w"));

  it("doesn't blame the password", async () => {
    await call("auth:lock");
    driver.failOn = (_file, sql) => sql.includes("sqlite_master") && "SQLITE_FULL";
    const result = await call("auth:unlock", "password");
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/couldn't open your data file.*SQLITE_FULL/);
    driver.failOn = null;
    expect(await call("auth:unlock", "password")).toEqual({ success: true });
  });

  it("keeps Stay Unlocked for the next start", async () => {
    lockDatabase();
    driver.failOn = (_file, sql) => sql.includes("journal_mode") && "SQLITE_FULL";
    expect((await call("auth:tryAutoUnlock")).success).toBe(false);
    driver.failOn = null;
    expect(await call("auth:tryAutoUnlock")).toEqual({ success: true });
  });

  it("explains it when the password was right before", async () => {
    lockDatabase();
    fs.writeFileSync(dbFile, "overwritten with something else");
    expect((await call("auth:unlock", "password")).error).toContain("restore a backup");
    expect((await call("auth:unlock", "wrong")).error).toBe("Incorrect master password.");
  });

  it("never offers to replace a file it can't read", async () => {
    lockDatabase();
    fs.rmSync(securityFile);
    const open = fs.openSync;
    vi.spyOn(fs, "openSync").mockImplementation((file, ...rest) => {
      if (file === dbFile) throw Object.assign(new Error("EACCES"), { code: "EACCES" });
      return open(file, ...rest);
    });
    expect((await call("auth:getStatus")).hasMasterPassword).toBe(true);
  });

  it("locks again when the start fails halfway", async () => {
    await call("auth:lock");
    driver.failOn = (_file, sql) => sql.includes("CREATE TABLE") && "SQLITE_FULL";
    expect((await call("auth:unlock", "password")).success).toBe(false);
    expect(isUnlocked()).toBe(false);
  });

  it("unlocks even if the startup reminders fail", async () => {
    await call("auth:lock");
    driver.failOn = (_file, sql) => sql.includes("reminderEnabled = 1") && "SQLITE_IOERR";
    expect(await call("auth:unlock", "password")).toEqual({ success: true });
    expect(isUnlocked()).toBe(true);
  });
});

describe.each([
  ["missing", () => fs.rmSync(securityFile)],
  ["empty", () => fs.writeFileSync(securityFile, "")],
  ["half written", () => fs.writeFileSync(securityFile, '{ "verifier": "AbC')],
  ["damaged", () => fs.writeFileSync(securityFile, '{ "verifier": "AbC" }')],
])("security.json is %s", (_name, breakFile) => {
  beforeEach(async () => {
    await call("auth:create", "password");
    await call("auth:lock");
    breakFile();
  });

  it("asks for the password instead of offering to create one", async () => {
    expect((await call("auth:getStatus")).hasMasterPassword).toBe(true);
    expect((await call("auth:create", "another password")).success).toBe(false);
    expect((await call("auth:unlock", "another password")).success).toBe(false);
    expect(await call("auth:unlock", "password")).toEqual({ success: true });
  });

  it("repairs the file after unlocking", async () => {
    await call("auth:unlock", "password");
    expect(verifyPassword(readSecurity().verifier, "password")).toBe(true);
  });
});

describe("changing the password", () => {
  beforeEach(() => call("auth:create", "old password", "1w"));

  it("switches the database, the verifier and the remembered key together", async () => {
    expect((await call("auth:changePassword", "wrong", "new password")).success).toBe(false);
    expect(await call("auth:changePassword", "old password", "new password")).toEqual({ success: true });
    expect(getSessionPassword()).toBe("new password"); // what backups and exports use
    expect(databaseFiles()).toEqual(["one-finance.db"]);
    lockDatabase();
    expect(await call("auth:tryAutoUnlock")).toEqual({ success: true });
    await call("auth:lock");
    expect((await call("auth:unlock", "old password")).success).toBe(false);
    expect(await call("auth:unlock", "new password")).toEqual({ success: true });
  });

  it("changes nothing when security.json can't be written", async () => {
    failSavesFrom(1);
    expect(await call("auth:changePassword", "old password", "new password")).toMatchObject({
      success: false,
      error: expect.stringContaining("not changed"),
    });
    vi.restoreAllMocks();
    await call("auth:lock");
    expect((await call("auth:unlock", "new password")).success).toBe(false);
    expect(await call("auth:unlock", "old password")).toEqual({ success: true });
  });

  // The original must stay as it was until the copy is complete and checked.
  it.each([
    ["the rekey", "rekey="],
    ["the check of the result", "quick_check"],
  ])("changes nothing when %s fails", async (_name, statement) => {
    const before = fs.readFileSync(dbFile);
    driver.failOn = (file, sql) => {
      if (sql.startsWith("rekey=")) expect(file).toBe("one-finance.db.rekey");
      return sql.startsWith(statement) && "SQLITE_FULL";
    };
    expect((await call("auth:changePassword", "old password", "new password")).error).toContain("was not changed");
    driver.failOn = null;
    expect(fs.readFileSync(dbFile).equals(before)).toBe(true);
    expect(databaseFiles()).toEqual(["one-finance.db"]);
    expect(isUnlocked()).toBe(true);
    expect(getSessionPassword()).toBe("old password");
  });

  it("changes nothing when the copy turns out damaged", async () => {
    driver.quickCheck = "row 3 missing from index";
    expect((await call("auth:changePassword", "old password", "new password")).error).toContain("was not changed");
    expect(getSessionPassword()).toBe("old password");
  });

  it("frees the space of the copy before opening the original again", async () => {
    driver.failOn = (file, sql) =>
      (sql.startsWith("rekey=") || (file === "one-finance.db" && fs.existsSync(`${dbFile}.rekey`))) && "SQLITE_FULL";
    expect((await call("auth:changePassword", "old password", "new password")).success).toBe(false);
    expect(isUnlocked()).toBe(true);
  });

  it("locks instead of starting an empty database when the original disappears", async () => {
    vi.spyOn(fs, "copyFileSync").mockImplementation(() => {
      fs.rmSync(dbFile);
      throw new Error("ENOENT");
    });
    expect((await call("auth:changePassword", "old password", "new password")).success).toBe(false);
    expect(isUnlocked()).toBe(false);
    expect(databaseFiles()).toEqual([]);
  });

  // Such as by antivirus software. SQLite would open either one as a new, empty database.
  it.each([
    ["deleted", "copyFileSync", (copy: string) => fs.rmSync(copy)],
    ["emptied", "copyFileSync", (copy: string) => fs.truncateSync(copy)],
    ["emptied after the checks", "fsyncSync", (copy: string) => fs.truncateSync(copy)],
  ] as const)("changes nothing when the copy is %s by something else", async (_name, step, damage) => {
    const before = fs.readFileSync(dbFile);
    const original = fs[step] as (...args: unknown[]) => void;
    vi.spyOn(fs, step).mockImplementation((...args: unknown[]) => {
      original(...args);
      if (fs.existsSync(`${dbFile}.rekey`)) damage(`${dbFile}.rekey`);
    });
    expect((await call("auth:changePassword", "old password", "new password")).error).toContain("was not changed");
    expect(fs.readFileSync(dbFile).equals(before)).toBe(true);
    expect(databaseFiles()).toEqual(["one-finance.db"]);
    expect(getSessionPassword()).toBe("old password");
  });

  it("changes nothing when the copy can't replace the original", async () => {
    const rename = fs.renameSync;
    vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (to === dbFile) throw new Error("EPERM");
      rename(from, to);
    });
    expect((await call("auth:changePassword", "old password", "new password")).success).toBe(false);
    expect(databaseFiles()).toEqual(["one-finance.db"]);
    await call("auth:lock");
    expect(await call("auth:unlock", "old password")).toEqual({ success: true });
  });

  it("removes a copy that a crash left behind", async () => {
    lockDatabase();
    fs.writeFileSync(`${dbFile}.rekey`, "half a copy");
    fs.writeFileSync(`${dbFile}.rekey-journal`, "");
    expect((await call("auth:unlock", "wrong")).success).toBe(false);
    expect(databaseFiles()).toHaveLength(3);
    expect(await call("auth:unlock", "old password")).toEqual({ success: true });
    expect(databaseFiles()).toEqual(["one-finance.db"]);
  });

  it("goes back to the password screen if the database can't be opened again", async () => {
    let changed = false;
    driver.failOn = (file, sql) => {
      changed ||= sql === "quick_check";
      return changed && file === "one-finance.db" && "SQLITE_IOERR";
    };
    expect(await call("auth:changePassword", "old password", "new password")).toEqual({ success: true });
    expect(isUnlocked()).toBe(false);
    expect(sent.map((s) => s.channel)).toContain("app-locked");
    expect(notices()).toEqual([expect.stringContaining("Unlock with the new password")]);
    driver.failOn = null;
    expect(await call("auth:unlock", "new password")).toEqual({ success: true });
  });

  it("still explains a failed change when that also locks the app", async () => {
    let failing = false;
    driver.failOn = (_file, sql) => (failing ||= sql.startsWith("rekey=")) && "SQLITE_IOERR";
    expect((await call("auth:changePassword", "old password", "new password")).success).toBe(false);
    expect(isUnlocked()).toBe(false);
    expect(notices()).toEqual([expect.stringContaining("was not changed")]);
    driver.failOn = null;
    expect(await call("auth:unlock", "old password")).toEqual({ success: true });
  });

  it("accepts the new password when saving failed after the change", async () => {
    failSavesFrom(2);
    expect(await call("auth:changePassword", "old password", "new password")).toEqual({ success: true });
    expect(notices()).toHaveLength(1);
    vi.restoreAllMocks();
    lockDatabase();
    expect((await call("auth:tryAutoUnlock")).success).toBe(false);
    expect((await call("auth:unlock", "old password")).success).toBe(false);
    expect(await call("auth:unlock", "new password")).toEqual({ success: true });
    expect(verifyPassword(readSecurity().verifier, "new password")).toBe(true);
  });

  it("accepts the new password after a crash right after the change", async () => {
    const before = fs.readFileSync(securityFile);
    await call("auth:changePassword", "old password", "new password");
    lockDatabase();
    fs.writeFileSync(securityFile, before);
    expect((await call("auth:unlock", "old password")).success).toBe(false);
    expect(await call("auth:unlock", "new password")).toEqual({ success: true });
  });
});

describe("locking", () => {
  beforeEach(() => call("auth:create", "password", "1w"));

  it("forgets the remembered key but keeps the chosen policy", async () => {
    await call("auth:lock");
    expect(readSecurity()).toMatchObject({ rememberedKey: null, rememberExpiry: null, rememberPolicy: "1w" });
    expect((await call("auth:tryAutoUnlock")).success).toBe(false);
  });

  it("deletes security.json when the key can't be cleared any other way", async () => {
    failSavesFrom(1);
    expect(await call("auth:lock")).toEqual({ success: true });
    expect(fs.existsSync(securityFile)).toBe(false);
    expect(notices()).toEqual([]);
    vi.restoreAllMocks();
    expect(await call("auth:unlock", "password")).toEqual({ success: true });
  });

  it("deletes security.json when it can't be read, since it may hold a key", async () => {
    const read = fs.readFileSync;
    vi.spyOn(fs, "readFileSync").mockImplementation(((file: string, ...rest: []) => {
      if (file === securityFile) throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });
      return read(file, ...rest);
    }) as typeof fs.readFileSync);
    await call("auth:lock");
    expect(fs.existsSync(securityFile)).toBe(false);
  });

  it("locks even when the key stays on disk, and says so", async () => {
    failSavesFrom(1);
    const remove = fs.rmSync;
    vi.spyOn(fs, "rmSync").mockImplementation((file, options) => {
      if (file === securityFile) throw new Error("EACCES");
      remove(file, options);
    });
    expect(await call("auth:lock")).toEqual({ success: true });
    expect(isUnlocked()).toBe(false);
    expect(notices()).toHaveLength(1);
  });
});

describe("the Stay Unlocked setting", () => {
  it("reports a failed save and keeps the old choice", async () => {
    await call("auth:create", "password", "1w");
    failSavesFrom(1);
    expect((await call("auth:setRememberPolicy", "session")).success).toBe(false);
    expect(notices()).toHaveLength(1);
    expect((await call("auth:getStatus")).rememberPolicy).toBe("1w");
  });

  it("asks for the password once the time is up", async () => {
    await call("auth:create", "password", "15m");
    lockDatabase();
    fs.writeFileSync(securityFile, JSON.stringify({ ...readSecurity(), rememberExpiry: Date.now() - 1 }));
    expect((await call("auth:tryAutoUnlock")).success).toBe(false);
    expect(readSecurity().rememberedKey).toBeNull();
  });

  it("turns off without an error when the keychain can't be used", async () => {
    await call("auth:create", "password", "1w");
    await call("auth:lock");
    keyring.available = false;
    fs.rmSync(securityFile);
    expect(await call("auth:unlock", "password", "1w")).toEqual({ success: true });
    expect(readSecurity()).toMatchObject({ rememberedKey: null, rememberPolicy: "session" });
    expect(verifyPassword(readSecurity().verifier, "password")).toBe(true);
    expect((await call("auth:getStatus")).canRemember).toBe(false);
    expect(notices()).toEqual([]);
  });
});

it("deleting the database starts over at the create screen", async () => {
  registerIpcHandlers();
  await call("auth:create", "password", "1w");
  expect(await call("system:deleteDatabase")).toBe(true);
  expect(databaseFiles()).toEqual([]);
  expect(fs.existsSync(securityFile)).toBe(false);
  expect(await call("auth:getStatus")).toMatchObject({ hasMasterPassword: false, isUnlocked: false });
});

describe("while the keychain is slow to answer", () => {
  it("unlocks without waiting for it", async () => {
    const answer = slowKeychain();
    expect(await call("auth:create", "password", "1w")).toEqual({ success: true });
    expect(readSecurity()).toMatchObject({ verifier: expect.any(String), rememberedKey: null });
    answer();
    await call("auth:getStatus");
    expect(readSecurity()).toMatchObject({ rememberPolicy: "1w", rememberedKey: expect.any(String) });
  });

  it("doesn't bring back a key that a lock just cleared", async () => {
    await call("auth:create", "password", "session");
    const answer = slowKeychain();
    const change = call("auth:setRememberPolicy", "1w");
    await call("auth:lock");
    await call("auth:unlock", "password", "session");
    answer();
    await change;
    expect(readSecurity()).toMatchObject({ rememberPolicy: "session", rememberedKey: null });
  });

  it("keeps the last Stay Unlocked choice", async () => {
    await call("auth:create", "password", "session");
    const answer = slowKeychain();
    const first = call("auth:setRememberPolicy", "1w");
    await call("auth:setRememberPolicy", "session");
    answer();
    await first;
    expect(readSecurity()).toMatchObject({ rememberPolicy: "session", rememberedKey: null });
  });

  it("doesn't change the password if the app locks first", async () => {
    await call("auth:create", "old password", "1w");
    const answer = slowKeychain();
    const change = call("auth:changePassword", "old password", "new password");
    await call("auth:lock");
    answer();
    expect((await change).success).toBe(false);
    expect((await call("auth:unlock", "new password")).success).toBe(false);
    expect(await call("auth:unlock", "old password")).toEqual({ success: true });
  });

  it("doesn't change the password if Stay Unlocked changes first", async () => {
    await call("auth:create", "old password", "1w");
    const answer = slowKeychain();
    const change = call("auth:changePassword", "old password", "new password");
    await call("auth:setRememberPolicy", "session");
    answer();
    expect((await change).success).toBe(false);
    expect(getSessionPassword()).toBe("old password");
    expect(readSecurity()).toMatchObject({ rememberPolicy: "session", rememberedKey: null });
  });

  it("keeps the Stay Unlocked choice for the next unlock when no answer came", async () => {
    await call("auth:create", "password", "1w");
    await call("auth:lock");
    vi.useFakeTimers();
    const answer = slowKeychain();
    expect(await handlers.get("auth:unlock")!({}, "password", "1w")).toEqual({ success: true });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(readSecurity()).toMatchObject({ rememberPolicy: "1w", rememberedKey: null });
    vi.useRealTimers();
    answer();
    await call("auth:lock");
    await call("auth:unlock", "password", "1w");
    expect(readSecurity()).toMatchObject({ rememberPolicy: "1w", rememberedKey: expect.any(String) });
  });

  it("stays locked if the key ran out in the meantime", async () => {
    await call("auth:create", "password", "15m");
    lockDatabase();
    const answer = slowKeychain();
    const auto = handlers.get("auth:tryAutoUnlock")!();
    fs.writeFileSync(securityFile, JSON.stringify({ ...readSecurity(), rememberExpiry: Date.now() - 1 }));
    answer();
    expect((await auto).success).toBe(false);
    expect(isUnlocked()).toBe(false);
  });
});
