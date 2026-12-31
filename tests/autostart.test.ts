import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const electron = vi.hoisted(() => ({ appData: "", isPackaged: true }));
vi.mock("electron", () => ({
  app: {
    get isPackaged() { return electron.isPackaged; },
    getPath: () => electron.appData,
    getAppPath: () => "/work/one finance",
  },
}));

import { applyOpenAtLogin, refreshLinuxEntry } from "../electron/autostart";

const file = () => path.join(electron.appData, "autostart", "one-finance.desktop");
const execLine = () => fs.readFileSync(file(), "utf-8").split("\n").find((line) => line.startsWith("Exec="));

/** Pretends to run from an AppImage, which mounts itself in a new temporary folder each time. */
function runAppImage(appImage: string, mount = "/tmp/.mount_OneFinAbC123") {
  vi.stubEnv("APPIMAGE", appImage);
  vi.stubEnv("APPDIR", mount);
  process.execPath = `${mount}/onefinance`;
}

const { execPath, platform } = process;
beforeEach(() => {
  electron.appData = fs.mkdtempSync(path.join(os.tmpdir(), "onefinance-autostart-"));
  electron.isPackaged = true;
  Object.defineProperty(process, "platform", { value: "linux" });
  process.execPath = "/opt/OneFinance/onefinance";
  vi.stubEnv("APPIMAGE", undefined);
  vi.stubEnv("APPDIR", undefined);
});
afterEach(() => {
  process.execPath = execPath;
  Object.defineProperty(process, "platform", { value: platform });
  vi.unstubAllEnvs();
  fs.rmSync(electron.appData, { recursive: true });
});

describe("Start on Login on Linux", () => {
  it("starts the AppImage file, not the temporary folder it runs from", () => {
    runAppImage("/home/me/Apps/OneFinance-Linux-2.2.0.AppImage");
    applyOpenAtLogin(true);
    expect(execLine()).toBe('Exec="/home/me/Apps/OneFinance-Linux-2.2.0.AppImage"');
    applyOpenAtLogin(false);
    expect(fs.existsSync(file())).toBe(false);
  });

  it("recognizes the AppImage when its temporary folder is behind a symlink", () => {
    const real = path.join(electron.appData, "real");
    fs.mkdirSync(real);
    fs.symlinkSync(real, path.join(electron.appData, "link"));
    runAppImage("/home/me/OneFinance.AppImage", path.join(electron.appData, "link"));
    process.execPath = path.join(fs.realpathSync(real), "onefinance");
    applyOpenAtLogin(true);
    expect(execLine()).toBe('Exec="/home/me/OneFinance.AppImage"');
  });

  it("ignores the variables of another AppImage", () => {
    vi.stubEnv("APPIMAGE", "/home/me/Apps/Editor.AppImage");
    vi.stubEnv("APPDIR", "/tmp/.mount_EditorXyZ987");
    applyOpenAtLogin(true);
    expect(execLine()).toBe('Exec="/opt/OneFinance/onefinance"');
  });

  it("adds the project path in development", () => {
    electron.isPackaged = false;
    applyOpenAtLogin(true);
    expect(execLine()).toBe('Exec="/opt/OneFinance/onefinance" "/work/one finance"');
  });

  it("escapes characters that mean something in a .desktop file", () => {
    runAppImage("/home/me/100% $mine `x` \"y\" \\z.AppImage");
    applyOpenAtLogin(true);
    expect(execLine()).toBe('Exec="/home/me/100%% \\\\$mine \\\\`x\\\\` \\\\"y\\\\" \\\\\\\\z.AppImage"');
  });
});

describe("refreshing the entry at startup", () => {
  it("follows the AppImage to a new version, and repairs the path that v2.1.0 saved", () => {
    runAppImage("/home/me/OneFinance-Linux-2.2.0.AppImage");
    applyOpenAtLogin(true);
    fs.writeFileSync(file(), fs.readFileSync(file(), "utf-8").replace(/^Exec=.*$/m, 'Exec="/tmp/.mount_OneFinOld111/onefinance"'));
    refreshLinuxEntry();
    expect(execLine()).toBe('Exec="/home/me/OneFinance-Linux-2.2.0.AppImage"');

    const before = fs.readFileSync(file(), "utf-8");
    runAppImage("/home/me/$&new 100%/OneFinance-Linux-2.3.0.AppImage", "/tmp/.mount_OneFinZZZ999");
    refreshLinuxEntry();
    expect(execLine()).toBe('Exec="/home/me/\\\\$&new 100%%/OneFinance-Linux-2.3.0.AppImage"');
    expect(fs.readFileSync(file(), "utf-8").split("\n")).toHaveLength(before.split("\n").length);
    refreshLinuxEntry();
    runAppImage("/home/me/OneFinance-Linux-2.2.0.AppImage");
    refreshLinuxEntry();
    expect(fs.readFileSync(file(), "utf-8")).toBe(before);
  });

  it("leaves an entry alone that the user removed or changed", () => {
    runAppImage("/home/me/OneFinance.AppImage");
    refreshLinuxEntry();
    expect(fs.existsSync(file())).toBe(false);

    applyOpenAtLogin(true);
    const custom = fs.readFileSync(file(), "utf-8")
      .replace(/^Exec=.*$/m, 'Exec="/opt/old/onefinance" --no-sandbox')
      .replace("enabled=true", "enabled=false");
    fs.writeFileSync(file(), custom);
    refreshLinuxEntry();
    expect(fs.readFileSync(file(), "utf-8")).toBe(custom);
  });
});
