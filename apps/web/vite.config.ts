import { readFileSync } from "node:fs";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin, type ProxyOptions } from "vite";

/**
 * The Node server (apps/server) is the origin in production; `pnpm dev` proxies `/api` to one
 * running locally on its default port. Its public URL is this dev server's origin, because the
 * browser's requests (and their Origin header) come from here:
 *
 *   pnpm --filter @ayrical-rf/server build
 *   RF_STUDIO_PUBLIC_URL=http://127.0.0.1:4174 node apps/server/dist/server.js
 */
const SERVER_ORIGIN = "http://127.0.0.1:8080";

/**
 * Opt-in read-only preview against a deployed Studio (UI review with real data):
 *
 *   STUDIO_UPSTREAM=https://studio.example.com STUDIO_COOKIE_JAR=/path/to/jar pnpm dev
 *
 * `/api` is proxied upstream with the session cookie from a Netscape cookie jar, and every
 * request other than GET/HEAD is refused with 405 before it reaches the proxy, so the preview
 * can never mutate the deployment. Dev server only; nothing here reaches the production bundle.
 */
function readOnlyUpstream(upstream: string, cookieJar: string): [Plugin, ProxyOptions] {
  const cookie = readFileSync(cookieJar, "utf8")
    .split("\n")
    .filter((line) => line.startsWith("#HttpOnly_") || !line.startsWith("#"))
    .map((line) => line.split("\t"))
    .filter((fields) => fields.length === 7)
    .map((fields) => `${fields[5]}=${fields[6]?.trim()}`)
    .join("; ");
  const refuseWrites: Plugin = {
    name: "studio-upstream-read-only",
    configureServer(server) {
      server.middlewares.use("/api", (request, response, next) => {
        if (request.method === "GET" || request.method === "HEAD") return next();
        response.statusCode = 405;
        response.setHeader("content-type", "application/json");
        response.end(
          JSON.stringify({
            error: { code: "method_not_allowed", message: "Read-only upstream preview" },
          }),
        );
      });
    },
  };
  const proxy: ProxyOptions = {
    target: upstream,
    changeOrigin: true,
    configure(server) {
      server.on("proxyReq", (proxyRequest) => {
        proxyRequest.setHeader("cookie", cookie);
        proxyRequest.setHeader("origin", upstream);
      });
    },
  };
  return [refuseWrites, proxy];
}

const upstream = process.env.STUDIO_UPSTREAM;
const cookieJar = process.env.STUDIO_COOKIE_JAR;
const preview = upstream && cookieJar ? readOnlyUpstream(upstream, cookieJar) : undefined;

export default defineConfig({
  plugins: [
    ...(preview ? [preview[0]] : []),
    react(),
    {
      name: "ntia-itm-license",
      generateBundle() {
        this.emitFile({
          type: "asset",
          fileName: "legal/NTIA-ITM-LICENSE.md",
          source: readFileSync(
            new URL("../../packages/itm-native/third_party/ntia-itm/LICENSE.md", import.meta.url),
            "utf8",
          ),
        });
      },
    },
  ],
  worker: { format: "es" },
  build: {
    sourcemap: "hidden",
    // MapLibre is isolated in the lazy project-viewer chunk (~290 KiB gzip); the
    // landing page and sign-in never load it. Keep the warning just above it.
    chunkSizeWarningLimit: 1_100,
  },
  preview: { proxy: {} },
  server: {
    host: "127.0.0.1",
    port: 4174,
    proxy: {
      "/api": preview?.[1] ?? { target: SERVER_ORIGIN, changeOrigin: false },
    },
  },
});
