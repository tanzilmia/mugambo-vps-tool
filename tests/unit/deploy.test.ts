import { strict as assert } from "node:assert";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { dockerfile } from "@mugambo/server-ops";
import { environmentOf, presetOf, settingsOf, sourceOf } from "../../apps/api/src/deploy/source.ts";
import { createStore } from "../../apps/api/src/deploy/store.ts";
import { safeLogs } from "../../apps/api/src/deploy/worker.ts";

const target = { host: "127.0.0.1", port: 2232, username: "ubuntu", fingerprint: "fixture-fingerprint" };
const source = { repository: "https://github.com/Example/Hello.git", branch: "release/main", directory: "examples/@node-app" };
const settings = settingsOf({ ...source, preset: "node", healthPath: "/health", port: 3000 });

test("deployment source and settings accept only fixed GitHub URLs and bounded paths", () => {
  assert.equal(sourceOf(source).repository, "https://github.com/example/hello");
  for (const repository of ["http://github.com/a/b", "https://github.com.evil.test/a/b", "https://github.com/a/b/tree/main", "https://github.com/a/..", "https://github.com/a/b?branch=main", "https://git@github.com/a/b", "https://github.com/a/b;echo"]) {
    assert.throws(() => sourceOf({ ...source, repository }), { code: "DEPLOY_INPUT" });
  }
  for (const branch of ["../main", "a//b", "-main", "a/.b", "a.lock", "main;touch"]) {
    assert.throws(() => sourceOf({ ...source, branch }), { code: "DEPLOY_INPUT" });
  }
  for (const directory of ["/tmp", "../app", "a/../b", ".git", "a\\b", "a//b"]) {
    assert.throws(() => sourceOf({ ...source, directory }), { code: "DEPLOY_INPUT" });
  }
  for (const healthPath of ["http://localhost", "//example.net", "/../secret", "/?a=1", "/x%2fy"]) {
    assert.throws(() => settingsOf({ ...settings, healthPath }), { code: "DEPLOY_INPUT" });
  }
  assert.throws(() => settingsOf({ ...settings, port: 99999 }), { code: "DEPLOY_INPUT" });
});

test("managed npm recipes keep runtime secrets separate and use unprivileged containers", () => {
  assert.equal(presetOf({ scripts: { start: "node server.js" } }).preset, "node");
  assert.equal(presetOf({ dependencies: { next: "16" }, scripts: { build: "next build" } }).preset, "next");
  assert.throws(() => presetOf({ packageManager: "pnpm@11", scripts: { start: "x" } }), { code: "PRESET_UNSUPPORTED" });
  for (const name of ["PORT", "kebab-name", "bad\nentry"]) assert.throws(() => environmentOf([{ name, value: "test", secret: true }]), { code: "DEPLOY_INPUT" });
  assert.throws(() => environmentOf([{ name: "VALUE", value: "line\nline", secret: false }]), { code: "DEPLOY_INPUT" });
  for (const preset of ["node", "next"] as const) {
    assert.match(dockerfile(preset), /npm ci/);
    assert.match(dockerfile(preset), /USER node/);
    assert.doesNotMatch(dockerfile(preset), /--privileged|docker.sock|--build-arg/);
  }
});

test("log redaction handles split secrets and skips oversized lines", () => {
  const value = randomBytes(25).toString("hex");
  const output: string[] = [];
  const log = safeLogs([{ name: "TOKEN", value, secret: true }], (line) => output.push(line));
  log.write("logged: " + value.slice(0, 12), "stdout");
  log.write(value.slice(12) + "\n", "stdout");
  log.write("x".repeat(8500) + value + "\n", "stderr");
  log.write(Buffer.from(value).toString("base64"), "stderr");
  log.flush();
  assert.deepEqual(output, ["logged: [redacted]", "[An overlong log line was omitted.]", "[redacted]"]);
});

test("SQLite jobs survive restart and failed or interrupted releases never replace active release", async () => {
  const directory = await mkdtemp(join(tmpdir(), "mugambo-deploy-state-"));
  const value = randomBytes(22).toString("base64url");
  let store = createStore(directory);
  try {
    const first = store.createDeploy(target, settings, "a".repeat(40), [{ name: "SIGNING_SECRET", value, secret: true }]);
    const project = first.projectId!;
    store.step(first.id, "preflight", "preflight");
    store.step(first.id, "activate", "activate");
    assert.equal(store.activate(first.id, project, settings, "sha256:" + "f".repeat(64), "direct"), null);
    assert.deepEqual(store.project(project, target).environment, [{ name: "SIGNING_SECRET", secret: true }]);
    assert.equal(store.active(project, target).env[0].value, value);
    assert.throws(() => store.active(project, { ...target, port: 2222 }), { code: "NOT_FOUND" });
    const failed = store.createDeploy(target, settings, "b".repeat(40), [], project);
    store.step(failed.id, "build", "building");
    store.fail(failed.id, "REMOTE_MUTATION_FAILED", false);
    assert.equal(store.active(project, target).id, first.id);
    const stopped = store.createDeploy(target, settings, "c".repeat(40), [], project);
    store.step(stopped.id, "candidate", "starting");
    for (const file of await readdir(directory)) {
      if (file.endsWith(".key")) continue;
      assert(!(await readFile(join(directory, file))).includes(value), "An environment secret was stored as plaintext");
    }
    store.close();
    store = createStore(directory);
    assert.equal(store.job(stopped.id, target).state, "interrupted");
    const history = store.events(stopped.id, target, 0);
    assert.match(history.at(-1)?.text ?? "", /Nothing was rerun/);
    assert.deepEqual(store.events(stopped.id, target, history.at(-1)?.id ?? 0), []);
    assert.equal(store.active(project, target).id, first.id);
  } finally { store.close(); await rm(directory, { recursive: true, force: true }); }
});
