import { createServer } from "node:http";

createServer((request, reply) => {
  const path = new URL(request.url ?? "/", "http://localhost").pathname;
  if (path === "/health") {
    reply.writeHead(200, { "Content-Type": "application/json" });
    reply.end(JSON.stringify({ status: "ok" }));
  } else if (path === "/") {
    reply.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    reply.end("<!doctype html><title>Mugambo Node sample</title><h1>Hello from a Mugambo Node.js release</h1>");
  } else {
    reply.writeHead(404);
    reply.end("Not found");
  }
}).listen(Number(process.env.PORT ?? 3000), "0.0.0.0");
