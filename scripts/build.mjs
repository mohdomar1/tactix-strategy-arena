import { mkdir, cp, readdir, readFile, writeFile, rm } from "node:fs/promises";
import { extname, join, relative, sep } from "node:path";
import { createHash } from "node:crypto";
import { build } from "esbuild";
const client = "dist/client",
  files = {};
const mimes = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webmanifest": "application/manifest+json",
  ".txt": "text/plain",
};
await rm("dist", { recursive: true, force: true });
await mkdir(client, { recursive: true });
await cp("public", client, { recursive: true });
for (const name of ["client", "shared"])
  await cp("dist-lib/" + name, join(client, name), { recursive: true });
async function collect(path) {
  for (const dirent of await readdir(path, { withFileTypes: true })) {
    const full = join(path, dirent.name);
    if (dirent.isDirectory()) {
      await collect(full);
      continue;
    }
    const url = "/" + relative(client, full).split(sep).join("/");
    files[url] = [
      mimes[extname(full)] ?? "application/octet-stream",
      (await readFile(full)).toString("base64"),
    ];
  }
}
await collect(client);
const hash = createHash("sha256")
  .update(JSON.stringify(files))
  .digest("hex")
  .slice(0, 12);
const template = await readFile("scripts/offline-worker.js", "utf8");
const worker = template
  .replace("__CACHE__", JSON.stringify("tactix-shell-" + hash))
  .replace("__FILES__", JSON.stringify(Object.keys(files)));
await writeFile(client + "/sw.js", worker);
files["/sw.js"] = [mimes[".js"], Buffer.from(worker).toString("base64")];
await build({
  entryPoints: ["server/worker.mjs"],
  outfile: "dist/server/index.js",
  bundle: true,
  platform: "browser",
  target: "es2022",
  format: "esm",
  plugins: [
    {
      name: "assets",
      setup(b) {
        b.onResolve({ filter: /^tactix:assets$/ }, () => ({
          path: "assets",
          namespace: "static",
        }));
        b.onLoad({ filter: /.*/, namespace: "static" }, () => ({
          contents: JSON.stringify(files),
          loader: "json",
        }));
      },
    },
  ],
});
await mkdir("dist/.openai", { recursive: true });
// The private Sites manifest is intentionally ignored by Git.
try {
  await cp(".openai/hosting.json", "dist/.openai/hosting.json");
} catch (error) {
  if (error.code !== "ENOENT") throw error;
  console.log("No private Sites manifest: standalone build and unbound Worker only.");
}
await cp("drizzle", "dist/.openai/drizzle", { recursive: true });
console.log("Built standalone browser assets and Sites Worker.");
