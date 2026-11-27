import { randomBytes } from "node:crypto";
import type { ServerResponse } from "node:http";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { AppError, type DeploySettings, type EnvInput, type SourceInspection } from "@mugambo/shared";
import { DeploymentTarget, deploymentReadiness, healthStatus, readPublicGitHubHead } from "@mugambo/server-ops";
import { claim, type Connection, type Owner } from "../owner.ts";
import { previewService } from "./preview.ts";
import { environmentOf, idPattern, inspectSource, nodeImage, settingsOf, sourceOf } from "./source.ts";
import { createStore } from "./store.ts";
import { runDeploy, runSetup, safeLogs } from "./worker.ts";

type Review = {
  key: string; expires: number; connection: Connection; settings: DeploySettings; inspection: SourceInspection; env: EnvInput[]; project?: string;
};
const inputOf = (request: FastifyRequest) => (request.body && typeof request.body === "object" && !Array.isArray(request.body) ? request.body as Record<string, unknown> : {});
function param(value: unknown) {
  if (typeof value !== "string" || !idPattern.test(value)) throw new AppError("NOT_FOUND", 404);
  return value;
}
const routeId = (request: FastifyRequest) => param((request.params as { id?: unknown }).id);
const endpoint = (connection: Connection) => {
  const { host, port, username } = connection.target;
  return `${username}@${host.includes(":") ? `[${host}]` : host}:${port}`;
};
function sequence(value: unknown) {
  return typeof value === "string" && /^\d{1,15}$/.test(value) ? Number(value) : 0;
}

