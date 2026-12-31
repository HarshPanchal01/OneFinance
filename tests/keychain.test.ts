import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const keychain = vi.hoisted(() => ({ available: true, mark: "v11", ready: Promise.resolve() }));
vi.mock("electron", () => ({
  safeStorage: {
    isAsyncEncryptionAvailable: async () => keychain.available,
    encryptStringAsync: async (text: string) => {
      await keychain.ready;
      if (keychain.mark === "broken") throw new Error("Encryption is temporarily unavailable");
      return Buffer.from(`${keychain.mark}${text}`);
    },
    decryptStringAsync: async (data: Buffer) => ({ result: data.toString().slice(3), shouldReEncrypt: false }),
  },
}));

import { canRemember, openWithKeychain, sealWithKeychain } from "../electron/keychain";

const { platform } = process;
const setPlatform = (value: string) => Object.defineProperty(process, "platform", { value });

beforeEach(() => {
  Object.assign(keychain, { available: true, mark: "v11", ready: Promise.resolve() });
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  setPlatform(platform);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("encrypting with the OS keychain", () => {
  // Electron 45 says encryption is available on Linux even when all it has is "v10",
  // a key that anyone can look up.
  it.each([
    ["linux", "v10", false],
    ["linux", "v11", true],
    ["linux", "v12", true],
    ["linux", "v13", false],
    ["darwin", "v10", true],
    ["win32", "v10", true],
  ])("on %s with a %s key: %s", async (os, mark, safe) => {
    setPlatform(os);
    keychain.mark = mark;
    expect(await canRemember()).toBe(safe);
    expect((await sealWithKeychain("pâss")) !== null).toBe(safe);
  });

  it("can be opened again", async () => {
    expect(await openWithKeychain((await sealWithKeychain("it's a pâss"))!)).toBe("it's a pâss");
  });

  it("is off when the keychain is missing or fails", async () => {
    keychain.available = false;
    expect(await canRemember()).toBe(false);
    expect(await sealWithKeychain("secret")).toBeNull();
    Object.assign(keychain, { available: true, mark: "broken" });
    expect(await canRemember()).toBe(false);
    expect(await sealWithKeychain("secret")).toBeNull();
  });

  it("doesn't wait forever for an answer, and works again once it came", async () => {
    vi.useFakeTimers();
    let answer = () => {};
    keychain.ready = new Promise((done) => { answer = done; });
    const first = canRemember();
    await vi.advanceTimersByTimeAsync(29_000);
    expect(await Promise.race([first, "still waiting"])).toBe("still waiting");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await first).toBe(false);
    // The next question doesn't wait again.
    expect(await canRemember()).toBe(false);
    answer();
    await vi.advanceTimersByTimeAsync(0);
    expect(await canRemember()).toBe(true);
  });
});
