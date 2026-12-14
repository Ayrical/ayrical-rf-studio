// Render only the public landing page. No account, project or server runtime ships here.
import { copyFile, writeFile } from "node:fs/promises";
import { build, createServer } from "vite";

const site = new URL("https://ayrical.github.io/ayrical-rf-studio/");
const repository = "https://github.com/Ayrical/ayrical-rf-studio";
const image = new URL("ridge-link.webp", site).href;
const output = "dist-site";
const server = await createServer({
  configFile: false,
  appType: "custom",
  esbuild: { jsx: "automatic" },
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});

async function render() {
  try {
    const { renderSite } = await server.ssrLoadModule("/scripts/site.tsx");
    return renderSite(site.pathname);
  } finally {
    await server.close();
  }
}

const body = await render();
await build({
  base: site.pathname,
  configFile: false,
  build: { outDir: output, emptyOutDir: true },
  plugins: [
    {
      name: "rf-studio-project-site",
      transformIndexHtml: {
        order: "pre",
        handler(html) {
          const title = html.match(/<title>(.+)<\/title>/)[1];
          const description = html.match(/name="description"\s+content="([^"]+)"/)[1];
          const schema = {
            "@context": "https://schema.org",
            "@type": "SoftwareApplication",
            name: "Ayrical RF Studio",
            url: site.href,
            description,
            image,
            applicationCategory: "DeveloperApplication",
            operatingSystem: "Cross-platform",
            license: `${repository}/blob/main/LICENSE`,
            downloadUrl: repository,
            offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
          };
          return html
            .replace(
              "</head>",
              `
          <link rel="canonical" href="${site.href}">
          <link rel="alternate" type="text/plain" href="llms.txt" title="Agent documentation">
          <meta property="og:type" content="website">
          <meta property="og:url" content="${site.href}">
          <meta property="og:title" content="${title}">
          <meta property="og:description" content="${description}">
          <meta property="og:image" content="${image}">
          <meta property="og:image:alt" content="A radio path between two forested ridges at sunset">
          <meta name="twitter:card" content="summary_large_image">
          <script type="application/ld+json">${JSON.stringify(schema)}</script>
          <link rel="stylesheet" href="/src/styles/site.css">
        </head>`,
            )
            .replace(/<body>[\s\S]*<\/body>/, () => `<body>${body}</body>`);
        },
      },
    },
  ],
});
await copyFile("../../llms.txt", `${output}/llms.txt`);
await writeFile(`${output}/.nojekyll`, "");
await writeFile(
  `${output}/sitemap.xml`,
  `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${site.href}</loc></url></urlset>
`,
);
