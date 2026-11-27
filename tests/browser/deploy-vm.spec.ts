import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";

test("M2 dashboard reloads during a real deployment and opens its authorized browser preview", async ({ page, baseURL }) => {
  test.skip(process.env.MUGAMBO_BROWSER_M2 !== "1", "Opt in with a real disposable Ubuntu VM.");
  test.setTimeout(650_000);
  const username = process.env.MUGAMBO_M2_USER;
  const fingerprint = process.env.MUGAMBO_M2_FINGERPRINT;
  const keyfile = process.env.MUGAMBO_M2_KEY_FILE;
  const repository = process.env.MUGAMBO_M2_NODE_REPO || process.env.MUGAMBO_M2_NEXT_REPO;
  const fixture = process.env.MUGAMBO_M2_NODE_REPO ? "NODE" : "NEXT";
  const branch = process.env[`MUGAMBO_M2_${fixture}_BRANCH`] || "main";
  const directory = process.env[`MUGAMBO_M2_${fixture}_DIR`] || "";
  const health = process.env[`MUGAMBO_M2_${fixture}_HEALTH`] || "/";
  if (!username || !fingerprint || !keyfile || !repository) throw new Error("Set VM connection and sample repo variables first.");
  const host = process.env.MUGAMBO_M2_HOST || "127.0.0.1";
  const port = Number(process.env.MUGAMBO_M2_PORT || 2232);
  const local = { origin: baseURL! };
  const login = await page.request.post("/api/session", { headers: local, data: { key: process.env.MUGAMBO_BROWSER_OWNER_KEY } });
  expect(login.status()).toBe(200);
  const headers = { ...local, "X-Mugambo-CSRF": (await login.json()).csrf };
  const inspect = await page.request.post("/api/connection/verify", { headers, data: { host, username, port } });
  expect(inspect.status()).toBe(200);
  const proof = await inspect.json();
  expect(proof.fingerprint).toBe(fingerprint);
  const connected = await page.request.post("/api/connection", { headers, data: {
    token: proof.token, verified: true, privateKey: await readFile(keyfile, "utf8"), passphrase: process.env.MUGAMBO_M2_KEY_PASSPHRASE,
  } });
  expect(connected.status()).toBe(200);

  await page.goto("/?view=deploy");
  await expect(page.getByRole("heading", { name: "Ready to deploy" })).toBeVisible({ timeout: 35_000 });
  await page.getByRole("button", { name: "New deployment" }).click();
  await page.getByLabel("Repository URL").fill(repository);
  await page.getByLabel("Branch", { exact: true }).fill(branch);
  if (directory) await page.getByLabel("App directory (optional)").fill(directory);
  await page.getByRole("button", { name: "Inspect repository" }).click();
  await expect(page.getByText(/npm lockfile found/)).toBeVisible({ timeout: 35_000 });
  await page.getByLabel("HTTP health path").fill(health);
  await page.getByRole("button", { name: "Review deployment" }).click();
  await expect(page.getByRole("heading", { name: "Review deployment" })).toBeVisible({ timeout: 35_000 });
  await page.getByRole("button", { name: "Deploy this commit" }).click();
  await expect(page).toHaveURL(/project=[a-f0-9]{24}/);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Project releases" })).toBeVisible({ timeout: 35_000 });
  await expect(page.getByRole("button", { name: "Open preview" })).toBeEnabled({ timeout: 590_000 });
  await expect(page.getByText("Healthy candidate activated.", { exact: false })).toBeVisible();
  const newTab = page.waitForEvent("popup");
  await page.getByRole("button", { name: "Open preview" }).click();
  const preview = await newTab;
  await expect(preview).toHaveURL(/^http:\/\/localhost:\d+\/$/, { timeout: 20_000 });
  await expect(preview.locator("body")).not.toContainText("Open this preview from the authenticated Mugambo dashboard.");
  if (process.env.MUGAMBO_M2_PREVIEW_TEXT) await expect(preview.locator("body")).toContainText(process.env.MUGAMBO_M2_PREVIEW_TEXT);
});
