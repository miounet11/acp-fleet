import http from "node:http";
import net from "node:net";
import { backendFromRuntime } from "./ui-runtime.js";

export interface ProxyOptions {
  host?: string;
  port?: number;
  hostname?: string;
  home?: string;
}

function targetFor(home?: string) {
  return backendFromRuntime(home);
}

export function createProxyServer(options: ProxyOptions = {}) {
  const hostname = options.hostname ?? "clavue";
  const server = http.createServer((req, res) => {
    const backend = targetFor(options.home);
    const headers = { ...req.headers, host: `${backend.host}:${backend.port}` };
    const proxyReq = http.request(
      {
        host: backend.host,
        port: backend.port,
        method: req.method,
        path: req.url,
        headers,
      },
      (proxyRes) => {
        res.writeHead(proxyRes.statusCode ?? 502, proxyRes.headers);
        proxyRes.pipe(res);
      },
    );
    proxyReq.on("error", (error) => {
      if (!res.headersSent) {
        res.writeHead(502, { "content-type": "application/json; charset=utf-8" });
      }
      res.end(JSON.stringify({ error: `无法转发到 ${backend.url}: ${error.message}`, hostname }));
    });
    req.pipe(proxyReq);
  });

  server.on("upgrade", (req, socket, head) => {
    const backend = targetFor(options.home);
    const upstream = net.connect(backend.port, backend.host, () => {
      const headerLines = [`${req.method} ${req.url} HTTP/1.1`];
      for (const [key, value] of Object.entries(req.headers)) {
        if (value === undefined) continue;
        headerLines.push(`${key}: ${Array.isArray(value) ? value.join(", ") : value}`);
      }
      upstream.write(`${headerLines.join("\r\n")}\r\n\r\n`);
      if (head.length) upstream.write(head);
      socket.pipe(upstream);
      upstream.pipe(socket);
    });
    upstream.on("error", () => socket.destroy());
    socket.on("error", () => upstream.destroy());
  });

  return server;
}

export async function startProxy(options: ProxyOptions = {}) {
  const host = options.host ?? "127.0.0.1";
  const port = options.port ?? 80;
  const hostname = options.hostname ?? "clavue";
  const server = createProxyServer({ ...options, host, port, hostname });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve());
  });
  const address = server.address();
  const actualPort = typeof address === "object" && address ? address.port : port;
  return {
    server,
    host,
    port: actualPort,
    hostname,
    url: actualPort === 80 ? `http://${hostname}` : `http://${hostname}:${actualPort}`,
  };
}
