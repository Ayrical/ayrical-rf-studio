import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// sql.js (Emscripten) executes `require("fs")` and reads `__dirname` when it
// detects Node. esbuild's ESM output satisfies neither by default: its
// __require helper only works when a module-scope `require` exists at runtime.
// Every Node-targeted ESM bundle that transitively includes import-core needs
// these shims injected ahead of the bundle, so the bundling lives here instead
// of inline package.json shell strings (which cannot carry the required
// newline after the shebang portably across CI platforms).
const NODE_ESM_SHIMS = `import { createRequire as __rfstudioCreateRequire } from 'node:module';
import { fileURLToPath as __rfstudioFileURLToPath } from 'node:url';
import { dirname as __rfstudioPathDirname } from 'node:path';
const require = __rfstudioCreateRequire(import.meta.url);
const __filename = __rfstudioFileURLToPath(import.meta.url);
const __dirname = __rfstudioPathDirname(__filename);
`;

const args = process.argv.slice(2);
const entryPoints = [];
const external = [];
const conditions = [];
let shebang = false;
let outfile;
let outdir;
let target;

for (let index = 0; index < args.length; index += 1) {
  const flag = args[index];
  const value = () => {
    index += 1;
    if (index >= args.length) throw new Error(`Missing value for ${flag}`);
    return args[index];
  };
  if (flag === "--shebang") shebang = true;
  else if (flag === "--entry") entryPoints.push(value());
  else if (flag === "--external") external.push(value());
  else if (flag === "--conditions") conditions.push(value());
  else if (flag === "--outfile") outfile = value();
  else if (flag === "--outdir") outdir = value();
  else if (flag === "--target") target = value();
  else throw new Error(`Unknown flag ${flag}`);
}

if (entryPoints.length === 0 || (outfile === undefined) === (outdir === undefined)) {
  console.error(
    "usage: node bundle-node-esm.mjs [--shebang] --entry <file>... (--outfile <file> | --outdir <dir>) [--external <spec>...] [--conditions <name>...] [--target <target>]",
  );
  process.exit(2);
}

const { build } = createRequire(pathToFileURL(join(process.cwd(), "package.json")))("esbuild");

await build({
  entryPoints,
  bundle: true,
  platform: "node",
  format: "esm",
  sourcemap: true,
  banner: { js: `${shebang ? "#!/usr/bin/env node\n" : ""}${NODE_ESM_SHIMS}` },
  ...(outfile ? { outfile } : { outdir }),
  ...(external.length > 0 ? { external } : {}),
  ...(conditions.length > 0 ? { conditions } : {}),
  ...(target ? { target } : {}),
});
