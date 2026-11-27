import { spawnSync } from "node:child_process";

const { MUGAMBO_FIXTURE_PASSWORD: _fixture, MUGAMBO_OWNER_KEY: _owner, ...env } = process.env;
env.NEXT_TELEMETRY_DISABLED ??= "1";
const result = spawnSync(process.execPath, ["node_modules/next/dist/bin/next", "build"], {
  cwd: "apps/web", stdio: "inherit", env,
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
