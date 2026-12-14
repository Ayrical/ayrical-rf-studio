import { cp, rm } from "node:fs/promises";

const source = new URL("../apps/web/dist/", import.meta.url);
const destination = new URL("../apps/cli/dist/web/", import.meta.url);
await rm(destination, { recursive: true, force: true });
await cp(source, destination, { recursive: true, filter: (path) => !path.endsWith(".map") });
