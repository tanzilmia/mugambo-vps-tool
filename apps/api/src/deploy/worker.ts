import { setTimeout as delay } from "node:timers/promises";
import { AppError, type DeploySettings, type EnvInput, type Job } from "@mugambo/shared";
import { DeploymentTarget, deploymentReadiness, healthStatus, setupDocker } from "@mugambo/server-ops";
import type { Connection } from "../owner.ts";
import type { Store } from "./store.ts";

export function safeLogs(environment: EnvInput[], onLine: (value: string) => void) {
  const sensitive = [...new Set(environment.filter((entry) => entry.secret).flatMap(({ value }) => [
    value, encodeURIComponent(value), Buffer.from(value).toString("base64"), Buffer.from(value).toString("base64url"),
  ]))].filter(Boolean).sort((a, b) => b.length - a.length);
  const buffers = { stdout: "", stderr: "" };
  const skipped = { stdout: false, stderr: false };
  const emit = (value: string) => {
    for (const token of sensitive) value = value.replaceAll(token, "[redacted]");
    const clean = value.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "").trimEnd();
    if (clean) onLine(clean.slice(0, 1024));
  };
  return {
    write(chunk: string, kind: keyof typeof buffers) {
      for (const char of chunk) {
        if (char === "\n") {
          if (!skipped[kind]) emit(buffers[kind]);
          else onLine("[An overlong log line was omitted.]");
          buffers[kind] = "";
          skipped[kind] = false;
        } else if (!skipped[kind]) {
          if (buffers[kind].length >= 8192) { skipped[kind] = true; buffers[kind] = ""; }
          else buffers[kind] += char;
        }
      }
    },
    flush() {
      for (const kind of ["stdout", "stderr"] as const) {
        if (!skipped[kind]) emit(buffers[kind]);
        buffers[kind] = "";
        skipped[kind] = false;
      }
    },
  };
}

export async function runDeploy(store: Store, connection: Connection, job: Job, input: { settings: DeploySettings; commit: string; env: EnvInput[] }) {
  const project = job.projectId!;
  const log = safeLogs(input.env, (text) => store.event(job.id, "log", text));
  let remote: DeploymentTarget | undefined;
  let candidateStarted = false;
  let activated = false;
  try {
    store.step(job.id, "preflight", "Checking Ubuntu, Git, free disk, Docker Engine and permissions.");
    const { readiness, access } = await deploymentReadiness(connection.client, connection.target.host);
    if (!access || readiness.issues.length) throw new AppError("DEPLOY_NOT_READY", 409);
    remote = new DeploymentTarget(connection.client, access, { project, release: job.id });
    store.step(job.id, "fetch", "Fetching the exact reviewed commit into a new release.");
    await remote.fetch(input.settings, input.commit, log.write);
    log.flush();
    store.step(job.id, "build", "Building with the managed npm recipe. Runtime secrets are not part of the build.");
    const image = await remote.build(input.settings, log.write);
    log.flush();
    store.step(job.id, "candidate", "Starting a candidate on the private project network.");
    candidateStarted = true;
    await remote.start(input.settings.port, input.env, log.write);
    log.flush();
    store.step(job.id, "health", "Waiting for the configured HTTP path to return a 2xx response.");
    let response: number | null = null;
    for (let i = 0; i < 12; i++) {
      const address = await remote.address().catch(() => null);
      if (address) response = await healthStatus(connection.client, address, input.settings.port, input.settings.healthPath).catch(() => null);
      if (response !== null && response >= 200 && response < 300) break;
      await delay(1200);
    }
    if (response === null || response < 200 || response >= 300) {
      store.event(job.id, "log", response ? `Health path returned HTTP ${response}.` : "The candidate did not answer the HTTP health check.");
      throw new AppError("HEALTH_FAILED", 422);
    }
    store.step(job.id, "activate", "Making the healthy candidate the active release.");
    await remote.keepRunning();
    const previous = store.activate(job.id, project, input.settings, image, access);
    activated = true;
    if (previous) {
      await new DeploymentTarget(connection.client, access, { project, release: previous }).remove().catch(() => {
        store.event(job.id, "log", "The previous container could not be stopped. The healthy new release remains active.");
      });
    }
  } catch (cause) {
    const code = cause instanceof AppError ? cause.code : "INTERNAL";
    if (remote && candidateStarted && !activated) {
      await remote.logs(log.write).catch(() => {});
      await remote.remove().catch(() => {});
    }
    log.flush();
    if (!activated) store.fail(job.id, code, code === "DISCONNECTED");
  }
}

export async function runSetup(store: Store, connection: Connection, job: Job) {
  const log = safeLogs([], (text) => store.event(job.id, "log", text));
  try {
    store.step(job.id, null, "Installing Ubuntu’s docker.io and docker-buildx packages without removing existing packages.");
    await setupDocker(connection.client, connection.target.host, log.write);
    log.flush();
    store.completeSetup(job.id);
  } catch (cause) {
    log.flush();
    const code = cause instanceof AppError ? cause.code : "INTERNAL";
    store.fail(job.id, code, code === "DISCONNECTED");
  }
}
