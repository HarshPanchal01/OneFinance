import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const root = path.join(__dirname, "..");
const config = JSON.parse(fs.readFileSync(path.join(root, "electron-builder.json"), "utf-8"));
const DRIVER = "node_modules/better-sqlite3-multiple-ciphers/prebuilds";

it("never compiles the driver", () => {
  expect(config.npmRebuild).toBe(false);
  expect(fs.readFileSync(path.join(root, ".npmrc"), "utf-8")).toMatch(/^ignore-scripts=true$/m);
});

it("leaves the sandbox on in the Linux app menu entry", () => {
  expect(config.linux.executableArgs).toEqual([]); // the default is --no-sandbox
});

it("names the Linux window like its app menu entry, so docks don't show it twice", () => {
  const { name, desktopName } = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf-8"));
  expect(desktopName).toBe(`${name}.desktop`); // Electron and electron-builder both read this
});

// The driver brings a binary for every platform, and each installer ships only its own.
describe.each([
  { section: "linux", platform: "linux", archs: ["x64"] },
  { section: "win", platform: "win32", archs: ["x64"] },
  { section: "mac", platform: "darwin", archs: ["x64", "arm64"] },
])("the $section package", ({ section, platform, archs }) => {
  it("leaves out only the other platforms' binaries", () => {
    // Without a pattern to include, electron-builder packs the whole project folder.
    // The platform is spelled out because its ${platform} is the computer doing the build.
    expect(config[section].files).toEqual(["package.json", `!**/${DRIVER}/!(${platform}-\${arch}).node`]);
  });

  it.each(archs)("has a binary to ship for %s", (arch) => {
    expect(fs.existsSync(path.join(root, DRIVER, `${platform}-${arch}.node`))).toBe(true);
  });
});
