import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";

try {
  writeFileSync(".env", [
    "# Local fixture only. This file is ignored by Git.",
    `MUGAMBO_FIXTURE_PASSWORD=${randomBytes(24).toString("base64url")}`,
    "MUGAMBO_TEST_TARGETS=127.0.0.1:2222",
    "",
  ].join("\n"), { flag: "wx", mode: 0o600 });
  console.log("Created .env with a fixture-only password. Start it with pnpm fixture:up.");
} catch (error) {
  if (error.code !== "EEXIST") throw error;
  console.log(".env already exists. Keep its settings and fill in MUGAMBO_FIXTURE_PASSWORD if needed.");
}
