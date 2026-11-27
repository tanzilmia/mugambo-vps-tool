import { randomBytes } from "node:crypto";
import { createServer, request, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from "node:http";
import { AppError } from "@mugambo/shared";
import { DeploymentTarget, forwardManaged } from "@mugambo/server-ops";
import { equalSecret, type Connection } from "../owner.ts";
import type { Store } from "./store.ts";

const prefix = "/__mugambo_launch";
const secret = () => randomBytes(24).toString("base64url");
const hop = new Set(["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade"]);
function endToEnd(headers: IncomingHttpHeaders) {
  const named = new Set(String(headers.connection ?? "").toLowerCase().split(",").map((value) => value.trim()));
  return Object.fromEntries(Object.entries(headers).filter(([name]) => !hop.has(name) && !named.has(name)));
}
function page(reply: ServerResponse, status: number, text: string) {
  reply.writeHead(status, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" });
  reply.end(text);
}

export function previewService(store: Store) {
  const listeners = new Map<string, { stop: () => void; ticket: () => string; connection: Connection }>();
  return {
    async open(project: string, connection: Connection, stillConnected: () => boolean) {
      const existing = listeners.get(project);
      if (existing?.connection === connection) return existing.ticket();
      if (existing) existing.stop();
      if (listeners.size >= 8) throw new AppError("BUSY", 409);
      const live = store.active(project, connection.target);
      const initial = new DeploymentTarget(connection.client, live.access, { project, release: live.id });
      const ip = await initial.address();
      const channel = await forwardManaged(connection.client, ip, live.settings.port);
      channel.destroy();
      if (!stillConnected()) throw new AppError("DISCONNECTED", 409);
      const access = secret();
      const cookie = "mg_preview_" + randomBytes(8).toString("hex");
      const tickets = new Map<string, number>();
      const lifetime = 20 * 60 * 1000;
      const expiry = Date.now() + lifetime;
      let port = 0;
      let activeStreams = 0;
      let cached = { id: live.id, ip, resolvesAt: Date.now() + 3000 };
      let pending: { id: string; address: Promise<string> } | undefined;

      function visit(req: IncomingMessage, reply: ServerResponse) {
        if (req.headers.host !== `localhost:${port}` || !req.url?.startsWith("/") || req.url.startsWith("//")) return page(reply, 403, "This preview only accepts local requests.");
        if (!stillConnected() || Date.now() >= expiry) return page(reply, 410, "Open a new preview from Mugambo.");
        const url = new URL(req.url, `http://localhost:${port}`);
        if (url.pathname === prefix) {
          const supplied = url.searchParams.get("ticket") ?? "";
          const valid = tickets.get(supplied);
          tickets.delete(supplied);
          if (req.method !== "GET" || !valid || valid < Date.now()) return page(reply, 403, "Open a new preview from Mugambo.");
          const nonce = secret();
          reply.writeHead(200, {
            "Content-Type": "text/html; charset=utf-8", "Referrer-Policy": "no-referrer", "Cache-Control": "no-store",
            "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; frame-ancestors 'none'; base-uri 'none'`,
            "Set-Cookie": `${cookie}=${access}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.max(1, Math.floor((expiry - Date.now()) / 1000))}`,
          });
          reply.end(`<!doctype html><title>Opening preview</title><script nonce="${nonce}">location.replace("/")</script><a href="/">Open preview</a>`);
          return;
        }
        const cookies = (req.headers.cookie ?? "").split(";").map((value) => value.trim());
        const session = cookies.find((value) => value.startsWith(cookie + "="))?.slice(cookie.length + 1);
        if (!session || !equalSecret(session, access) || ["cross-site", "same-site"].includes(String(req.headers["sec-fetch-site"]))) {
          return page(reply, 403, "Open this preview from the authenticated Mugambo dashboard.");
        }
        if (activeStreams >= 32) return page(reply, 503, "Too many active preview requests.");
        activeStreams++;
        reply.once("close", () => { activeStreams--; });
        void proxy(req, reply).catch(() => {
          if (reply.destroyed) return;
          if (reply.headersSent) reply.destroy();
          else page(reply, 502, "The app is not responding. Check its runtime logs in Mugambo.");
        });
      }

      async function proxy(incoming: IncomingMessage, outgoing: ServerResponse) {
        const release = store.active(project, connection.target);
        if (cached.id !== release.id || cached.resolvesAt <= Date.now()) {
          if (!pending || pending.id !== release.id) {
            pending = { id: release.id, address: new DeploymentTarget(connection.client, release.access, { project, release: release.id }).address() };
          }
          const lookup = pending;
          try {
            const address = await lookup.address;
            cached = { id: release.id, ip: address, resolvesAt: Date.now() + 3000 };
          } finally {
            if (pending === lookup) pending = undefined;
          }
        }
        const stream = await forwardManaged(connection.client, cached.ip, release.settings.port);
        if (outgoing.destroyed) { stream.destroy(); return; }
        const headers = endToEnd(incoming.headers);
        delete headers.cookie;
        delete headers.authorization;
        delete headers["x-mugambo-csrf"];
        delete headers["proxy-authorization"];
        delete headers.referer;
        const upstream = request({
          method: incoming.method, host: "127.0.0.1", port: release.settings.port, path: incoming.url,
          headers, createConnection: () => stream,
        });
        // ssh2 channels are duplex streams, not net.Socket instances with socket timeouts.
        const deadline = setTimeout(() => upstream.destroy(), 45_000);
        deadline.unref();
        incoming.once("error", () => upstream.destroy());
        outgoing.once("close", () => { clearTimeout(deadline); upstream.destroy(); stream.destroy(); });
        upstream.on("response", (result) => {
          const sent = endToEnd(result.headers);
          sent["referrer-policy"] = "no-referrer";
          sent["x-content-type-options"] = "nosniff";
          sent["cache-control"] = "no-store";
          delete sent["set-cookie"];
          outgoing.writeHead(result.statusCode ?? 502, sent);
          result.on("error", () => outgoing.destroy());
          result.pipe(outgoing);
        });
        upstream.on("error", () => {
          incoming.resume();
          if (outgoing.destroyed) return;
          if (outgoing.headersSent) outgoing.destroy();
          else page(outgoing, 502, "The app is not responding.");
        });
        incoming.pipe(upstream);
      }

      const server = createServer({ requestTimeout: 30_000, headersTimeout: 10_000 }, visit);
      server.on("upgrade", (_request, socket) => socket.destroy());
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => { server.off("error", reject); resolve(); });
      });
      const bind = server.address();
      if (!bind || typeof bind === "string") { server.close(); throw new AppError("PREVIEW_UNAVAILABLE", 503); }
      port = bind.port;
      function stop() {
        clearInterval(timer);
        server.close();
        server.closeAllConnections();
        if (listeners.get(project)?.stop === stop) listeners.delete(project);
      }
      const timer = setInterval(() => {
        if (!stillConnected() || Date.now() >= expiry) stop();
      }, 2000);
      timer.unref();
      listeners.set(project, { stop, connection, ticket() {
        for (const [key, until] of tickets) if (until < Date.now()) tickets.delete(key);
        const oldest = tickets.keys().next().value;
        if (tickets.size >= 8 && oldest) tickets.delete(oldest);
        const value = secret();
        tickets.set(value, Date.now() + 45_000);
        return `http://localhost:${port}${prefix}?ticket=${value}`;
      } });
      return listeners.get(project)!.ticket();
    },
    close() { for (const server of listeners.values()) server.stop(); },
  };
}
