import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { expect, test } from "@playwright/test";

test("connects to Ubuntu, uploads real bytes, reloads, downloads and removes the test folder", async ({ page }) => {
  const password = process.env.MUGAMBO_FIXTURE_PASSWORD;
  const ownerKey = process.env.MUGAMBO_BROWSER_OWNER_KEY;
  if (!password || !ownerKey) throw new Error("Start the Ubuntu fixture and configure the browser owner key.");
  const folder = "browser-" + randomBytes(6).toString("hex");
  const fileName = "saved-sample.bin";
  const contents = randomBytes(12 * 1024 * 1024 + 11);
  const digest = createHash("sha256").update(contents).digest("hex");
  const capture = process.env.MUGAMBO_CAPTURE_WALKTHROUGH === "1";

  await page.goto("/#owner=" + ownerKey);
  await expect(page.getByRole("heading", { name: "Connect your server" })).toBeVisible();
  await expect(page).not.toHaveURL(/#owner=/);
  await expect(page.getByLabel("Server password")).toHaveCount(0);
  if (capture) await page.screenshot({ path: "output/playwright/connect.png" });
  await page.getByLabel("Server address").fill("127.0.0.1");
  await page.getByLabel("SSH username").fill("mugambo");
  await page.getByText("Advanced settings").click();
  await page.getByLabel("SSH port").fill("2222");
  await page.getByRole("button", { name: "Check server fingerprint" }).click();
  await expect(page.getByRole("heading", { name: "Verify your server" })).toBeVisible();
  await expect(page.getByLabel("Server password")).toBeDisabled();
  await page.getByRole("checkbox", { name: "I verified that the fingerprint matches" }).check();
  await page.getByLabel("Server password").fill(password);
  await page.getByRole("button", { name: "Connect server" }).click();

  await expect(page.getByRole("heading", { name: "Server overview" })).toBeVisible();
  await expect(page.getByText(/Ubuntu 24\.04/).first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "Readiness checks" })).toBeVisible();
  if (capture) await page.screenshot({ path: "output/playwright/overview.png", fullPage: true });
  await page.getByRole("button", { name: "Manage files" }).click();
  await expect(page.getByRole("heading", { name: "Manage files" })).toBeVisible();
  await page.getByRole("button", { name: "New folder" }).click();
  await page.getByRole("textbox", { name: "Folder name" }).fill(folder);
  await page.getByRole("button", { name: "Create folder", exact: true }).click();
  await page.getByRole("button", { name: folder, exact: true }).click();

  await page.getByLabel("Choose a file to upload").setInputFiles({ name: fileName, mimeType: "application/octet-stream", buffer: contents });
  await expect(page.getByText(`Uploaded ${fileName}.`, { exact: true })).toBeVisible({ timeout: 28_000 });
  await page.reload();
  await expect(page.getByRole("cell", { name: /12 MiB/i })).toBeVisible();
  await expect(page.getByRole("rowheader", { name: fileName })).toBeVisible();
  if (capture) await page.screenshot({ path: "output/playwright/files.png" });

  const received = page.waitForEvent("download");
  await page.getByRole("link", { name: "Download " + fileName }).click();
  const download = await received;
  expect(download.suggestedFilename()).toBe(fileName);
  const filePath = await download.path();
  if (!filePath) throw new Error("Browser download did not complete.");
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  expect(hash.digest("hex")).toBe(digest);

  await page.getByRole("button", { name: "Delete " + fileName }).click();
  await expect(page.getByRole("dialog", { name: "Preview deletion" })).toContainText(fileName);
  await page.getByRole("button", { name: "Delete permanently" }).click();
  await expect(page.getByRole("heading", { name: "This folder is empty" })).toBeVisible();
  await page.getByRole("button", { name: "Server workspace", exact: true }).click();
  await page.getByRole("button", { name: "Delete " + folder }).click();
  await page.getByRole("button", { name: "Delete permanently" }).click();
  await expect(page.getByRole("rowheader", { name: folder })).toHaveCount(0);
  await page.getByRole("button", { name: "Disconnect" }).click();
  await expect(page.getByRole("heading", { name: "Connect your server" })).toBeVisible();
});
