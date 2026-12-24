import http from "node:http";
import fs from "node:fs";
import path from "node:path";
const ROOT = process.argv[2], PORT = Number(process.argv[3]), API = Number(process.argv[4]);
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".webp": "image/webp", ".png": "image/png", ".jpg": "image/jpeg", ".woff2": "font/woff2", ".json": "application/json", ".ico": "image/x-icon" };
http.createServer((req, res) => {
  if (req.url.startsWith("/api/")) {
    const up = http.request({ host: "127.0.0.1", port: API, path: req.url, method: req.method, headers: req.headers }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
    up.on("error", () => { res.writeHead(502); res.end("backend down"); });
    req.pipe(up); res.on("close", () => up.destroy());
    return;
  }
  const clean = decodeURIComponent(req.url.split("?")[0]);
  let file = path.join(ROOT, clean);
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(ROOT, "index.html");
  res.writeHead(200, { "Content-Type": types[path.extname(file)] ?? "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
}).listen(PORT, "127.0.0.1", () => console.log("listening", PORT));
