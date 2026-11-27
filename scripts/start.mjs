import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";

const mode = process.argv[2] === "start" ? "start" : "dev";
const ownerKey = process.env.MUGAMBO_OWNER_KEY || randomBytes(32).toString("base64url");
const web = process.env.MUGAMBO_WEB_PORT || "3030";
const api = process.env.MUGAMBO_API_PORT || "3031";
if (![web, api].every((port) => /^\d+$/.test(port) && +port >= 1024 && +port <= 65535) || +web === +api || !/^[A-Za-z0-9_-]{32,128}$/.test(ownerKey)) {
  console.error("Check .env. The web and API need two different local ports and the owner key must be URL-safe.");
  process.exit(1);
}

const { MUGAMBO_FIXTURE_PASSWORD: _fixture, MUGAMBO_OWNER_KEY: _owner, ...publicEnv } = process.env;
publicEnv.NEXT_TELEMETRY_DISABLED ??= "1";
publicEnv.MUGAMBO_WEB_PORT = String(+web);
publicEnv.MUGAMBO_API_PORT = String(+api);
const children = [
  spawn(process.execPath, ["apps/api/src/main.ts"], { stdio: "inherit", env: { ...publicEnv, MUGAMBO_OWNER_KEY: ownerKey } }),
  spawn(process.execPath, ["server.mjs"], { cwd: "apps/web", stdio: "inherit", env: { ...publicEnv, NODE_ENV: mode === "start" ? "production" : "development" } }),
];
let stopping = false;
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill("SIGTERM");
  const timer = setTimeout(() => { for (const child of children) child.kill("SIGKILL"); }, 3000);
  timer.unref();
  process.exitCode = code;
}
process.once("SIGINT", () => stop());
process.once("SIGTERM", () => stop());
for (const child of children) {
  child.once("error", () => stop(1));
  child.once("exit", (code) => stop(code || 1));
}
if (process.env.MUGAMBO_NO_ACCESS_LINK !== "1") {
  console.log(`\nOpen Mugambo with this private local owner link:\nhttp://127.0.0.1:${+web}/#owner=${ownerKey}\n`);
}
