import { defineConfig, type Plugin } from "vite";
import path from "node:path";
import electron from "vite-plugin-electron/simple";
import vue from "@vitejs/plugin-vue";

// The Electron main/preload bundles are built by vite-plugin-electron with their
// own nested Vite config, which doesn't inherit the top-level resolve.alias — so
// the `@` alias must be declared for them too (needed once electron imports
// runtime values, not just erased types, from `@/`).
const alias = { "@": path.resolve(__dirname, "./src") };

// The page can only run its own scripts and can't contact anything, so injected text could
// not send data out. For file: addresses this also needs restrictFiles (electron/navigation.ts). PrimeVue and Vue set styles at runtime, which needs 'unsafe-inline'.
// Left out of development, where Vite needs inline scripts and a WebSocket.
const contentSecurityPolicy: Plugin = {
  name: "content-security-policy",
  apply: "build",
  transformIndexHtml: () => [
    {
      tag: "meta",
      attrs: {
        "http-equiv": "Content-Security-Policy",
        content:
          "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'none'",
      },
      injectTo: "head-prepend",
    },
  ],
};

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [
    contentSecurityPolicy,
    vue(),
    electron({
      main: {
        // Shortcut of `build.lib.entry`.
        entry: "electron/main.ts",
        vite: {
          resolve: { alias },
          build: {
            rollupOptions: {
              external: ["better-sqlite3-multiple-ciphers"],
            },
          },
        },
      },
      preload: {
        // Shortcut of `build.rollupOptions.input`.
        // Preload scripts may contain Web assets, so use the `build.rollupOptions.input` instead `build.lib.entry`.
        input: path.join(__dirname, "electron/preload.ts"),
        vite: {
          resolve: { alias },
        },
      },
      // Ployfill the Electron and Node.js API for Renderer process.
      // If you want use Node.js in Renderer process, the `nodeIntegration` needs to be enabled in the Main process.
      // See 👉 https://github.com/electron-vite/vite-plugin-electron-renderer
      renderer:
        process.env.NODE_ENV === "test"
          ? // https://github.com/electron-vite/vite-plugin-electron-renderer/issues/78#issuecomment-2053600808
            undefined
          : {},
    }),
  ],
  resolve: {
    alias,
  },
});
