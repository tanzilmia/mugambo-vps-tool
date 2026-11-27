import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { makeApp } from "../../apps/api/src/app.ts";
import { loadConfig } from "../../apps/api/src/config.ts";
import { claim, claimRead, ownerStore } from "../../apps/api/src/owner.ts";

test("owner state expires and does not allow overlapping actions", async () => {
  const key = randomBytes(32).toString("base64url");
  const store = ownerStore(key);
  try {
    assert.throws(() => store.create("bad"), { code: "OWNER_KEY_INVALID" });
    const owner = store.create(key);
    const release = claim(owner);
    assert.throws(() => claim(owner), { code: "BUSY" });
    assert.throws(() => store.create(key), { code: "BUSY" });
    const pendingRead = claimRead(owner);
    release();
    const finishRead = await pendingRead;
    assert.throws(() => claim(owner), { code: "BUSY" });
    finishRead();
    const cookie = store.cookie(owner);
    assert.equal(store.get(cookie), owner);
    owner.expires = Date.now() - 1;
    assert.throws(() => store.get(cookie), { code: "OWNER_REQUIRED" });
  } finally { store.close(); }
});

test("HTTP boundary enforces owner authorization, same origin, CSRF and fingerprint challenge", async () => {
  const data = await mkdtemp(join(tmpdir(), "mugambo-unit-"));
  const key = randomBytes(32).toString("base64url");
  const sentinel = randomBytes(24).toString("base64url");
  const app = makeApp(loadConfig({ MUGAMBO_OWNER_KEY: key, MUGAMBO_DATA_DIR: data }));
  const local = { host: "127.0.0.1:3031", origin: "http://127.0.0.1:3030" };
  try {
    const health = await app.inject({ method: "GET", url: "/api/health", headers: local });
    assert.equal(health.statusCode, 200);
    assert.equal((await app.inject({ method: "GET", url: "/api/session", headers: local })).json().error.code, "OWNER_REQUIRED");
    const hostile = await app.inject({ method: "POST", url: "/api/session", headers: { ...local, origin: "https://elsewhere.invalid" }, payload: { key } });
    assert.equal(hostile.json().error.code, "ORIGIN_DENIED");
    assert.equal((await app.inject({ method: "GET", url: "/api/health", headers: { host: "not-local" } })).json().error.code, "ORIGIN_DENIED");
    const login = await app.inject({ method: "POST", url: "/api/session", headers: local, payload: { key } });
    assert.equal(login.statusCode, 200);
    const cookieHeader = String(login.headers["set-cookie"]);
    assert.match(cookieHeader, /HttpOnly; SameSite=Strict/);
    const cookie = cookieHeader.split(";")[0];
    const csrf = login.json().csrf;
    const without = await app.inject({ method: "DELETE", url: "/api/connection", headers: { ...local, cookie } });
    assert.equal(without.json().error.code, "CSRF_DENIED");
    const crossRead = await app.inject({ method: "GET", url: "/api/session", headers: { ...local, cookie, "sec-fetch-site": "same-site" } });
    assert.equal(crossRead.json().error.code, "ORIGIN_DENIED");
    const unverified = await app.inject({
      method: "POST", url: "/api/connection", headers: { ...local, cookie, "x-mugambo-csrf": csrf }, payload: { password: sentinel, token: "invalid" },
    });
    assert.equal(unverified.json().error.code, "VERIFY_FIRST");
    assert(!unverified.body.includes(sentinel));
    for (const file of await readdir(data)) assert(!(await readFile(join(data, file))).includes(sentinel));
  } finally {
    await app.close();
    await rm(data, { recursive: true, force: true });
  }
});
