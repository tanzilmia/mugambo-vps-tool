import { resolve } from "node:path";
import { limits } from "@mugambo/shared";
import { parseTestTargets } from "@mugambo/server-ops";

export function integer(raw: string | undefined, fallback: number, min: number, max: number) {
  if (raw === undefined || raw === "") return fallback;
  if (!/^\d+$/.test(raw) || Number(raw) < min || Number(raw) > max) throw new Error("An integer configuration value is out of range.");
  return Number(raw);
}

export function loadConfig(env = process.env) {
  const key = env.MUGAMBO_OWNER_KEY;
  if (!key || !/^[a-zA-Z\d_-]{32,128}$/.test(key)) throw new Error("Use pnpm dev or set a random MUGAMBO_OWNER_KEY (32–128 URL-safe characters).");
  return {
    ownerKey: key,
    webPort: integer(env.MUGAMBO_WEB_PORT, 3030, 1024, 65535),
    apiPort: integer(env.MUGAMBO_API_PORT, 3031, 1024, 65535),
    dataDirectory: resolve(env.MUGAMBO_DATA_DIR || ".mugambo"),
    testTargets: parseTestTargets(env.MUGAMBO_TEST_TARGETS),
    maxFileBytes: integer(env.MUGAMBO_MAX_FILE_BYTES, limits.fileBytes, 1, 100 * 1024 * 1024),
  };
}

export type Config = ReturnType<typeof loadConfig>;
