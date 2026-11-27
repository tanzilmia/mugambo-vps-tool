import { makeApp } from "./app.ts";
import { loadConfig } from "./config.ts";

process.umask(0o077);
const config = loadConfig();
const app = makeApp(config);
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => { void app.close().finally(() => process.exit(0)); });
}
try {
  await app.listen({ host: "127.0.0.1", port: config.apiPort });
  console.log(`Mugambo API listening on 127.0.0.1:${config.apiPort}`);
} catch {
  console.error("Mugambo could not bind its local API port. Check whether it is already running.");
  await app.close();
  process.exitCode = 1;
}
