import { describe, it, expect } from "vitest";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { isHttpsUrl, isInFolder, isOwnPage } from "../electron/navigation";

it("only https links count as links", () => {
  expect(isHttpsUrl("https://finance.yahoo.com/quote/AAPL")).toBe(true);
  for (const url of ["http://example.com", "file:///etc/passwd", "javascript:alert(1)", "smb://host/x", "mailto:a@b.c", "ms-settings:", "https", "", " "]) {
    expect(isHttpsUrl(url), url).toBe(false);
  }
});

it("only the app's own files can be loaded", () => {
  const folder = path.resolve("/opt/One #1 50% [é]/app.asar/dist");
  const url = (...parts: string[]) => pathToFileURL(path.join(folder, ...parts)).href;
  expect(isInFolder(url("assets", "index-1.js"), folder)).toBe(true);
  expect(isInFolder(url("index.html") + "?a#b", folder)).toBe(true);
  for (const other of [url(".."), url("..", "package.json"), url("..", "dist-electron", "main.js"), `${url()}/%2e%2e/x.js`, "file:///etc/passwd", "file://server/share/x.png", "file:"]) {
    expect(isInFolder(other, folder), other).toBe(false);
  }
});

describe("the app's own page", () => {
  it.each([
    ["file:///opt/OneFinance/dist/index.html", true],
    ["file:///opt/OneFinance/dist/index.html#top", true],
    ["file:///opt/OneFinance/dist/other.html", false],
    ["file://server/opt/OneFinance/dist/index.html", false],
    ["file:///home/me/dropped.html", false],
    ["https://example.com/opt/OneFinance/dist/index.html", false],
    ["nonsense", false],
  ])("installed: %s", (url, own) => {
    expect(isOwnPage(url, "file:///opt/OneFinance/dist/index.html")).toBe(own);
  });

  it.each([
    ["http://localhost:5173/", true],
    ["http://localhost:5173/index.html", true],
    ["http://localhost:51730/", false],
    ["http://localhost:5173.example.com/", false],
    ["file:///home/me/dropped.html", false],
  ])("in development: %s", (url, own) => {
    expect(isOwnPage(url, "http://localhost:5173/")).toBe(own);
  });
});
