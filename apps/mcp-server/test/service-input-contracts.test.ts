import { describe, expect, it } from "vitest";
import { z } from "zod/v4";
import {
  MCP_LIST_TRANSACTIONS_INPUT_SHAPE,
  PLANNER_SERVICE_INPUT_SHAPES,
  parsePlannerServiceInput,
  parsePlannerServicePayload,
  parsePlannerServiceWriteIntent,
  plannerServiceInputFields,
  plannerServicePayloadJsonSchema,
} from "../src/service-input-contracts.js";

const writeEnvelope = {
  expected_revision: 0,
  idempotency_key: "service-input-contract-test",
  reason: "Verify the shared runtime input contract",
};

describe("planner service input contracts", () => {
  it("covers every public service method and preserves field order for CLI help", () => {
    expect(Object.keys(PLANNER_SERVICE_INPUT_SHAPES)).toHaveLength(99);
    expect(plannerServiceInputFields("selectRadios")).toEqual([
      "region_code",
      "center_frequency_hz",
      "channel_width_hz",
      "minimum_capacity_mbps",
      "topology",
      "licensing",
    ]);
    expect(plannerServiceInputFields("createEquipmentDraft")).toEqual([
      "expected_revision",
      "idempotency_key",
      "reason",
      "equipment",
    ]);
    expect(plannerServiceInputFields("compareProjectRevisions")).toEqual([
      "left_revision",
      "right_revision",
      "scenario_ref",
      "max_changes",
      "max_paths_per_change",
      "max_serialized_bytes",
    ]);
  });

  it("rejects malformed nested inputs across service feature groups with field paths", () => {
    for (const [method, input, expectedPath] of [
      ["createEquipmentDraft", { ...writeEnvelope, equipment: {} }, "equipment.sources"],
      ["cloneScenario", { ...writeEnvelope, clone: null }, "clone"],
      ["createSite", { ...writeEnvelope, site: null }, "site"],
      ["createRfDesign", { ...writeEnvelope, design: null }, "design"],
      ["previewImport", { format: "csv", source: {}, mapping: null }, "source.encoding"],
      [
        "generateCapacityReport",
        { generated_at: "2026-07-22T12:00:00.000Z", capacity_inputs: {} },
        "capacity_inputs",
      ],
    ] as const) {
      try {
        parsePlannerServiceInput(method, input);
        throw new Error(`Expected ${method} to reject malformed input`);
      } catch (error) {
        expect(error).toBeInstanceOf(z.ZodError);
        expect((error as z.ZodError).issues.map((issue) => issue.path.join("."))).toContain(
          expectedPath,
        );
      }
    }
  });

  it("applies the same nested defaults and trimming used by MCP", () => {
    expect(
      parsePlannerServiceInput("createSite", {
        ...writeEnvelope,
        reason: "  Store reviewed coordinates  ",
        site: {
          id: "  site-a  ",
          name: "  Site A  ",
          location: { latitude: 41.9, longitude: -87.6 },
        },
      }),
    ).toMatchObject({
      reason: "Store reviewed coordinates",
      site: { id: "site-a", name: "Site A", tags: [] },
    });
  });

  it("bounds site elevations and rejects unknown patch keys without merging them", () => {
    for (const field of ["altitudeM", "groundElevationM"] as const) {
      expect(() =>
        parsePlannerServiceInput("createSite", {
          ...writeEnvelope,
          site: {
            id: "site-a",
            name: "Site A",
            location: {
              latitude: 1,
              longitude: 1,
              ...(field === "altitudeM" ? { altitudeM: 100_001 } : {}),
            },
            ...(field === "groundElevationM" ? { groundElevationM: -100_001 } : {}),
          },
        }),
      ).toThrow(z.ZodError);
    }
    expect(() =>
      parsePlannerServiceInput("updateSite", {
        ...writeEnvelope,
        site_id: "site-a",
        patch: JSON.parse('{"name":"Safe","__proto__":{"polluted":true}}'),
      }),
    ).toThrow("__proto__");
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
  });

  it("rejects configuration fields the procurement resolver cannot recognize", () => {
    // Unknown keys must fail at the public contract instead of being silently dropped and
    // producing a plausible but incorrect order.
    expect(() =>
      parsePlannerServiceInput("createEquipmentDraft", {
        ...writeEnvelope,
        equipment: {
          id: "radio",
          manufacturer: "Example Radio",
          model: "Demo 5",
          kind: "radio",
          sources: [{ id: "source", type: "user-provided", title: "Catalog source" }],
          configuration: { productId: "radio", inventedOption: "wrong" },
        },
      }),
    ).toThrow(z.ZodError);
  });

  it("rejects a topology the procurement rules do not define", () => {
    // A typo must not fall through to resolver defaults and order the wrong topology kit.
    expect(() =>
      parsePlannerServiceInput("updateEquipmentDraft", {
        ...writeEnvelope,
        equipment_id: "radio",
        patch: { configuration: { productId: "radio", topology: "3+0" } },
      }),
    ).toThrow(z.ZodError);
  });

  it("validates adapter-authored payloads before a write envelope exists", () => {
    expect(
      parsePlannerServicePayload("createSite", {
        site: {
          id: "  site-a  ",
          name: "  Site A  ",
          location: { latitude: 41.9, longitude: -87.6 },
        },
      }),
    ).toMatchObject({ site: { id: "site-a", name: "Site A", tags: [] } });
    expect(() =>
      parsePlannerServicePayload("createSite", {
        expected_revision: 0,
        site: {
          id: "site-a",
          name: "Site A",
          location: { latitude: 41.9, longitude: -87.6 },
        },
      }),
    ).toThrow(z.ZodError);
  });

  it("derives agent-facing nested JSON Schema from the same payload contract", () => {
    for (const method of Object.keys(PLANNER_SERVICE_INPUT_SHAPES) as Parameters<
      typeof plannerServicePayloadJsonSchema
    >[0][]) {
      expect(() => plannerServicePayloadJsonSchema(method)).not.toThrow();
    }

    const schema = plannerServicePayloadJsonSchema("createEquipmentDraft");
    expect(schema).toMatchObject({
      type: "object",
      required: ["equipment"],
      additionalProperties: false,
      properties: {
        equipment: {
          type: "object",
          required: ["id", "manufacturer", "model", "kind", "sources"],
          additionalProperties: false,
          properties: {
            kind: { enum: ["radio", "antenna", "router", "switch", "power", "other"] },
            sources: {
              type: "array",
              items: {
                required: ["id", "type", "title"],
                additionalProperties: false,
              },
            },
          },
        },
      },
    });
    expect((schema.properties as Record<string, unknown>).expected_revision).toBeUndefined();
    expect((schema.properties as Record<string, unknown>).idempotency_key).toBeUndefined();
    expect((schema.properties as Record<string, unknown>).reason).toBeUndefined();

    const importSchema = plannerServicePayloadJsonSchema("inspectImport");
    const importSourceSchema = (importSchema.properties as Record<string, unknown>).source as {
      oneOf: Array<{ properties: { content: Record<string, unknown> } }>;
    };
    expect(importSourceSchema.oneOf).toHaveLength(2);
    for (const encodingSchema of importSourceSchema.oneOf) {
      expect(encodingSchema.properties.content).toMatchObject({
        maxLength: 14 * 1024 * 1024,
        description: expect.stringContaining("10 MiB (10485760 bytes)"),
      });
    }
  });

  it("retains every supported project export response mode in the shared contract", () => {
    expect(plannerServiceInputFields("exportProjectPackage")).toEqual([
      "scenario_ref",
      "response_mode",
      "format",
    ]);
    for (const response_mode of ["inline", "validated-manifest"] as const) {
      expect(parsePlannerServiceInput("exportProjectPackage", { response_mode })).toEqual({
        response_mode,
      });
    }
    expect(() =>
      parsePlannerServiceInput("exportProjectPackage", { response_mode: "metadata-only" }),
    ).toThrow(z.ZodError);
    expect(plannerServicePayloadJsonSchema("exportProjectPackage")).toMatchObject({
      properties: {
        response_mode: { enum: ["inline", "validated-manifest"] },
        format: { enum: ["package", "lpp", "geojson", "kml"] },
      },
    });
    expect(() => parsePlannerServiceInput("exportProjectPackage", { format: "shapefile" })).toThrow(
      z.ZodError,
    );
  });

  it("validates and normalizes caller-authored write intent before project I/O", () => {
    expect(
      parsePlannerServiceWriteIntent({
        expected_revision: 4,
        idempotency_key: "  stable-retry-v1  ",
        reason: "  Apply reviewed input  ",
      }),
    ).toEqual({
      expected_revision: 4,
      idempotency_key: "stable-retry-v1",
      reason: "Apply reviewed input",
    });
    expect(() => parsePlannerServiceWriteIntent({ reason: "x".repeat(2_001) })).toThrow(z.ZodError);
  });

  it("keeps the application history page limit while retaining MCP's narrower transport bound", () => {
    expect(parsePlannerServiceInput("listTransactions", { limit: 1_000 })).toEqual({
      limit: 1_000,
    });
    expect(z.object(MCP_LIST_TRANSACTIONS_INPUT_SHAPE).safeParse({ limit: 501 }).success).toBe(
      false,
    );
    expect(() => parsePlannerServiceInput("listTransactions", { limit: 1_001 })).toThrow(
      z.ZodError,
    );
  });

  it("rejects unknown top-level service fields", () => {
    expect(() =>
      parsePlannerServiceInput("getEquipment", {
        equipment_id: "radio-a",
        unexpected: true,
      }),
    ).toThrow(z.ZodError);
  });
});
