import { randomBytes } from "node:crypto";
import type { Readable } from "node:stream";
import { finished } from "node:stream/promises";
import Fastify, { type FastifyRequest } from "fastify";
import { AppError, limits, type SessionView, type Target } from "@mugambo/shared";
import { connectVerified, inspectServer, parseTarget, probeHost, resolveTarget, sftpError, summarize, Workspace } from "@mugambo/server-ops";
import { deployRoutes } from "./deploy/routes.ts";
import type { Config } from "./config.ts";
import { claimRead, dropConnection, equalSecret, exclusive, ownerStore, type Owner } from "./owner.ts";
import { openTargets } from "./targets.ts";

function body(request: FastifyRequest) {
  if (!request.body || typeof request.body !== "object" || Array.isArray(request.body)) throw new AppError("BAD_REQUEST", 400);
  return request.body as Record<string, unknown>;
}

function query(request: FastifyRequest, field: string) {
  return (request.query as Record<string, unknown> | undefined)?.[field];
}

function safeAttachment(filename: string) {
  return "attachment; filename=\"download\"; filename*=UTF-8''" + encodeURIComponent(filename).replace(/['()*]/g, (char) => "%" + char.charCodeAt(0).toString(16));
}

export function makeApp(config: Config) {
  const app = Fastify({ logger: false, bodyLimit: 8192, requestTimeout: 60_000, connectionTimeout: 70_000 });
  const owners = ownerStore(config.ownerKey);
  const targets = openTargets(config.dataDirectory);
  const origin = `http://127.0.0.1:${config.webPort}`;
  const loopbackHosts = new Set([`127.0.0.1:${config.apiPort}`, `127.0.0.1:${config.webPort}`]);
  const requests = new WeakMap<FastifyRequest, Owner>();
  const ownerOf = (request: FastifyRequest) => requests.get(request)!;
  app.addHook("onClose", async () => { owners.close(); targets.close(); });
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof AppError) return reply.code(error.status).send({ error: { code: error.code, details: error.details } });
    const status = (error as { statusCode?: number }).statusCode;
    if (status === 413) return reply.code(413).send({ error: { code: "FILE_TOO_LARGE" } });
    if (status && status >= 400 && status < 500) return reply.code(status).send({ error: { code: "BAD_REQUEST" } });
    return reply.code(500).send({ error: { code: "INTERNAL" } });
  });
  app.setNotFoundHandler((_request, reply) => reply.code(404).send({ error: { code: "NOT_FOUND" } }));

  app.addHook("onRequest", async (request, reply) => {
    reply.header("Cache-Control", "no-store").header("Referrer-Policy", "no-referrer").header("X-Content-Type-Options", "nosniff");
    const read = request.method === "GET" || request.method === "HEAD";
    const browserSite = request.headers["sec-fetch-site"];
    if (!loopbackHosts.has(request.headers.host ?? "")
      || (request.headers.origin !== undefined && request.headers.origin !== origin)
      || (browserSite !== undefined && browserSite !== "same-origin" && browserSite !== "none")
      || (!read && request.headers.origin !== origin)) {
      throw new AppError("ORIGIN_DENIED", 403);
    }
    if (read && request.url === "/api/health") return;
    if (request.method === "POST" && request.url === "/api/session") {
      if (!/^application\/json(?:;|$)/i.test(request.headers["content-type"] ?? "")) throw new AppError("BAD_REQUEST", 415);
      return;
    }
    const owner = owners.get(request.headers.cookie);
    if (!read) {
      const csrf = request.headers["x-mugambo-csrf"];
      if (typeof csrf !== "string" || !equalSecret(owner.csrf, csrf)) throw new AppError("CSRF_DENIED", 403);
    }
    requests.set(request, owner);
  });

  app.addContentTypeParser("application/octet-stream", (_request, payload, done) => done(null, payload));
  const session = (owner: Owner): SessionView => ({
    csrf: owner.csrf, connected: owner.connection?.target ?? null, lastTarget: targets.last(), maxFileBytes: config.maxFileBytes,
  });
  app.get("/api/health", async () => ({ ok: true }));
  app.get("/api/session", async (request) => session(ownerOf(request)));
  app.post("/api/session", async (request, reply) => {
    const owner = owners.create(body(request).key);
    return reply.header("Set-Cookie", owners.cookie(owner)).send(session(owner));
  });

  function hostChanged(expected?: string, offered?: string) {
    return new AppError("HOST_KEY_CHANGED", 409, { ...(expected && { expected }), ...(offered && { offered }) });
  }

  async function verify(owner: Owner, target: Target, confirmed?: unknown) {
    return exclusive(owner, async () => {
      if (owner.connection) throw new AppError("BUSY", 409);
      owner.challenge = null;
      const previous = targets.get(target)?.fingerprint ?? null;
      const address = await resolveTarget(target, config.testTargets);
      const fingerprint = await probeHost(target, address);
      if (previous && previous !== fingerprint) {
        if (typeof confirmed !== "string" || confirmed !== fingerprint) throw hostChanged(previous, fingerprint);
      } else if (confirmed !== undefined) throw new AppError("VERIFY_FIRST", 409);
      const token = randomBytes(24).toString("base64url");
      owner.challenge = { token, target, fingerprint, previous, expires: Date.now() + limits.verificationMs };
      return { token, fingerprint, known: previous === fingerprint };
    });
  }
  app.post("/api/connection/verify", async (request) => verify(ownerOf(request), parseTarget(body(request))));
  app.post("/api/connection/trust-change", async (request) => {
    const input = body(request);
    if (typeof input.fingerprint !== "string" || !/^SHA256:[A-Za-z0-9+/]{43}$/.test(input.fingerprint)) throw new AppError("BAD_REQUEST", 400);
    return verify(ownerOf(request), parseTarget(input), input.fingerprint);
  });
  app.post("/api/connection", async (request) => {
    const owner = ownerOf(request);
    const input = body(request);
    return exclusive(owner, async () => {
      if (owner.connection) throw new AppError("BUSY", 409);
      const challenge = owner.challenge;
      if (input.verified !== true || !challenge || challenge.expires <= Date.now() || typeof input.token !== "string" || !equalSecret(challenge.token, input.token)) {
        throw new AppError("VERIFY_FIRST", 409);
      }
      let credential: Parameters<typeof connectVerified>[3];
      if (typeof input.password === "string" && input.privateKey === undefined && input.password.length > 0 && Buffer.byteLength(input.password) <= 1024) {
        credential = input.password;
      } else if (input.password === undefined && typeof input.privateKey === "string" && Buffer.byteLength(input.privateKey) <= 6000
        && (input.passphrase === undefined || (typeof input.passphrase === "string" && Buffer.byteLength(input.passphrase) <= 512))) {
        credential = { privateKey: input.privateKey, passphrase: input.passphrase as string | undefined };
      } else throw new AppError("BAD_REQUEST", 400);
      delete input.password;
      delete input.privateKey;
      delete input.passphrase;
      owner.challenge = null;
      const { target, fingerprint, previous } = challenge;
      const address = await resolveTarget(target, config.testTargets);
      if ((targets.get(target)?.fingerprint ?? null) !== previous) throw hostChanged();
      const client = await connectVerified(target, address, fingerprint, credential);
      if (!owners.valid(owner)) {
        client.destroy();
        throw new AppError("OWNER_REQUIRED", 401);
      }
      const saved = { ...target, fingerprint };
      try {
        if (!targets.save(saved, previous)) throw hostChanged();
        owner.connection = { client, target: saved, workspace: null, touchedAt: Date.now() };
        client.once("close", () => { if (owner.connection?.client === client) dropConnection(owner); });
        return session(owner);
      } catch (error) {
        client.destroy();
        throw error;
      }
    });
  });
  app.delete("/api/connection", async (request) => {
    const owner = ownerOf(request);
    return exclusive(owner, async () => { dropConnection(owner); return session(owner); });
  });

  function active(owner: Owner) {
    const connection = owner.connection;
    if (!connection) throw new AppError("DISCONNECTED", 409);
    connection.touchedAt = Date.now();
    return connection;
  }

  async function bounded<T>(owner: Owner, run: () => Promise<T>, duration = 15_000) {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        run(),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            reject(new AppError("SSH_TIMEOUT", 504));
            dropConnection(owner);
          }, duration);
          timer.unref();
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  async function freshWorkspace(owner: Owner) {
    const connection = active(owner);
    const fields = await inspectServer(connection.client).catch(() => new Map<string, string>());
    const workspace = connection.workspace ?? await Workspace.from(connection.client, fields, config.maxFileBytes).catch(() => null);
    if (owner.connection === connection) connection.workspace = workspace;
    return { connection, fields, workspace };
  }

  app.get("/api/overview", async (request) => {
    const owner = ownerOf(request);
    return exclusive(owner, () => bounded(owner, async () => {
      const { connection, fields, workspace } = await freshWorkspace(owner);
      return summarize(connection.target, fields, workspace ? await workspace.readiness() : "denied");
    }), true);
  });

  async function operate<T>(request: FastifyRequest, action: (workspace: Workspace) => Promise<T>, duration?: number) {
    const owner = ownerOf(request);
    return exclusive(owner, () => bounded(owner, async () => {
      try {
        const workspace = active(owner).workspace ?? (await freshWorkspace(owner)).workspace;
        if (!workspace) throw new AppError("WORKSPACE_DENIED", 403);
        return await action(workspace);
      } catch (error) {
        throw sftpError(error);
      }
    }, duration), request.method === "GET" || request.method === "HEAD");
  }

  app.post("/api/workspace", async (request, reply) => {
    await operate(request, (ws) => ws.initialize());
    return reply.code(204).send();
  });
  app.get("/api/files", async (request) => operate(request, (ws) => ws.list(query(request, "path") ?? "")));
  app.post("/api/files/folder", async (request, reply) => {
    const { path, name } = body(request);
    await operate(request, (ws) => ws.mkdir(path, name));
    return reply.code(201).send({ ok: true });
  });
  app.patch("/api/files", async (request, reply) => {
    const { path, name, newName } = body(request);
    await operate(request, (ws) => ws.rename(path, name, newName));
    return reply.code(204).send();
  });
  app.delete("/api/files", async (request, reply) => {
    const { path, name, type, confirm } = body(request);
    if (typeof name !== "string" || confirm !== name) throw new AppError("BAD_REQUEST", 400);
    await operate(request, (ws) => ws.remove(path, name, type));
    return reply.code(204).send();
  });
  app.put("/api/files/upload", async (request, reply) => {
    const input = request.body as Readable | undefined;
    if (request.headers["content-type"] !== "application/octet-stream" || !input || typeof input.pipe !== "function") {
      throw new AppError("BAD_REQUEST", 415);
    }
    if (Number(request.headers["content-length"] ?? 0) > config.maxFileBytes) {
      input.resume();
      throw new AppError("FILE_TOO_LARGE", 413);
    }
    const abort = new AbortController();
    const cancel = () => abort.abort();
    reply.raw.once("close", cancel);
    const timer = setTimeout(cancel, 45_000);
    timer.unref();
    try {
      await operate(request, (ws) => ws.upload(query(request, "path") ?? "", query(request, "name"), input, abort.signal), 55_000);
      return reply.code(201).send({ ok: true });
    } catch (error) {
      if (!input.destroyed) input.resume();
      throw error;
    } finally {
      reply.raw.off("close", cancel);
      clearTimeout(timer);
    }
  });
  app.get("/api/files/download", { exposeHeadRoute: false }, async (request, reply) => {
    const owner = ownerOf(request);
    const release = await claimRead(owner);
    const name = query(request, "name");
    const path = query(request, "path") ?? "";
    try {
      const stream = await bounded(owner, async () => {
        try {
          const workspace = active(owner).workspace ?? (await freshWorkspace(owner)).workspace;
          if (!workspace) throw new AppError("WORKSPACE_DENIED", 403);
          return await workspace.download(path, name);
        } catch (error) { throw sftpError(error); }
      });
      const cancel = () => stream.destroy();
      const timer = setTimeout(cancel, 45_000);
      timer.unref();
      reply.raw.once("close", cancel);
      void finished(stream, { cleanup: true }).catch(() => {}).finally(() => {
        clearTimeout(timer);
        reply.raw.off("close", cancel);
        release();
      });
      return reply
        .type("application/octet-stream")
        .header("Content-Disposition", safeAttachment(name as string))
        .header("Content-Security-Policy", "sandbox; default-src 'none'")
        .send(stream);
    } catch (error) {
      release();
      throw error;
    }
  });
  deployRoutes(app, config.dataDirectory, ownerOf, owners.valid);
  return app;
}