export function deployRoutes(app: FastifyInstance, directory: string, ownerOf: (req: FastifyRequest) => Owner, isOwner: (value: Owner) => boolean) {
  const store = createStore(directory);
  const previews = previewService(store);
  const reviews = new WeakMap<Owner, Review>();
  const inspection = new WeakMap<Owner, { result: SourceInspection; expires: number }>();
  const streams = new Set<ServerResponse>();
  function active(owner: Owner) {
    const connection = owner.connection;
    if (!connection) throw new AppError("DISCONNECTED", 409);
    connection.touchedAt = Date.now();
    return connection;
  }
  app.addHook("preClose", async () => {
    previews.close();
    for (const stream of streams) stream.end();
  });
  app.addHook("onClose", async () => { store.close(); });

  app.get("/api/deploy/readiness", async (request) => {
    const connection = active(ownerOf(request));
    const { readiness } = await deploymentReadiness(connection.client, endpoint(connection));
    return { readiness, setup: store.latestSetup(connection.target) };
  });
  app.get("/api/projects", async (request) => store.projects(active(ownerOf(request)).target));

  app.post("/api/deploy/source", async (request) => {
    const owner = ownerOf(request);
    const connection = active(owner);
    const checked = await inspectSource(sourceOf(inputOf(request)), (source) => readPublicGitHubHead(connection.client, source));
    inspection.set(owner, { result: checked, expires: Date.now() + 120_000 });
    return checked;
  });
  app.post("/api/deploy/review", async (request) => {
    const owner = ownerOf(request);
    const connection = active(owner);
    const input = inputOf(request);
    const project = input.projectId === undefined ? undefined : param(input.projectId);
    const original = project ? store.existingConfig(project, connection.target) : undefined;
    const settings = original ? settingsOf({ ...original.settings, ...Object.fromEntries(
      ["branch", "directory", "preset", "port", "healthPath"].filter((name) => Object.hasOwn(input, name)).map((name) => [name, input[name]]),
    ) }) : settingsOf(input);
    const env = original && input.environment === undefined ? original.env : environmentOf(input.environment);
    const previous = inspection.get(owner);
    const cached = !project && previous && previous.expires > Date.now()
      && previous.result.repository === settings.repository && previous.result.branch === settings.branch && previous.result.directory === settings.directory;
    const checked = cached && previous ? previous.result : await inspectSource(settings, (source) => readPublicGitHubHead(connection.client, source));
    if (!checked.supported.includes(settings.preset)) throw new AppError("PRESET_UNSUPPORTED", 422);
    const { readiness } = await deploymentReadiness(connection.client, connection.target.host);
    if (readiness.issues.length) throw new AppError("DEPLOY_NOT_READY", 409);
    if (owner.connection !== connection) throw new AppError("DISCONNECTED", 409);
    const key = randomBytes(24).toString("base64url");
    reviews.set(owner, { key, expires: Date.now() + 300_000, connection, settings, env, project, inspection: checked });
    return {
      key, target: endpoint(connection), settings, commit: checked.commit, runtime: nodeImage,
      environment: env.map(({ name, secret }) => ({ name, secret })),
      data: "Persistent project volume at /data",
    };
  });
  app.post("/api/deploy", async (request, reply) => {
    const owner = ownerOf(request);
    const connection = active(owner);
    const input = inputOf(request);
    const review = reviews.get(owner);
    if (!review || review.expires <= Date.now() || input.key !== review.key || input.confirmed !== true || review.connection !== connection) {
      throw new AppError("DEPLOY_REVIEW_REQUIRED", 409);
    }
    const release = claim(owner);
    try {
      const job = store.createDeploy(connection.target, review.settings, review.inspection.commit, review.env, review.project);
      reviews.delete(owner);
      setImmediate(() => {
        void runDeploy(store, connection, job, { settings: review.settings, commit: review.inspection.commit, env: review.env })
          .catch(() => { /* An interrupted process is reconciled at the next boot. */ })
          .finally(release);
      });
      return reply.code(202).send(job);
    } catch (error) { release(); throw error; }
  });
  app.post("/api/deploy/docker", async (request, reply) => {
    const owner = ownerOf(request);
    if (inputOf(request).confirmed !== true) throw new AppError("DEPLOY_REVIEW_REQUIRED", 409);
    const connection = active(owner);
    const release = claim(owner);
    try {
      const { readiness } = await deploymentReadiness(connection.client, connection.target.host);
      if (!readiness.canInstall) throw new AppError("SETUP_NOT_ALLOWED", 409);
      const job = store.createSetup(connection.target);
      setImmediate(() => { void runSetup(store, connection, job).catch(() => {}).finally(release); });
      return reply.code(202).send(job);
    } catch (error) { release(); throw error; }
  });

  app.get("/api/deploy/jobs/:id", async (request) => {
    const target = active(ownerOf(request)).target;
    const id = routeId(request);
    return { job: store.job(id, target), events: store.events(id, target, sequence((request.query as { after?: unknown }).after)) };
  });
  app.get("/api/deploy/jobs/:id/events", { exposeHeadRoute: false }, async (request, reply) => {
    if (streams.size >= 12) throw new AppError("BUSY", 409);
    const owner = ownerOf(request);
    const connection = active(owner);
    const target = connection.target;
    const id = routeId(request);
    store.job(id, target);
    let cursor = Math.max(sequence((request.query as { after?: unknown }).after), sequence(request.headers["last-event-id"]));
    reply.hijack();
    const response = reply.raw;
    response.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no", "Referrer-Policy": "no-referrer" });
    streams.add(response);
    const send = () => {
      if (response.writableLength > 65_536 || owner.connection !== connection || !isOwner(owner)) return response.end();
      try {
        for (const event of store.events(id, target, cursor)) {
          response.write(`id: ${event.id}\nevent: job-event\ndata: ${JSON.stringify(event)}\n\n`);
          cursor = event.id;
        }
        const job = store.job(id, target);
        response.write(`event: status\ndata: ${JSON.stringify(job)}\n\n`);
        if (job.state !== "queued" && job.state !== "running") response.end();
      } catch { response.end(); }
    };
    const timer = setInterval(send, 850);
    timer.unref();
    response.once("close", () => { clearInterval(timer); streams.delete(response); });
    send();
  });

  app.get("/api/projects/:id/logs", async (request) => {
    const connection = active(ownerOf(request));
    const project = routeId(request);
    const current = store.active(project, connection.target);
    const lines: string[] = [];
    const log = safeLogs(current.env, (line) => { lines.push(line); if (lines.length > 160) lines.shift(); });
    await new DeploymentTarget(connection.client, current.access, { project, release: current.id }).logs(log.write);
    log.flush();
    return { lines };
  });
  app.get("/api/projects/:id/health", async (request) => {
    const connection = active(ownerOf(request));
    const project = routeId(request);
    const current = store.active(project, connection.target);
    const target = new DeploymentTarget(connection.client, current.access, { project, release: current.id });
    const address = await target.address().catch(() => null);
    const status = address ? await healthStatus(connection.client, address, current.settings.port, current.settings.healthPath).catch(() => null) : null;
    return { status, healthy: status !== null && status >= 200 && status < 300 };
  });
  app.post("/api/projects/:id/preview", async (request) => {
    const owner = ownerOf(request);
    const connection = active(owner);
    const url = await previews.open(routeId(request), connection, () => isOwner(owner) && owner.connection === connection);
    return { url };
  });
}
