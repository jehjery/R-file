import {devices} from './tree-devices.mjs';
import {route} from './tree-extra.mjs';
import { servePhonePreview } from './tree-phone-preview.mjs';
import { localFolderSize } from './tree-folder-size.mjs';
import { createServer, request } from "node:http";
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { join, extname } from "node:path";
import {
  existsSync,
  createReadStream,
  mkdirSync,
  writeFileSync,
  statSync,
} from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

const tools = import.meta.dirname;
const root = join(tools, "web");
const data = join(process.env.APPDATA || join(process.env.HOME,".config"), "RCloneManagerTree");
mkdirSync(data, { recursive: true });
const settings = join(data, "settings.json");
if (!existsSync(settings))
  writeFileSync(
    settings,
    JSON.stringify({
      core: {
        completed_onboarding: true,
        rclone_binary: join(tools,"rclone"),
      },
      general: { default_view: "nautilus" },
    }),
  );
const host = "127.0.0.1";
const uiPort = 19763;
const apiPort = 19764;
const origin = "http://" + host + ":" + uiPort;
const secret = randomBytes(32).toString("hex");
const session = randomBytes(32).toString("hex");
const authorization =
  "Basic " + Buffer.from("tree:" + secret).toString("base64");
const mime = {
  ".js": "text/javascript",
  ".css": "text/css",
  ".html": "text/html",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".wasm": "application/wasm",
  ".webmanifest": "application/manifest+json",
  ".png": "image/png",
  ".ico": "image/x-icon",
};
const server = createServer((req, res) => {
  const reject = (code) => res.writeHead(code).end();
  if (
    req.headers.host !== host + ":" + uiPort ||
    (req.headers.origin && req.headers.origin !== origin)
  )
    return reject(403);
  if (req.url === "/start/" + session) {
    res
      .writeHead(303, {
        "Set-Cookie": "tree=" + session + "; Path=/; HttpOnly; SameSite=Strict",
        Location: "/",
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
      })
      .end();
    return;
  }
  if (!req.headers.cookie?.split("; ").includes("tree=" + session))
    return reject(403);
  if(req.url==='/tree-devices.json'){
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Content-Type','application/json');
    devices().then(rows=>res.end(JSON.stringify(rows))).catch(()=>reject(503));
    return;
  }
  if(req.url==='/tree/home'){res.setHeader('Cache-Control','no-store');return res.end(JSON.stringify(process.env.USERPROFILE || process.env.HOME))}
  if(req.url.startsWith('/tree/folder-size?')){
    if(req.method!=='POST' || req.headers.origin!==origin) return reject(403);
    const path = new URL(req.url, origin).searchParams.get('path');
    const scan = new AbortController();
    res.on('close', () => scan.abort());
    localFolderSize(path, scan.signal).then(result => {
      if (res.destroyed) return;
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(result));
    }).catch(() => { if (!res.destroyed) reject(422) });
    return;
  }
  if(req.url.startsWith("/tree/phone-preview/"))return void servePhonePreview(req,res);
  if(req.url.startsWith("/tree/"))return route(req,res);
  if (req.url.startsWith("/api/")) {
    const headers = {
      ...req.headers,
      host: host + ":" + apiPort,
      authorization,
    };
    delete headers.cookie;
    delete headers.origin;
    const upstream = request(
      { host, port: apiPort, method: req.method, path: req.url, headers },
      (reply) => {
        delete reply.headers["set-cookie"];
        res.writeHead(reply.statusCode, reply.headers);
        reply.pipe(res);
      },
    );
    upstream.on("error", () => (res.headersSent ? res.destroy() : reject(502)));
    res.on("close", () => upstream.destroy());
    req.pipe(upstream);
    return;
  }
  let path;
  try {
    path = decodeURIComponent(new URL(req.url, origin).pathname);
  } catch {
    return reject(400);
  }
  if (path === "/" || path === "/nautilus" || path.startsWith("/nautilus/")) path = "/index.html";
  if (path.includes("..") || /[\\:\0]/.test(path)) return reject(400);
  const file = join(root, path);
  if (!statSync(file, { throwIfNoEntry: false })?.isFile()) return reject(404);
  res.writeHead(200, {
    "Content-Type": mime[extname(file)] || "application/octet-stream",
    "Cache-Control": "no-cache",
  });
  createReadStream(file)
    .on("error", () => res.destroy())
    .pipe(res);
});
export function start(){return new Promise((resolve,reject)=>{server.on("error",reject);server.listen(uiPort,host,async()=>{
  const backend = spawn(
    join(tools, "rclone-manager-server/rclone-manager-server"),
    ["--host", host, "--port", String(apiPort), "--data-dir", data],
    {
      env: {
        ...process.env,
        GOMEMLIMIT: process.env.GOMEMLIMIT || "128MiB",
        RCLONE_BUFFER_SIZE: process.env.RCLONE_BUFFER_SIZE || "4MiB",
        RCLONE_MAX_BUFFER_MEMORY: process.env.RCLONE_MAX_BUFFER_MEMORY || "64MiB",
        RCLONE_CHECKERS: process.env.RCLONE_CHECKERS || "4",
        RCLONE_MANAGER_USER: "tree",
        RCLONE_MANAGER_PASS: secret,
      },
      windowsHide: true,
      stdio: "ignore",
    },
  );
  process.on("exit", () => backend.kill());
  backend.on("error",reject);backend.on("exit",()=>reject(new Error("R-file server stopped")));
  for (let attempt = 0; attempt < 80; attempt++) {
    await delay(250);
    const ready = await fetch("http://" + host + ":" + apiPort + "/health", {
      signal: AbortSignal.timeout(1000),
    }).catch(() => null);
    if (!ready?.ok) continue;
    resolve(origin+"/start/"+session);return;
  }
 reject(new Error("R-file server timeout"));
});});}
export async function stop(){try{await fetch("http://127.0.0.1:"+apiPort+"/api/invoke?command=shutdown_app",{method:"POST",headers:{authorization,"Content-Type":"application/json"},body:JSON.stringify({command:"shutdown_app",args:{}}),signal:AbortSignal.timeout(5000)});await delay(700)}catch{}}
