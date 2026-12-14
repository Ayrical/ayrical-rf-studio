import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import {
  haversineDistanceMeters,
  interpolateWgs84,
  type Wgs84Position,
} from "@ayrical-rf/map-core";
import { currentSnapshot, type ProjectLedger } from "@ayrical-rf/project-core";
import { z } from "zod";

const heightM = z.number().min(0.5).max(3000);
export const splatInputSchema = z.strictObject({
  fromSiteId: z.string().min(1),
  toSiteId: z.string().min(1),
  txHeightM: heightM,
  rxHeightM: heightM,
  frequencyMhz: z.number().min(20).max(20000),
  model: z.enum(["itm", "itwom"]),
  scenarioId: z.string().min(1).optional(),
});

export interface SplatOptions {
  terrainDir: string;
  executable?: string;
  signal?: AbortSignal;
}

export class SplatEngineError extends Error {}

const samplesPerDegree = 1200;
const maxOutput = 512 * 1024;

function qth(name: string, site: Wgs84Position, height: number) {
  return [name, site.latitude.toFixed(10), (-site.longitude).toFixed(10), `${height} m`, ""].join(
    "\n",
  );
}

// SPLAT! loads the rectangle of whole degrees between the two QTHs, west-positive.
// Its standard grid includes the southern and western edges of each tile.
function tileBounds(tx: Wgs84Position, rx: Wgs84Position) {
  const start = Math.floor(-tx.longitude);
  let end = Math.floor(-rx.longitude);
  if (end - start > 180) end -= 360;
  if (start - end > 180) end += 360;
  const east = Math.min(start, end);
  const west = Math.max(start, end) + 1;
  const south = Math.floor(Math.min(tx.latitude, rx.latitude));
  const north = Math.floor(Math.max(tx.latitude, rx.latitude)) + 1;
  if (west - east > 3 || north - south > 3 || north > 90 || south <= -90)
    throw new Error("SPLAT! requires a path away from the poles spanning at most 3 × 3 SDF tiles");
  if (haversineDistanceMeters(tx, rx) <= 1000)
    throw new Error("The SPLAT! path must be longer than 1 km");
  // Great-circle paths can bow out of the loaded grid or hit a missing edge pixel.
  const intervals = samplesPerDegree * 3;
  for (let i = 0; i <= intervals; i++) {
    const { latitude, longitude } = interpolateWgs84(tx, rx, i / intervals);
    const lon = -longitude + 360 * Math.round((start + longitude) / 360);
    const inset = 0.5 / samplesPerDegree;
    if (latitude >= north - inset || latitude < south || lon <= east + inset || lon > west)
      throw new Error("Path falls outside the grid of available SPLAT! samples");
  }
  return { east, west, south, north };
}

async function boundedFile(path: string, limit: number, error: Error) {
  const stat = await lstat(path).catch(() => undefined);
  if (!stat?.isFile() || stat.size > limit) throw error;
  return readFile(path);
}

async function stageTerrain(directory: string, job: string, bounds: ReturnType<typeof tileBounds>) {
  const tiles = [];
  for (let lat = bounds.south; lat < bounds.north; lat++) {
    for (let lon = bounds.east; lon < bounds.west; lon++) {
      const east = (lon + 360) % 360;
      const west = (east + 1) % 360;
      const name = `${lat}:${lat + 1}:${east}:${west}.sdf`;
      const bytes = await boundedFile(
        join(directory, name),
        12 * 1024 * 1024,
        new Error(`Missing or invalid SPLAT! terrain tile ${name}`),
      );
      const data = bytes.toString("latin1").replaceAll("\r\n", "\n");
      const header = [west, lat, east, lat + 1, ""].join("\n");
      if (!data.startsWith(header)) throw new Error(`Incorrect SDF bounds in ${name}`);
      // A truncated tile otherwise silently repeats its final elevation in SPLAT! 1.4.2.
      const elevation = /(?:-?\d{1,3}|[1-8]\d{3})(?:\n|$)/y;
      elevation.lastIndex = header.length;
      for (let i = 0; i < samplesPerDegree ** 2; i++) {
        if (!elevation.test(data)) throw new Error(`Missing or invalid SDF elevation in ${name}`);
      }
      if (elevation.lastIndex !== data.length)
        throw new Error(`Unexpected SDF sample count in ${name}`);
      await writeFile(join(job, name), bytes);
      tiles.push({ name, sha256: createHash("sha256").update(bytes).digest("hex") });
    }
  }
  return tiles;
}

