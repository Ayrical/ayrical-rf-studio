import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ItmPointToPointInput } from "@ayrical-rf/rf-core";
import type { ItmReply } from "../src/protocol";

function at<T>(values: readonly T[], index: number): T {
  const value = values[index];
  if (value === undefined) throw new Error(`Missing fixture value at ${index}`);
  return value;
}

const native = new URL("../../itm-native/", import.meta.url);
const metadata = spawnSync(
  "cargo",
  [
    "+1.97.0",
    "metadata",
    "--locked",
    "--no-deps",
    "--format-version",
    "1",
    "--manifest-path",
    fileURLToPath(new URL("Cargo.toml", native)),
  ],
  { encoding: "utf8" },
);
if (metadata.status !== 0) throw metadata.error ?? new Error(metadata.stderr);
const targetDirectory: string = JSON.parse(metadata.stdout).target_directory;
const climates = [
  "equatorial",
  "continentalSubtropical",
  "maritimeSubtropical",
  "desert",
  "continentalTemperate",
  "maritimeTemperateOverLand",
  "maritimeTemperateOverSea",
] as const;
const modes = ["singleMessage", "accidental", "mobile", "broadcast"] as const;
const csv = (name: string) =>
  readFileSync(new URL(`third_party/ntia-itm/fixtures/${name}.csv`, native), "utf8")
    .trim()
    .split(/\r?\n/)
    .map((line) => line.split(",").map(Number));
const profiles = csv("pfls");
export const references = csv("p2p")
  .slice(1)
  .map((row, index) => {
    const p = at(profiles, index);
    const mdvar = at(row, 11);
    const input: ItmPointToPointInput = {
      txHeightMeters: at(row, 0),
      rxHeightMeters: at(row, 1),
      relativePermittivity: at(row, 2),
      conductivitySPerMeter: at(row, 3),
      refractivityNUnits: at(row, 4),
      frequencyMhz: at(row, 5),
      polarization: row[6] === 0 ? "horizontal" : "vertical",
      radioClimate: at(climates, at(row, 7) - 1),
      terrainProfile: { spacingMeters: at(p, 1), elevationsMeters: p.slice(2) },
      variability: {
        mode: at(modes, mdvar % 10),
        excludeLocationVariability: mdvar % 20 >= 10,
        excludeSituationVariability: mdvar >= 20,
        timePercent: at(row, 8),
        locationPercent: at(row, 9),
        situationPercent: at(row, 10),
      },
    };
    return { input, referenceLoss: at(row, 12) };
  });

export function corpus(count = 256): ItmPointToPointInput[] {
  let seed = 479;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  return Array.from({ length: count }, (_, index) => {
    const n = 3 + Math.floor(random() * 1000);
    const distance = 1001 + random() * 1_998_999;
    const base = random() * 2200;
    const ruggedness = random() * 500;
    return {
      txHeightMeters: 0.5 + random() * 2999.5,
      rxHeightMeters: 0.5 + random() * 2999.5,
      terrainProfile: {
        spacingMeters: distance / (n - 1),
        elevationsMeters: Array.from(
          { length: n },
          (_, sample) => base + ruggedness * Math.sin(sample / 10) + random() * ruggedness,
        ),
      },
      radioClimate: at(climates, index % climates.length),
      refractivityNUnits: 250 + random() * 150,
      frequencyMhz: 20 + random() * 19980,
      polarization: index % 2 === 0 ? "horizontal" : "vertical",
      relativePermittivity: 1.01 + random() * 79,
      conductivitySPerMeter: 0.00001 + random() * 5,
      variability: {
        mode: at(modes, index % 4),
        excludeLocationVariability: index % 2 === 0,
        excludeSituationVariability: index % 3 === 0,
        timePercent: 0.01 + random() * 99.98,
        locationPercent: 0.01 + random() * 99.98,
        situationPercent: 0.01 + random() * 99.98,
      },
    };
  });
}

export const nativeCalculate = (input: unknown): ItmReply => {
  const result = spawnSync(
    join(
      targetDirectory,
      "release",
      process.platform === "win32" ? "rfstudio-itm-helper.exe" : "rfstudio-itm-helper",
    ),
    [],
    { input: JSON.stringify(input), encoding: "utf8", maxBuffer: 1024 * 1024 },
  );
  if (result.error || ![0, 3].includes(result.status ?? -1))
    throw result.error ?? new Error(result.stderr);
  return JSON.parse(result.stdout);
};

export const example = at(references, 0).input;
