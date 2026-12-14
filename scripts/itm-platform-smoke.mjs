import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export function smokeNativeItm(cli) {
  const directory = mkdtempSync(join(tmpdir(), "rfstudio-itm-smoke-"));
  const project = join(directory, "reference.rfstudio");
  const json = (args, input) => {
    const result = spawnSync(
      process.execPath,
      [cli, ...args, "--json", ...(input === undefined ? [] : ["--input", "-"])],
      {
        encoding: "utf8",
        input: input === undefined ? undefined : JSON.stringify(input),
        timeout: 60_000,
        maxBuffer: 8 * 1024 * 1024,
      },
    );
    assert.equal(result.status, 0, `${args.join(" ")}: ${result.stdout}\n${result.stderr}`);
    return JSON.parse(result.stdout).data;
  };
  let revision = 0;
  const write = (args, input) =>
    json(
      [
        ...args,
        "--project",
        project,
        "--actor-id",
        "agent:itm-smoke",
        "--actor-type",
        "agent",
        "--reason",
        "Verify official NTIA fixture through the packaged CLI",
        "--idempotency-key",
        `smoke-${revision++}`,
        "--yes",
      ],
      input,
    );
  try {
    json([
      "project",
      "create",
      project,
      "--id",
      "itm-smoke",
      "--name",
      "NTIA integration fixture",
      "--actor-id",
      "agent:itm-smoke",
    ]);
    assert.equal(json(["rf", "itm", "capability", "--project", project]).available, true);
    const root = resolve(import.meta.dirname, "..");
    const fixtures = join(root, "packages", "itm-native", "third_party", "ntia-itm", "fixtures");
    // The second official fixture is small enough to exercise packaged transports cheaply.
    const row = readFileSync(join(fixtures, "p2p.csv"), "utf8")
      .trim()
      .split(/\r?\n/)[2]
      .split(",")
      .map(Number);
    const pfl = readFileSync(join(fixtures, "pfls.csv"), "utf8")
      .trim()
      .split(/\r?\n/)[1]
      .split(",")
      .map(Number);
    const distance = pfl[0] * pfl[1];
    const start = { latitude: 0, longitude: 0 };
    const end = { latitude: 0, longitude: ((distance / 6371008.8) * 180) / Math.PI };
    for (const [id, location] of [
      ["a", start],
      ["b", end],
    ])
      write(["site", "create"], {
        site: { id, scenarioId: "baseline", name: id, location, structureType: "tower", tags: [] },
      });
    write(["link", "create"], {
      rf_link: {
        id: "ab",
        scenarioId: "baseline",
        name: "Reference path",
        kind: "ptp",
        endpointA: { siteId: "a", antennaHeightM: row[0] },
        endpointB: { siteId: "b", antennaHeightM: row[1] },
        frequencyMHz: row[5],
        channelWidthMHz: 1,
        state: "proposed",
      },
    });
    write(["rf", "design", "create"], {
      design: {
        id: "design",
        scenarioId: "baseline",
        rfLinkId: "ab",
        name: "Reference",
        status: "ready",
        endpointA: { radio: {}, antenna: {} },
        endpointB: { radio: {}, antenna: {} },
        path: { frequencyMHz: row[5], distanceKm: distance / 1000 },
        requestedModels: ["ntia-itm-point-to-point"],
        missingInputs: [],
        references: [],
      },
    });
    const now = "2026-09-04T00:00:00.000Z";
    const source = {
      providerId: "ntia-fixture",
      datasetName: "Official NTIA integration fixture; synthetic geographic placement",
      serviceVersion: "183ad95bd813a8be11009df396e1c631356864b2",
      endpoint: "https://github.com/NTIA/itm",
      retrievedAt: now,
      rasterId: null,
      acquisitionDate: null,
      resolutionMeters: null,
      responseSha256: createHash("sha256")
        .update(readFileSync(join(fixtures, "pfls.csv")))
        .digest("hex"),
    };
    const payload = {
      format: "rfstudio.terrain-profile",
      formatVersion: "1.0.0",
      profile: {
        id: "official-fixture-2",
        linkId: "ab",
        generatedAt: now,
        providerId: source.providerId,
        start,
        end,
        pathDistanceMeters: distance,
        spacingMeters: pfl[1],
        samples: pfl.slice(2).map((elevationMeters, index) => ({
          index,
          distanceMeters: index * pfl[1],
          position: { latitude: 0, longitude: (end.longitude * index) / pfl[0] },
          elevationMeters,
          source,
        })),
        diagnostics: {
          complete: true,
          missingSampleCount: 0,
          coverageGaps: [],
          warnings: [
            "Official numerical integration fixture; geographic placement is synthetic, not an engineering design.",
          ],
        },
      },
    };
    const canonical = (value) =>
      Array.isArray(value)
        ? value.map(canonical)
        : value !== null && typeof value === "object"
          ? Object.fromEntries(
              Object.keys(value)
                .sort()
                .map((key) => [key, canonical(value[key])]),
            )
          : value;
    const terrain = {
      ...payload,
      integrity: {
        algorithm: "sha256",
        payloadSha256: createHash("sha256")
          .update(JSON.stringify(canonical(payload)))
          .digest("hex"),
      },
    };
    const modes = ["singleMessage", "accidental", "mobile", "broadcast"];
    const climates = [
      "equatorial",
      "continentalSubtropical",
      "maritimeSubtropical",
      "desert",
      "continentalTemperate",
      "maritimeTemperateOverLand",
      "maritimeTemperateOverSea",
    ];
    const modifiers = row[11] - (row[11] % 10);
    const parameters = {
      txHeightMeters: row[0],
      rxHeightMeters: row[1],
      relativePermittivity: row[2],
      conductivitySPerMeter: row[3],
      refractivityNUnits: row[4],
      frequencyMhz: row[5],
      polarization: row[6] === 0 ? "horizontal" : "vertical",
      radioClimate: climates[row[7] - 1],
      variability: {
        timePercent: row[8],
        locationPercent: row[9],
        situationPercent: row[10],
        mode: modes[row[11] % 10],
        excludeLocationVariability: modifiers === 10 || modifiers === 30,
        excludeSituationVariability: modifiers >= 20,
      },
    };
    const result = write(["rf", "calculate", "itm"], {
      design_id: "design",
      calculation_id: "reference-result",
      content: JSON.stringify(terrain),
      parameters,
    }).calculation;
    assert.equal(result.status, "complete", JSON.stringify(result));
    const loss = result.outputs.basicTransmissionLossDb;
    assert(Math.abs(loss - row[12]) <= 0.011, `Expected ${row[12]} dB, got ${loss}`);
    assert.equal(result.model.version, source.serviceVersion);
    const reopened = json([
      "rf",
      "calculation",
      "get",
      "reference-result",
      "--project",
      project,
    ]).calculation;
    assert.deepEqual(reopened, result);
    const evidence = {
      ok: true,
      model: result.model,
      expected_loss_db: row[12],
      actual_loss_db: loss,
      terrain_sha256: terrain.integrity.payloadSha256,
      reopened: true,
    };
    process.stdout.write(`${JSON.stringify(evidence)}\n`);
    return evidence;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  smokeNativeItm(resolve(process.argv[2] ?? "apps/cli/dist/cli.js"));
}