function parseReport(report: string, model: "itm" | "itwom") {
  const version = /SPLAT! v([\d.]+) Path Analysis/.exec(report)?.[1];
  const loss =
    model === "itm"
      ? /^Longley-Rice path loss: ([\d.]+) dB$/m
      : /^ITWOM Version [\d.]+ path loss: ([\d.]+) dB$/m;
  const status =
    model === "itm" ? /^Longley-Rice model error number: (\d+)/m : /^ITWOM error number: (\d+)/m;
  const pathLossDb = Number(loss.exec(report)?.[1]);
  const modelCode = Number(status.exec(report)?.[1]);
  if (!version || !Number.isFinite(pathLossDb) || !Number.isInteger(modelCode)) {
    throw new SplatEngineError(`Invalid SPLAT! ${model} path report`);
  }
  if (modelCode > 1)
    throw new Error(
      `SPLAT! ${model} model error ${modelCode}. Inputs outside the model range or defaults substituted.`,
    );
  return {
    version,
    pathLossDb,
    warnings:
      modelCode === 1
        ? ["SPLAT! parameters are near the model limits. Interpret results with caution."]
        : [],
  };
}

export async function runSplat(ledger: ProjectLedger, input: unknown, options: SplatOptions) {
  const request = splatInputSchema.parse(input);
  const { state, revision } = currentSnapshot(ledger);
  function site(siteId: string) {
    const matches = state.sites.filter(
      ({ id, scenarioId }) =>
        id === siteId && (request.scenarioId === undefined || request.scenarioId === scenarioId),
    );
    if (matches.length !== 1 || !matches[0])
      throw new Error("SPLAT! requires two unambiguous sites in the selected scenario");
    return matches[0];
  }
  const tx = site(request.fromSiteId);
  const rx = site(request.toSiteId);
  if (tx.scenarioId !== rx.scenarioId)
    throw new Error("Both SPLAT! sites must belong to the same scenario");
  if (!options.terrainDir) throw new Error("SPLAT! requires a local SDF terrain directory");
  const bounds = tileBounds(tx.location, rx.location);
  if (process.platform === "win32")
    throw new SplatEngineError(
      "SPLAT! terrain requires a Unix filesystem with colon-separated file names.",
    );
  const executable = options.executable ? resolve(options.executable) : "splat";
  const job = await mkdtemp(join(tmpdir(), "rf-studio-splat-"));
  try {
    const tiles = await stageTerrain(options.terrainDir, job, bounds);
    const lrp = [15, 0.005, 301, request.frequencyMhz, 5, 1, 0.5, 0.5, 0].join("\n");
    await writeFile(join(job, "tx.qth"), qth("TX", tx.location, request.txHeightM));
    await writeFile(join(job, "rx.qth"), qth("RX", rx.location, request.rxHeightM));
    await writeFile(join(job, "tx.lrp"), `${lrp}\n`);
    const args = ["-t", "tx.qth", "-r", "rx.qth", "-metric", "-d", "."];
    if (request.model === "itm") args.push("-olditm");
    const { stdout, stderr } = await promisify(execFile)(executable, args, {
      cwd: job,
      timeout: 30000,
      killSignal: "SIGKILL",
      maxBuffer: maxOutput,
      env: { PATH: process.env.PATH, HOME: job, LC_ALL: "C" },
      signal: options.signal,
    }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT")
        throw new SplatEngineError(
          "SPLAT! executable not found. Install splat or specify --splat-bin.",
        );
      throw new SplatEngineError(
        "SPLAT! process failed, was cancelled, or exceeded time or output limits.",
      );
    });
    if (
      /assumed as sea-level|\*\*\* ERROR|default parameters/i.test(stdout + stderr) ||
      tiles.some(({ name }) => !stdout.includes(`Loading "${name}" into page`))
    )
      throw new SplatEngineError("SPLAT! could not load all requested terrain or parameters");
    const bytes = await boundedFile(
      join(job, "TX-to-RX.txt"),
      maxOutput,
      new SplatEngineError("Missing or invalid SPLAT! path report"),
    );
    const report = bytes.toString("latin1");
    const { version, pathLossDb, warnings } = parseReport(report, request.model);
    return {
      model: request.model,
      pathLossDb,
      warnings,
      report,
      provenance: {
        engine: "SPLAT!",
        version,
        projectId: state.project.id,
        revision,
        inputs: { ...request, scenarioId: tx.scenarioId, from: tx.location, to: rx.location },
        lrp,
        tiles,
      },
    };
  } finally {
    await rm(job, { recursive: true, force: true });
  }
}
