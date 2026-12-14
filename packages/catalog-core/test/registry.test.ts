import { describe, expect, it } from "vitest";
import {
  CATALOG_SCHEMA_VERSION,
  type ProductRecord,
  pinCatalogRecord,
  resolveCatalogPin,
} from "../src/index.js";

const product: ProductRecord = {
  schemaVersion: CATALOG_SCHEMA_VERSION,
  recordType: "product",
  id: "product:radio",
  lifecycle: "draft",
  revision: 3,
  manufacturerId: "manufacturer:user",
  model: "User supplied model",
  productType: "radio",
  provenance: [{ id: "source:user", type: "user-provided", title: "User upload" }],
};

describe("catalog revision pins", () => {
  it("resolves only the exact record revision", () => {
    const pin = pinCatalogRecord(product);
    expect(resolveCatalogPin([product], pin)).toEqual({ status: "resolved", record: product });
    expect(resolveCatalogPin([{ ...product, revision: 4 }], pin)).toEqual({
      status: "revision-mismatch",
      pin,
      availableRevisions: [4],
    });
  });

  it("reports missing records without silently substituting another identity", () => {
    const pin = pinCatalogRecord(product);
    expect(resolveCatalogPin([], pin)).toEqual({ status: "missing", pin });
  });

  it("refuses to choose between duplicate exact revisions", () => {
    const pin = pinCatalogRecord(product);
    expect(resolveCatalogPin([product, { ...product }], pin)).toEqual({
      status: "ambiguous",
      pin,
      matches: 2,
    });
  });
});
