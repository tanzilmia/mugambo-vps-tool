import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "@playwright/test";

const webPort = process.env.MUGAMBO_BROWSER_WEB_PORT ?? "3040";
const apiPort = process.env.MUGAMBO_BROWSER_API_PORT ?? "3041";
const web = `http://127.0.0.1:${webPort}`;
const key = process.env.MUGAMBO_BROWSER_OWNER_KEY ||= randomBytes(32).toString("base64url");

export default defineConfig({
  testDir: "./tests/browser",
  workers: 1,
  timeout: 80_000,
  reporter: "list",
  use: {
    baseURL: web, acceptDownloads: true,
    channel: process.env.MUGAMBO_BROWSER_CHANNEL || undefined,
    trace: "off", screenshot: "off", video: "off",
  },
  webServer: {
    command: process.env.MUGAMBO_BROWSER_PRODUCTION === "1" ? "pnpm start" : "pnpm dev",
    url: web + "/api/health",
    timeout: 60_000,
    env: {
      MUGAMBO_WEB_PORT: webPort, MUGAMBO_API_PORT: apiPort, MUGAMBO_OWNER_KEY: key, MUGAMBO_NO_ACCESS_LINK: "1",
      MUGAMBO_DATA_DIR: join(tmpdir(), "mugambo-browser-" + randomBytes(8).toString("hex")),
      MUGAMBO_TEST_TARGETS: process.env.MUGAMBO_BROWSER_M2 === "1"
        ? (process.env.MUGAMBO_M2_TEST_TARGETS ?? "127.0.0.1:2222,127.0.0.1:2232") : "127.0.0.1:2222",
      NEXT_TELEMETRY_DISABLED: "1",
    },
    reuseExistingServer: false,
  },
});
