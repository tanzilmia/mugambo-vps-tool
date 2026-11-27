import assert from "node:assert/strict";
import { createServer } from "node:net";
import { once } from "node:events";
import { test } from "node:test";
import { AppError } from "@mugambo/shared";
import { connectVerified, hostFingerprint, parseInspection, parsePath, parseTarget, parseTestTargets, probeHost, resolveTarget, summarize } from "@mugambo/server-ops";
import ssh2 from "ssh2";

const target = { host: "127.0.0.1", port: 2222, username: "mugambo" };
const denied = { code: "TARGET_DENIED" };

test("target input rejects URLs, shell separators and ambiguous IP shorthand", () => {
  assert.deepEqual(parseTarget({ ...target, host: " VPS.example.COM. " }), { ...target, host: "vps.example.com" });
  assert.deepEqual(parseTarget({ ...target, host: "[2001:4860::1]" }), { ...target, host: "2001:4860::1" });
  for (const host of ["https://example.org", "foo@host", "127.1", "01.0.0.1", "200:12", "some;thing", "a b", ""]) {
    assert.throws(() => parseTarget({ ...target, host }), { code: "BAD_REQUEST" });
  }
  assert.throws(() => parseTarget({ ...target, username: "a;pwd" }), AppError);
  assert.throws(() => parseTarget({ ...target, port: 0 }), AppError);
});

test("destination policy pins numeric addresses and fails closed for mixed DNS responses", async () => {
  const optIn = parseTestTargets("127.0.0.1:2222,[::1]:2222,192.168.1.30:22");
  assert.equal(await resolveTarget(target, optIn), "127.0.0.1");
  assert.equal(await resolveTarget({ ...target, host: "::ffff:127.0.0.1" }, optIn), "127.0.0.1");
  await assert.rejects(resolveTarget({ ...target, port: 22 }, optIn), denied);
  for (const host of ["0.0.0.0", "127.0.0.2", "169.254.169.254", "168.63.129.16", "100.100.100.200", "fd00:ec2::254", "192.0.2.10", "2001:db8::1", "239.1.1.1", "fe80::1"]) {
    await assert.rejects(resolveTarget({ ...target, host }, optIn), denied);
  }
  assert.throws(() => parseTestTargets("169.254.169.254:22"));
  assert.throws(() => parseTestTargets("test.local:2222"));
  const domain = { ...target, host: "fixture.example" };
  assert.equal(await resolveTarget(domain, optIn, async () => [{ address: "8.8.8.8" }]), "8.8.8.8");
  await assert.rejects(resolveTarget(domain, optIn, async () => [{ address: "8.8.8.8" }, { address: "169.254.169.254" }]), denied);
  await assert.rejects(resolveTarget(domain, optIn, async () => []), { code: "TARGET_UNREACHABLE" });
});

test("workspace paths reject traversal, alternate separators and staging names", () => {
  assert.deepEqual(parsePath(""), []);
  assert.deepEqual(parsePath("পরীক্ষা/notes 1/🍋.txt"), ["পরীক্ষা", "notes 1", "🍋.txt"]);
  for (const path of ["/etc", "..", "a/../../etc", "a//b", "a/", "a/./b", "a\\b", "a/\u0000", "a/\ud800", "a/\u202e", ".mugambo-upload-a", "z".repeat(256), Array(22).fill("a").join("/")]) {
    assert.throws(() => parsePath(path), { code: "PATH_DENIED" });
  }
});

test("preflight uses only recognized evidence and never assumes ports or Docker access", () => {
  const fields = parseInspection("hello\nos=Ubuntu 24.04 LTS\nid=ubuntu\nversion=24.04\narch=aarch64\ndiskFreeKiB=2097152\nramKiB=1048576\ndocker=Docker version test\ndockerAccess=denied\nsecret=ignore-me\nos=duplicate");
  const overview = summarize({ ...target, fingerprint: "example" }, fields, "ready");
  assert.equal(overview.os, "Ubuntu 24.04 LTS");
  assert.equal(overview.ramBytes, 1024 ** 3);
  assert.equal(overview.diskAvailableBytes, 2 * 1024 ** 3);
  assert.equal(overview.checks.find((check) => check.id === "dockerAccess")?.status, "needs_action");
  assert.equal(overview.checks.find((check) => check.id === "docker")?.status, "not_checked");
  assert.equal(overview.checks.find((check) => check.id === "ports")?.status, "not_checked");
  assert.equal(fields.has("secret"), false);
  assert.equal(parseInspection("os=\u0007bad").has("os"), false);
  const unknown = summarize({ ...target, fingerprint: "example" }, new Map(), "denied");
  assert.equal(unknown.ramBytes, null);
  assert.equal(unknown.checks.find((check) => check.id === "git")?.status, "not_checked");
});

test("host probing and wrong pin never reach authentication, and auth method failures are distinct", async () => {
  const first = ssh2.utils.generateKeyPairSync("ed25519");
  const other = ssh2.utils.generateKeyPairSync("ed25519");
  let method: "password" | "publickey" = "password";
  let authCalls = 0;
  let passwordCalls = 0;
  const server = new ssh2.Server({ hostKeys: [first.private] }, (client) => {
    client.on("error", () => {});
    client.on("authentication", (context) => {
      authCalls++;
      if (context.method === "password") passwordCalls++;
      context.reject([method]);
    });
  });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert(address && typeof address !== "string");
    const endpoint = { ...target, port: address.port };
    const parsed = ssh2.utils.parseKey(first.public);
    const parsedOther = ssh2.utils.parseKey(other.public);
    assert(!(parsed instanceof Error) && !Array.isArray(parsed));
    assert(!(parsedOther instanceof Error) && !Array.isArray(parsedOther));
    const truePin = hostFingerprint(parsed.getPublicSSH());
    assert.equal(await probeHost(endpoint, target.host), truePin);
    assert.equal(authCalls, 0);
    await assert.rejects(connectVerified(endpoint, target.host, hostFingerprint(parsedOther.getPublicSSH()), "not-a-real-password"), { code: "HOST_KEY_CHANGED" });
    assert.equal(authCalls, 0);
    await assert.rejects(connectVerified(endpoint, target.host, truePin, "not-a-real-password"), { code: "AUTH_FAILED" });
    assert.equal(passwordCalls, 1);
    method = "publickey";
    await assert.rejects(connectVerified(endpoint, target.host, truePin, "not-a-real-password"), { code: "AUTH_UNSUPPORTED" });
    assert.equal(passwordCalls, 1);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("an SSH handshake timeout is different from a refused connection", { timeout: 12_000 }, async () => {
  const hanging = createServer((socket) => socket.resume());
  hanging.listen(0, "127.0.0.1");
  await once(hanging, "listening");
  const address = hanging.address();
  assert(address && typeof address !== "string");
  const endpoint = { ...target, port: address.port };
  try {
    await assert.rejects(probeHost(endpoint, target.host), { code: "SSH_TIMEOUT" });
  } finally {
    await new Promise<void>((resolve) => hanging.close(() => resolve()));
  }
  await assert.rejects(probeHost(endpoint, target.host), { code: "TARGET_UNREACHABLE" });
});
