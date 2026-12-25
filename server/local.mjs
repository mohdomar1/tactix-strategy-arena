import { createServer } from "node:http";
import {
  randomUUID,
  randomBytes,
  scrypt,
  createHash,
  timingSafeEqual,
} from "node:crypto";
import { parseArgs, promisify } from "node:util";
import { realpath, stat, readFile } from "node:fs/promises";
import {
  dirname,
  resolve,
  extname,
  relative,
  isAbsolute,
  sep,
} from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { initializeDatabase } from "./sqlite.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const derive = promisify(scrypt);
const ttl = 7 * 24 * 60 * 60 * 1000;
const cookieName = "tactix_session";
const bodyLimit = 16384;
const mime = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
};
const reply = (data, status = 200, headers = {}) =>
  Response.json(data, {
    status,
    headers: { "Cache-Control": "no-store", ...headers },
  });
class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
function limiter() {
  const buckets = new Map();
  let cleanup = 0;
  return (key, max) => {
    const now = Date.now();
    if (now >= cleanup) {
      for (const [key, b] of buckets) if (b.end <= now) buckets.delete(key);
      cleanup = now + 60_000;
    }
    let b = buckets.get(key);
    if (!b || b.end <= now) {
      b = { end: now + 60_000, count: 0 };
      buckets.set(key, b);
    }
    if (++b.count > max)
      throw new HttpError(429, "Too many requests. Try again in a minute.");
  };
}
const hashToken = (token) => createHash("sha256").update(token).digest("hex");
const cookie = (token, seconds, secure) =>
  cookieName +
  "=" +
  token +
  "; HttpOnly; SameSite=Lax; Path=/; Max-Age=" +
  seconds +
  (secure ? "; Secure" : "");
function sessionKey(request) {
  const header = request.headers.get("Cookie") || "";
  const value = header
    .split(";")
    .map((s) => s.trim())
    .find((s) => s.startsWith(cookieName + "="))
    ?.slice(cookieName.length + 1);
  return /^[A-Za-z0-9_-]{43}$/.test(value || "") ? hashToken(value) : null;
}
function checkOrigin(req, origin) {
  if (req.method === "GET" || req.method === "HEAD") return;
  const sender = req.headers.get("Origin");
  if (
    req.headers.get("Sec-Fetch-Site") === "cross-site" ||
    (sender ? sender !== origin : req.headers.get("X-Tactix-Client") !== "api")
  ) {
    throw new HttpError(403, "Same-origin requests are required.");
  }
}
function getOrigin(value) {
  if (!value) return "";
  const url = new URL(value);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new Error("PUBLIC_ORIGIN must be an HTTP(S) origin");
  }
  return url.origin;
}
async function readBody(message) {
  if (["GET", "HEAD"].includes(message.method)) return undefined;
  if (Number(message.headers["content-length"] || 0) > bodyLimit)
    throw new HttpError(413, "Request too large.");
  let size = 0;
  const chunks = [];
  for await (const chunk of message) {
    size += chunk.length;
    if (size > bodyLimit) throw new HttpError(413, "Request too large.");
    chunks.push(chunk);
  }
  return chunks.length ? Buffer.concat(chunks) : undefined;
}
function within(directory, filename) {
  const sub = relative(directory, filename);
  return !isAbsolute(sub) && sub !== ".." && !sub.startsWith(".." + sep);
}
async function staticFile(directory, path, method) {
  if (!["GET", "HEAD"].includes(method))
    return reply({ error: "Method not allowed." }, 405);
  try {
    path = decodeURIComponent(path);
  } catch {
    return reply({ error: "Invalid URL." }, 400);
  }
  if (
    path.includes("\0") ||
    path.includes("\\") ||
    path.split("/").some((s) => s.startsWith("."))
  )
    return reply({ error: "File unavailable." }, 404);
  let file = resolve(directory, "." + (path === "/" ? "/index.html" : path));
  if (!within(directory, file))
    return reply({ error: "File unavailable." }, 404);
  try {
    let info = await stat(file).catch(() => null);
    if (!info?.isFile() && !extname(path)) {
      file = resolve(directory, "index.html");
      info = await stat(file);
    }
    if (
      !info?.isFile() ||
      !within(await realpath(directory), await realpath(file))
    )
      return reply({ error: "File unavailable." }, 404);
    return new Response(method === "HEAD" ? null : await readFile(file), {
      headers: {
        "Content-Type": mime[extname(file)] || "application/octet-stream",
        "Content-Length": String(info.size),
        "Cache-Control": "no-cache",
        "Content-Security-Policy":
          "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; worker-src 'self'; base-uri 'self'; object-src 'none'; form-action 'self'; frame-ancestors 'none'",
      },
    });
  } catch (e) {
    if (["ENOENT", "ENOTDIR"].includes(e.code))
      return reply({ error: "File unavailable. Run npm run build." }, 404);
    throw e;
  }
}

