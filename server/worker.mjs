import { handleApi } from "./service.ts";
import assets from "tactix:assets";
export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    const id = request.headers.get("oai-authenticated-user-id");
    if (path === "/auth/info")
      return Response.json(
        { provider: "sites", userId: id },
        { headers: { "Cache-Control": "private, no-store" } },
      );
    if (path.startsWith("/api/")) return handleApi(request, env.DB, id);
    if (!["GET", "HEAD"].includes(request.method))
      return new Response("Method unavailable", { status: 405 });
    const url = path === "/" ? "/index.html" : path;
    if (!Object.hasOwn(assets, url))
      return new Response("File unavailable", { status: 404 });
    const [mime, base64] = assets[url];
    return new Response(
      request.method === "HEAD"
        ? null
        : Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)),
      {
        headers: {
          "Content-Type": mime,
          "Cache-Control": "no-cache",
          "X-Content-Type-Options": "nosniff",
          "Referrer-Policy": "same-origin",
          "Content-Security-Policy":
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; worker-src 'self'; object-src 'none'; base-uri 'self'",
        },
      },
    );
  },
};
