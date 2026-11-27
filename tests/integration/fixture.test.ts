import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import type { Client, SFTPWrapper } from "ssh2";
import { connectVerified } from "@mugambo/server-ops";
import { makeApp } from "../../apps/api/src/app.ts";
import { loadConfig } from "../../apps/api/src/config.ts";
import { openTargets } from "../../apps/api/src/targets.ts";

test("Ubuntu OpenSSH fixture: verified connection, readiness, SFTP boundaries and persistence", { timeout: 45_000 }, async () => {
  const password = process.env.MUGAMBO_FIXTURE_PASSWORD;
  assert(password, "Fixture not configured. Run pnpm fixture:init and pnpm fixture:up.");
  const data = await mkdtemp(join(tmpdir(), "mugambo-fixture-test-"));
  const ownerKey = randomBytes(32).toString("base64url");
  const config = loadConfig({
    MUGAMBO_OWNER_KEY: ownerKey, MUGAMBO_DATA_DIR: data,
    MUGAMBO_TEST_TARGETS: "127.0.0.1:2222,127.0.0.1:2239",
    MUGAMBO_MAX_FILE_BYTES: "32768",
  });
  const app = makeApp(config);
  const fixture = { host: "127.0.0.1", port: 2222, username: "mugambo" };
  const root = "/home/mugambo/.mugambo/workspace";
  const folder = "test-" + randomBytes(6).toString("hex");
  const outside = "/home/mugambo/" + folder + "-outside";
  const remoteDir = `${root}/${folder}`;
  let admin: Client | undefined;
  let sftp: SFTPWrapper | undefined;
  const local = { host: "127.0.0.1:3031", origin: "http://127.0.0.1:3030" };
  const fs = <T>(call: (cb: (error: Error | null | undefined, value: T) => void) => void) => new Promise<T>((resolve, reject) => call((error, value) => error ? reject(error) : resolve(value)));
  const done = (call: (cb: (error?: Error | null) => void) => void) => new Promise<void>((resolve, reject) => call((error) => error ? reject(error) : resolve()));
  const query = (path: string, name: string) => new URLSearchParams({ path, name }).toString();
  try {
    const login = await app.inject({ method: "POST", url: "/api/session", headers: local, payload: { key: ownerKey } });
    assert.equal(login.statusCode, 200);
    const headers = { ...local, cookie: String(login.headers["set-cookie"]).split(";")[0], "x-mugambo-csrf": login.json().csrf as string };

    async function verify(known: boolean) {
      const response = await app.inject({ method: "POST", url: "/api/connection/verify", headers, payload: fixture });
      assert.equal(response.statusCode, 200, response.body);
      const parsed = response.json();
      assert.equal(parsed.known, known);
      assert.match(parsed.fingerprint, /^SHA256:[\w+/]{43}$/);
      return parsed as { token: string; fingerprint: string };
    }
    async function connect(token: string, pass: string) {
      return app.inject({ method: "POST", url: "/api/connection", headers, payload: { token, verified: true, password: pass } });
    }
    const unavailable = await app.inject({ method: "POST", url: "/api/connection/verify", headers, payload: { ...fixture, port: 2239 } });
    assert.equal(unavailable.json().error.code, "TARGET_UNREACHABLE");
    const initial = await verify(false);
    const bad = await connect(initial.token, randomBytes(24).toString("hex"));
    assert.equal(bad.json().error.code, "AUTH_FAILED");
    assert.equal((await connect(initial.token, password)).json().error.code, "VERIFY_FIRST");

    const valid = await verify(false);
    assert.equal((await connect(valid.token, password)).statusCode, 200);
    const result = (await app.inject({ method: "GET", url: "/api/overview", headers })).json();
    assert.match(result.os, /Ubuntu 24\.04/);
    assert(["aarch64", "x86_64"].includes(result.architecture));
    assert(result.ramBytes > 0 && result.diskTotalBytes > 0);
    assert.equal(result.workspace, "ready");
    assert.equal(result.checks.find((row: { id: string }) => row.id === "git")?.status, "passed");
    assert.equal(result.checks.find((row: { id: string }) => row.id === "docker")?.status, "needs_action");

    const command = (method: "POST" | "DELETE" | "PATCH", url: string, payload?: object) => app.inject({ method, url, headers, payload });
    const mkdir = await command("POST", "/api/files/folder", { path: "", name: folder });
    assert.equal(mkdir.statusCode, 201, mkdir.body);
    admin = await connectVerified(fixture, fixture.host, valid.fingerprint, password);
    const remote = await fs<SFTPWrapper>((cb) => admin!.sftp(cb));
    sftp = remote;
    await done((cb) => remote.mkdir(outside, { mode: 0o700 }, cb));
    await done((cb) => remote.writeFile(outside + "/keep.txt", Buffer.from("outside unchanged"), cb));
    await done((cb) => remote.symlink(outside, remoteDir + "/escape-dir", cb));
    await done((cb) => remote.symlink(outside + "/keep.txt", remoteDir + "/escape-file", cb));
    await done((cb) => remote.mkdir(remoteDir + "/shared", { mode: 0o700 }, cb));
    await done((cb) => remote.chmod(remoteDir + "/shared", 0o777, cb));
    const list = (path = folder) => app.inject({ method: "GET", url: "/api/files?" + new URLSearchParams({ path }), headers });
    const get = (path: string, name: string) => app.inject({ method: "GET", url: "/api/files/download?" + query(path, name), headers });
    const put = (path: string, name: string, contents: Buffer) => app.inject({
      method: "PUT", url: "/api/files/upload?" + query(path, name), headers: { ...headers, "content-type": "application/octet-stream" }, payload: contents,
    });

    assert.equal((await list()).json().entries.find((entry: { name: string }) => entry.name === "escape-dir").type, "unsupported");
    for (const path of ["../", `${folder}/escape-dir`, `${folder}/shared`]) {
      assert.equal((await list(path)).json().error.code, "PATH_DENIED");
      assert.equal((await put(path, "must-not-write.txt", Buffer.from("blocked"))).json().error.code, "PATH_DENIED");
    }
    assert.equal((await get(folder, "escape-file")).json().error.code, "PATH_DENIED");
    assert.equal((await command("PATCH", "/api/files", { path: folder, name: "escape-file", newName: "link.txt" })).json().error.code, "PATH_DENIED");
    assert.equal((await command("PATCH", "/api/files", { path: folder, name: "shared", newName: "../blocked" })).json().error.code, "PATH_DENIED");
    assert.equal((await fs<Buffer>((cb) => remote.readFile(outside + "/keep.txt", cb))).toString(), "outside unchanged");
    assert.equal((await fs<{ filename: string }[]>((cb) => remote.readdir(outside, cb))).length, 1);

    const bytes = randomBytes(16_384);
    const filename = "sample বাংলা.bin";
    const uploaded = await put(folder, filename, bytes);
    assert.equal(uploaded.statusCode, 201, uploaded.body);
    assert.equal((await put(folder, filename, Buffer.from("replacement"))).json().error.code, "ALREADY_EXISTS");
    assert.equal((await put(folder, "too-big.bin", Buffer.alloc(32769))).json().error.code, "FILE_TOO_LARGE");
    assert((await list()).json().entries.some((entry: { name: string }) => entry.name === filename));
    assert.equal((await command("PATCH", "/api/files", { path: folder, name: filename, newName: "renamed.bin" })).statusCode, 204);
    const download = await get(folder, "renamed.bin");
    assert.equal(download.statusCode, 200);
    assert.match(String(download.headers["content-disposition"]), /^attachment/);
    assert.equal(download.headers["content-type"], "application/octet-stream");
    assert.deepEqual(download.rawPayload, bytes);
    assert.equal((await command("DELETE", "/api/files", { path: "", name: folder, type: "folder", confirm: folder })).json().error.code, "NOT_EMPTY");

    // Lose the actual HTTP connection mid-stream, not only a simulated Fastify injection.
    const address = await app.listen({ host: "127.0.0.1", port: 0 });
    const request = httpRequest(address + "/api/files/upload?" + query(folder, "interrupted.bin"), {
      method: "PUT", headers: { ...headers, "content-type": "application/octet-stream", "content-length": 32768 },
    });
    request.on("error", () => {});
    request.write(Buffer.alloc(1024, 7));
    const names = () => fs<{ filename: string }[]>((cb) => remote.readdir(remoteDir, cb));
    try {
      for (let i = 0; i < 60 && !(await names()).some((entry) => entry.filename.startsWith(".mugambo-upload-")); i++) await delay(25);
      assert((await names()).some((entry) => entry.filename.startsWith(".mugambo-upload-")), "Transfer must begin on real SFTP before disconnecting");
    } finally {
      const closed = new Promise<void>((resolve) => request.once("close", resolve));
      request.destroy();
      await closed;
    }
    for (let i = 0; i < 60 && (await names()).some((entry) => entry.filename.startsWith(".mugambo-upload-")); i++) await delay(25);
    assert(!(await names()).some((entry) => entry.filename.startsWith(".mugambo-upload-") || entry.filename === "interrupted.bin"));

    assert.equal((await command("DELETE", "/api/connection")).statusCode, 200);
    assert.equal((await list()).json().error.code, "DISCONNECTED");
    const again = await verify(true);
    assert.equal((await connect(again.token, password)).statusCode, 200);
    assert.deepEqual((await get(folder, "renamed.bin")).rawPayload, bytes);
    assert.equal((await command("DELETE", "/api/files", { path: folder, name: "renamed.bin", type: "file", confirm: "other" })).statusCode, 400);
    assert.equal((await command("DELETE", "/api/files", { path: folder, name: "renamed.bin", type: "file", confirm: "renamed.bin" })).statusCode, 204);
    assert.equal((await command("DELETE", "/api/connection")).statusCode, 200);

    const targets = openTargets(data);
    try {
      const old = "SHA256:" + "A".repeat(43);
      assert(targets.save({ ...fixture, fingerprint: old }, valid.fingerprint));
      const changed = await command("POST", "/api/connection/verify", fixture);
      assert.equal(changed.json().error.code, "HOST_KEY_CHANGED");
      assert.equal(changed.json().error.details.offered, valid.fingerprint);
      assert.equal((await connect(again.token, password)).json().error.code, "VERIFY_FIRST");
      const replacement = await command("POST", "/api/connection/trust-change", { ...fixture, fingerprint: valid.fingerprint });
      assert.equal(replacement.statusCode, 200, replacement.body);
      assert.equal(replacement.json().known, false);
      assert.equal(targets.get(fixture)?.fingerprint, old);
      assert.equal((await connect(replacement.json().token, password)).statusCode, 200);
      assert.equal(targets.get(fixture)?.fingerprint, valid.fingerprint);
    } finally { targets.close(); }
    for (const persisted of await readdir(data)) assert(!(await readFile(join(data, persisted))).includes(password), "VPS credentials must not persist");
  } finally {
    if (sftp) {
      const remote = sftp;
      for (const name of ["escape-file", "escape-dir", "renamed.bin", "sample বাংলা.bin", "interrupted.bin"]) {
        await done((cb) => remote.unlink(remoteDir + "/" + name, cb)).catch(() => {});
      }
      await done((cb) => remote.rmdir(remoteDir + "/shared", cb)).catch(() => {});
      await done((cb) => remote.rmdir(remoteDir, cb)).catch(() => {});
      await done((cb) => remote.unlink(outside + "/keep.txt", cb)).catch(() => {});
      await done((cb) => remote.rmdir(outside, cb)).catch(() => {});
    }
    if (admin) {
      const closed = once(admin, "close").catch(() => {});
      admin.destroy();
      await closed;
    }
    await app.close();
    await rm(data, { recursive: true, force: true });
  }
});