/** Returns an unbound HTTP server and the D1-shaped standalone datastore. */
export async function createLocalApplication(options = {}) {
  const originOverride = getOrigin(
    options.publicOrigin ?? (process.env.PUBLIC_ORIGIN || process.env.RENDER_EXTERNAL_URL),
  );
  const staticRoot = resolve(
    options.staticRoot ?? resolve(root, "dist/client"),
  );
  const handleApi =
    options.handleApi ??
    (await import("../dist-lib/server/service.js")).handleApi;
  const backend = options.databaseBackend ?? process.env.DATABASE_BACKEND ?? "sqlite";
  const schemaPath = options.schemaPath ?? resolve(root, "server/schema.sql");
  if (!["sqlite", "turso"].includes(backend))
    throw new Error("DATABASE_BACKEND must be sqlite or turso");
  if (backend === "turso" && !originOverride.startsWith("https:"))
    throw new Error("Cloud mode requires an explicit HTTPS PUBLIC_ORIGIN");
  const db = options.database ?? (backend === "turso"
    ? await (await import("./turso.mjs")).initializeTursoDatabase({
        url: process.env.TURSO_DATABASE_URL,
        authToken: process.env.TURSO_AUTH_TOKEN,
        schemaPath,
      })
    : initializeDatabase(
        options.databasePath ?? process.env.DATABASE_PATH ?? resolve(root, "data/tactix.sqlite"),
        schemaPath,
      ));
  const limit = limiter();
  const listeners = new Map();
  function subscribe(matchId, key, outgoing) {
    let clients = listeners.get(matchId);
    if (!clients) {
      clients = new Set();
      listeners.set(matchId, clients);
    }
    if (clients.size >= 12)
      throw new HttpError(429, "Too many open match windows.");
    outgoing.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store",
      "X-Accel-Buffering": "no",
    });
    outgoing.write(": connected\n\n");
    clients.add(outgoing);
    let checking = false;
    const heartbeat = setInterval(async () => {
      if (checking || outgoing.destroyed || outgoing.writableEnded) return;
      checking = true;
      try {
        const active = await db.prepare(
          "SELECT 1 FROM local_sessions WHERE digest=? AND expires_at>?",
        ).bind(key, Date.now()).first();
        if (outgoing.destroyed || outgoing.writableEnded) return;
        if (!active) outgoing.end();
        else outgoing.write(": heartbeat\n\n");
      } catch {
        outgoing.end();
      } finally {
        checking = false;
      }
    }, 15000);
    outgoing.on("close", () => {
      clearInterval(heartbeat);
      clients.delete(outgoing);
      if (!clients.size) listeners.delete(matchId);
    });
  }
  let hashing = 0;
  const revoke = async (key) => {
    if (key)
      await db.prepare("DELETE FROM local_sessions WHERE digest=?").bind(key).run();
  };
  async function begin(userId, oldKey, secure, status) {
    const token = randomBytes(32).toString("base64url");
    const now = Date.now();
    await db.batch([
      ...(oldKey ? [db.prepare("DELETE FROM local_sessions WHERE digest=?").bind(oldKey)] : []),
      db.prepare("DELETE FROM local_sessions WHERE expires_at<=?").bind(now),
      db.prepare("INSERT INTO local_sessions(digest,user_id,expires_at) VALUES(?,?,?)")
        .bind(hashToken(token), userId, now + ttl),
    ]);
    return reply({ provider: "local", userId }, status, {
      "Set-Cookie": cookie(token, ttl / 1000, secure),
    });
  }
  async function auth(req, path, userId, key, ip, secure) {
    if (req.method === "GET" && path === "/auth/info")
      return reply({ provider: "local", userId, matchStream: true });
    if (req.method !== "POST")
      return reply({ error: "Method not allowed." }, 405);
    if (path === "/auth/logout") {
      await revoke(key);
      return reply({ provider: "local", userId: null }, 200, {
        "Set-Cookie": cookie("", 0, secure),
      });
    }
    if (!["/auth/register", "/auth/login"].includes(path))
      return reply({ error: "Route not found." }, 404);
    limit("auth:" + ip, 30);
    if (req.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json")
      return reply({ error: "Use a JSON request." }, 415);
    let fields;
    try {
      fields = await req.json();
    } catch {
      return reply({ error: "Invalid JSON." }, 400);
    }
    const username =
      typeof fields?.username === "string"
        ? fields.username.trim().toLowerCase()
        : "";
    const password = fields?.password;
    if (
      !/^[a-z0-9_-]{3,24}$/.test(username) ||
      typeof password !== "string" ||
      password.length < 10 ||
      password.length > 128
    ) {
      return reply(
        {
          error:
            "Use a 3–24 character username (letters, digits, hyphens or underscores) and a 10–128 character password.",
        },
        400,
      );
    }
    limit("account:" + ip + ":" + username, 10);
    if (hashing >= 4)
      return reply({ error: "Sign-in is busy. Try again shortly." }, 429);
    hashing++;
    try {
      const registering = path === "/auth/register";
      const row = await db
        .prepare(
          "SELECT user_id,salt,password_hash FROM local_credentials WHERE username=?",
        )
        .bind(username).first();
      const salt = registering
        ? randomBytes(16)
        : Buffer.from(row?.salt ?? "696449ea66937eb785904fcaaddd00f0", "hex");
      const hash = await derive(password, salt, 64, {
        N: 32768,
        r: 8,
        p: 1,
        maxmem: 64 * 1024 * 1024,
      });
      if (registering) {
        const id = randomUUID();
        const info = await db
          .prepare(
            "INSERT INTO local_credentials(user_id,username,salt,password_hash) VALUES(?,?,?,?) ON CONFLICT(username) DO NOTHING",
          )
          .bind(id, username, salt.toString("hex"), hash.toString("hex")).run();
        if (!info.meta.changes)
          return reply({ error: "That username is unavailable." }, 409);
        return await begin(id, key, secure, 201);
      }
      const valid = timingSafeEqual(
        hash,
        row ? Buffer.from(row.password_hash, "hex") : Buffer.alloc(64),
      );
      return valid && row
        ? await begin(row.user_id, key, secure, 200)
        : reply({ error: "Incorrect username or password." }, 401);
    } finally {
      hashing--;
    }
  }
  const server = createServer(
    { requestTimeout: 20000, headersTimeout: 10000 },
    async (incoming, outgoing) => {
      try {
        if (!incoming.url?.startsWith("/") || incoming.url.startsWith("//"))
          throw new HttpError(400, "Invalid URL.");
        const origin =
          originOverride ||
          new URL("http://" + (incoming.headers.host || "localhost")).origin;
        const url = new URL(incoming.url, origin);
        const dynamic =
          url.pathname.startsWith("/api/") || url.pathname.startsWith("/auth/");
        const ip = incoming.socket.remoteAddress || "localhost";
        if (dynamic) limit("api:" + ip, 480);
        const req = new Request(url, {
          method: incoming.method,
          headers: incoming.headers,
          body: await readBody(incoming),
        });
        let response;
        if (dynamic) {
          checkOrigin(req, origin);
          const key = sessionKey(req);
          const session = key ? await db.prepare(
            "SELECT user_id FROM local_sessions WHERE digest=? AND expires_at>?",
          ).bind(key, Date.now()).first() : null;
          const userId = session?.user_id ?? null;
          const stream = url.pathname.match(
            /^\/api\/matches\/([\w-]+)\/stream$/,
          );
          if (stream && req.method === "GET") {
            if (!userId)
              throw new HttpError(401, "Sign in to follow this match.");
            const member = await db
              .prepare(
                "SELECT 1 FROM matches m JOIN profiles p ON p.id IN (m.x,m.o) WHERE m.id=? AND p.principal=?",
              )
              .bind(stream[1], userId).first();
            if (!member)
              throw new HttpError(404, "Match unavailable to this account.");
            subscribe(stream[1], key, outgoing);
            return;
          }
          response = url.pathname.startsWith("/auth/")
            ? await auth(
                req,
                url.pathname,
                userId,
                key,
                ip,
                origin.startsWith("https:"),
              )
            : await handleApi(req, db, userId);
          const change = url.pathname.match(
            /^\/api\/matches\/([\w-]+)\/actions$/,
          );
          if (change && req.method === "POST" && response.ok) {
            for (const client of listeners.get(change[1]) ?? [])
              client.write("event: changed\ndata: {}\n\n");
          }
        } else
          response = await staticFile(staticRoot, url.pathname, req.method);
        outgoing.writeHead(response.status, {
          ...Object.fromEntries(response.headers),
          "X-Content-Type-Options": "nosniff",
          "Referrer-Policy": "same-origin",
          ...(dynamic ? { "Cache-Control": "no-store, private" } : {}),
        });
        outgoing.end(Buffer.from(await response.arrayBuffer()));
      } catch (e) {
        const code = e instanceof HttpError ? e.status : 500;
        if (!outgoing.headersSent)
          outgoing.writeHead(code, {
            "Content-Type": "application/json",
            "Cache-Control": "no-store",
          });
        outgoing.end(
          JSON.stringify({
            error:
              code === 500 ? "Unable to complete this request." : e.message,
          }),
        );
      }
    },
  );
  server.on("close", () => db.close());
  return { server, db };
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const { values } = parseArgs({
    options: {
      host: { type: "string" },
      port: { type: "string" },
      strictPort: { type: "boolean" },
    },
  });
  const host = values.host || process.env.HOST || "127.0.0.1";
  const port = Number(values.port || process.env.PORT || 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error("PORT must be between 1 and 65535.");
  const { server } = await createLocalApplication();
  server.listen(port, host, () =>
    console.log(
      "TACTIX listening on http://" + host + ":" + server.address().port,
    ),
  );
  for (const sig of ["SIGINT", "SIGTERM"])
    process.on(sig, () => server.close());
}
