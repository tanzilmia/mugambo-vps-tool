import { createServer, request } from "node:http";
import next from "next";

const host = "127.0.0.1";
const webPort = Number(process.env.MUGAMBO_WEB_PORT || 3030);
const apiPort = Number(process.env.MUGAMBO_API_PORT || 3031);
const dev = process.env.NODE_ENV !== "production";

const hopHeaders = new Set([
  "connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
  "proxy-connection", "te", "trailer", "transfer-encoding", "upgrade",
]);

function endToEnd(headers) {
  const namedHops = new Set(String(headers.connection ?? "").toLowerCase().split(",").map((value) => value.trim()));
  return Object.fromEntries(Object.entries(headers).filter(([name]) => !hopHeaders.has(name) && !namedHops.has(name)));
}

// Route API traffic before it reaches Next.js so file transfers retain Node stream
// backpressure instead of being buffered and truncated by a framework rewrite.
function api(incoming, outgoing) {
  const upstream = request({ hostname: host, port: apiPort, method: incoming.method, path: incoming.url, headers: endToEnd(incoming.headers) });
  upstream.setTimeout(65_000, () => upstream.destroy());
  incoming.once("error", () => upstream.destroy());
  outgoing.once("close", () => { if (!outgoing.writableFinished) upstream.destroy(); });
  upstream.once("response", (result) => {
    if (outgoing.destroyed) { result.destroy(); return; }
    outgoing.writeHead(result.statusCode ?? 502, endToEnd(result.headers));
    result.once("error", () => outgoing.destroy());
    outgoing.once("close", () => { if (!outgoing.writableFinished) result.destroy(); });
    result.pipe(outgoing);
  });
  upstream.once("error", () => {
    incoming.resume();
    if (outgoing.destroyed) return;
    if (outgoing.headersSent) outgoing.destroy();
    else {
      outgoing.writeHead(502, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      outgoing.end(JSON.stringify({ error: { code: "INTERNAL" } }));
    }
  });
  incoming.pipe(upstream);
}

const server = createServer({ requestTimeout: 60_000, headersTimeout: 15_000 }, (incoming, outgoing) => {
  if (incoming.headers.host !== `${host}:${webPort}` || !incoming.url?.startsWith("/")) {
    outgoing.writeHead(403);
    outgoing.end();
    return;
  }
  if (incoming.url.startsWith("/api/")) {
    api(incoming, outgoing);
    return;
  }
  void render(incoming, outgoing).catch(() => {
    if (outgoing.headersSent) outgoing.destroy();
    else { outgoing.writeHead(500); outgoing.end(); }
  });
});
const app = next({ dev, hostname: host, port: webPort, httpServer: server });
const render = app.getRequestHandler();

await app.prepare();
server.listen(webPort, host, () => console.log(`Mugambo web listening on ${host}:${webPort}`));
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    server.close(() => { void app.close().finally(() => process.exit(0)); });
    server.closeAllConnections();
  });
}
