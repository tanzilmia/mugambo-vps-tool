import { strict as assert } from "node:assert";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { Job, JobEvent, Project, SourceInspection } from "@mugambo/shared";
import { makeApp } from "../../apps/api/src/app.ts";
import { loadConfig } from "../../apps/api/src/config.ts";

test("M2 against a real Ubuntu VM: GitHub presets, job replay, preview and safe redeploy", { timeout: 18 * 60_000 }, async () => {
  const host = process.env.MUGAMBO_M2_HOST || "127.0.0.1";
  const port = Number(process.env.MUGAMBO_M2_PORT || 2232);
  const username = process.env.MUGAMBO_M2_USER;
  const fingerprint = process.env.MUGAMBO_M2_FINGERPRINT;
  const keyfile = process.env.MUGAMBO_M2_KEY_FILE;
  assert(username && fingerprint && keyfile, "Set MUGAMBO_M2_USER, MUGAMBO_M2_FINGERPRINT, and MUGAMBO_M2_KEY_FILE for a disposable VM.");
  const privateKey = await readFile(keyfile, "utf8");
  const ownerKey = randomBytes(32).toString("base64url");
  const directory = await mkdtemp(join(tmpdir(), "mugambo-real-deploy-"));
  const config = loadConfig({
    MUGAMBO_OWNER_KEY: ownerKey, MUGAMBO_DATA_DIR: directory, MUGAMBO_API_PORT: "3051", MUGAMBO_WEB_PORT: "3050",
    MUGAMBO_TEST_TARGETS: process.env.MUGAMBO_M2_TEST_TARGETS ?? (host === "127.0.0.1" ? `127.0.0.1:${port}` : ""),
  });
  const app = makeApp(config);
  const headers: Record<string, string> = { host: "127.0.0.1:3051", origin: "http://127.0.0.1:3050" };
  async function call<T>(method: "GET" | "POST", url: string, payload?: object, expected = 200) {
    const response = await app.inject({ method, url, headers, payload });
    assert.equal(response.statusCode, expected, `${method} ${url}: ${response.statusCode} ${response.json().error?.code ?? ""}`);
    return { body: response.json<T>(), cookie: response.headers["set-cookie"] };
  }
  async function awaitJob(job: Job) {
    let cursor = 0;
    let lastStep: string | null = null;
    const all: JobEvent[] = [];
    for (let i = 0; i < 160; i++) {
      const { body } = await call<{ job: Job; events: JobEvent[] }>("GET", `/api/deploy/jobs/${job.id}?after=${cursor}`);
      for (const event of body.events) {
        assert(event.id > cursor);
        cursor = event.id;
        all.push(event);
        if (event.kind !== "log") console.log(event.text);
      }
      lastStep = body.job.step;
      if (!["running", "queued"].includes(body.job.state)) {
        if (body.job.state !== "succeeded") console.log(all.slice(-20).map((event) => event.text).join("\n"));
        const replay = await call<{ job: Job; events: JobEvent[] }>("GET", `/api/deploy/jobs/${job.id}`);
        assert.equal(replay.body.job.state, body.job.state);
        assert(replay.body.events.some((event) => event.id === cursor));
        return body.job;
      }
      await delay(3700);
    }
    throw new Error("Timed out waiting for deployment at phase " + lastStep);
  }
  async function deploy(input: object) {
    const { body } = await call<{ key: string; commit: string }>("POST", "/api/deploy/review", input);
    const { body: job } = await call<Job>("POST", "/api/deploy", { key: body.key, confirmed: true }, 202);
    return { job, commit: body.commit };
  }
  async function preview(project: string) {
    const { body } = await call<{ url: string }>("POST", `/api/projects/${project}/preview`, {});
    const origin = new URL(body.url).origin;
    assert.match(origin, /^http:\/\/localhost:\d+$/);
    const anonymous = await fetch(origin, { signal: AbortSignal.timeout(8000) });
    assert.equal(anonymous.status, 403);
    const page = await fetch(body.url, { signal: AbortSignal.timeout(8000) });
    assert.equal(page.status, 200);
    const cookie = page.headers.get("set-cookie")?.split(";")[0];
    assert(cookie);
    assert(!cookie.includes("mugambo_owner"));
    assert.equal((await fetch(body.url, { signal: AbortSignal.timeout(8000) })).status, 403);
    return { origin, cookie };
  }
  async function open({ origin, cookie }: { origin: string; cookie: string }) {
    return fetch(origin, { headers: { cookie }, signal: AbortSignal.timeout(8000) });
  }

  try {
    await app.listen({ host: "127.0.0.1", port: config.apiPort });
    const owner = await call<{ csrf: string }>("POST", "/api/session", { key: ownerKey });
    headers.cookie = String(owner.cookie).split(";")[0];
    headers["x-mugambo-csrf"] = owner.body.csrf;
    const testTarget = { host, port, username };
    const { body: challenge } = await call<{ fingerprint: string; token: string }>("POST", "/api/connection/verify", testTarget);
    assert.equal(challenge.fingerprint, fingerprint, "VM fingerprint must match the value verified out of band.");
    await call("POST", "/api/connection", { token: challenge.token, verified: true, privateKey, passphrase: process.env.MUGAMBO_M2_KEY_PASSPHRASE });
    const { body: preflight } = await call<{ readiness: { supported: boolean; docker: string; canInstall: boolean } }>("GET", "/api/deploy/readiness");
    assert(preflight.readiness.supported, "Use an Ubuntu 24.04 VM, not the file fixture.");
    if (preflight.readiness.docker !== "ready" && preflight.readiness.canInstall && process.env.MUGAMBO_M2_APPLY_DOCKER === "1") {
      const { body: setup } = await call<Job>("POST", "/api/deploy/docker", { confirmed: true }, 202);
      assert.equal((await awaitJob(setup)).state, "succeeded");
    }
    await call("POST", "/api/deploy", { confirmed: true }, 409);
    const examples = [
      ...(process.env.MUGAMBO_M2_NODE_REPO ? [{ preset: "node", repository: process.env.MUGAMBO_M2_NODE_REPO,
        branch: process.env.MUGAMBO_M2_NODE_BRANCH || "main", directory: process.env.MUGAMBO_M2_NODE_DIR || "", healthPath: process.env.MUGAMBO_M2_NODE_HEALTH || "/" }] : []),
      ...(process.env.MUGAMBO_M2_NEXT_REPO ? [{ preset: "next", repository: process.env.MUGAMBO_M2_NEXT_REPO,
        branch: process.env.MUGAMBO_M2_NEXT_BRANCH || "main", directory: process.env.MUGAMBO_M2_NEXT_DIR || "", healthPath: process.env.MUGAMBO_M2_NEXT_HEALTH || "/" }] : []),
    ];
    assert(examples.length > 0, "Set MUGAMBO_M2_NODE_REPO and/or MUGAMBO_M2_NEXT_REPO to real public npm examples.");
    for (const example of examples) {
      const checked = await call<SourceInspection>("POST", "/api/deploy/source", example);
      assert.equal(checked.body.preset, example.preset);
      const { job, commit } = await deploy({
        ...example, port: 3000, environment: [{ name: "MUGAMBO_VALIDATION_TOKEN", value: randomBytes(16).toString("hex"), secret: true }],
      });
      assert.equal(commit, checked.body.commit);
      const result = await awaitJob(job);
      assert.equal(result.state, "succeeded", `Deploy stage ${result.step} failed with ${result.error}`);
      const { body: projects } = await call<Project[]>("GET", "/api/projects");
      const project = projects.find((candidate) => candidate.id === job.projectId);
      assert.equal(project?.active?.commit, commit);
      assert.match(project?.active?.image ?? "", /^sha256:/);
      const live = await preview(job.projectId!);
      assert.equal((await open(live)).status, 200, "App answers on the loopback preview.");
      await call("GET", `/api/projects/${job.projectId}/logs`);
      const health = await call<{ status: number | null; healthy: boolean }>("GET", `/api/projects/${job.projectId}/health`);
      assert(health.body.healthy);
      const controller = new AbortController();
      const stream = await fetch(`http://127.0.0.1:3051/api/deploy/jobs/${job.id}/events?after=0`, { headers, signal: controller.signal });
      try {
        assert.match(stream.headers.get("content-type") ?? "", /^text\/event-stream/);
        assert.match(await stream.text(), /event: job-event/);
      } finally { controller.abort(); }
      if (example.preset === "node" && process.env.MUGAMBO_M2_SKIP_FAILURE !== "1") {
        // A deterministic runtime failure even when the sample handles every HTTP path with 200.
        const bad = await deploy({ projectId: job.projectId, environment: [{ name: "NODE_OPTIONS", value: "--mugambo-validation-invalid-node-option", secret: false }] });
        const failed = await awaitJob(bad.job);
        assert.equal(failed.state, "failed");
        assert.equal(failed.error, "HEALTH_FAILED");
        const { body: updated } = await call<Project[]>("GET", "/api/projects");
        assert.equal(updated.find((item) => item.id === job.projectId)?.active?.id, job.id);
        assert.equal((await open(live)).status, 200, "A failed candidate must not break the preceding preview.");
        const good = await deploy({ projectId: job.projectId });
        assert.equal((await awaitJob(good.job)).state, "succeeded");
        const activated = await call<Project[]>("GET", "/api/projects");
        assert.equal(activated.body.find((item) => item.id === job.projectId)?.active?.id, good.job.id);
        assert.equal((await open(live)).status, 200, "The existing preview follows the newly activated release.");
      }
    }
    if (examples.length === 1) console.log("Validated only the requested " + examples[0].preset + " preset in this run.");
  } finally { await app.close(); await rm(directory, { recursive: true, force: true }); }
});
