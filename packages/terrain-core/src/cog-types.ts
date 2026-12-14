export const COPERNICUS_HANDBOOK =
  "https://dataspace.copernicus.eu/sites/default/files/media/files/2024-06/geo1988-copernicusdem-spe-002_producthandbook_i5.0.pdf";
export interface ProjectCogSource {
  readonly kind: "project-cog-v1";
  readonly projectId: string;
  readonly sha256: string;
  readonly byteSize: number;
  readonly name: string;
  readonly surface: "terrain" | "surface" | "unknown";
  readonly retrievedAt: string;
  readonly vertical: {
    readonly crs: 5703 | 5773 | 3855;
    readonly units: "metre";
    readonly basis: "tiff" | "user-declared" | "copernicus-handbook";
    readonly sourceUri?: string;
    readonly declaredBy?: string;
  };
  readonly release?: string;
}
export interface CogProfileEvidence {
  readonly kind: "cog-range-v1";
  readonly sha256: string;
  readonly byteSize: number;
  readonly projectId: string;
  readonly sources: readonly ProjectCogSource[];
}
export function assertCogSource(value: unknown): asserts value is ProjectCogSource {
  if (!value || typeof value !== "object") throw new TypeError("Invalid COG source");
  const s = value as ProjectCogSource;
  if (
    s.kind !== "project-cog-v1" ||
    !/^[a-f0-9]{64}$/.test(s.sha256) ||
    !Number.isSafeInteger(s.byteSize) ||
    s.byteSize < 8 ||
    s.byteSize > 100 * 1024 * 1024 ||
    typeof s.projectId !== "string" ||
    !s.projectId ||
    s.projectId.length > 256 ||
    typeof s.name !== "string" ||
    !s.name ||
    s.name.length > 256 ||
    !["terrain", "surface", "unknown"].includes(s.surface) ||
    typeof s.retrievedAt !== "string" ||
    new Date(s.retrievedAt).toISOString() !== s.retrievedAt
  )
    throw new TypeError("Invalid COG identity");
  const v = s.vertical;
  if (
    !v ||
    ![5703, 5773, 3855].includes(v.crs) ||
    v.units !== "metre" ||
    !["tiff", "user-declared", "copernicus-handbook"].includes(v.basis)
  )
    throw new TypeError("Unsupported COG vertical datum");
  if (
    v.basis === "user-declared" &&
    (typeof v.declaredBy !== "string" || !v.declaredBy || v.declaredBy.length > 256)
  )
    throw new TypeError("COG datum declaration requires its actor");
  if (
    v.basis === "copernicus-handbook" &&
    (v.crs !== 3855 || v.sourceUri !== COPERNICUS_HANDBOOK || s.surface !== "surface" || !s.release)
  )
    throw new TypeError("Copernicus descriptor must preserve DSM and EGM2008 provenance");
  if (
    s.release !== undefined &&
    (typeof s.release !== "string" || !s.release || s.release.length > 256)
  )
    throw new TypeError("Invalid COG release");
}
export function assertCogEvidence(value: unknown): asserts value is CogProfileEvidence {
  if (!value || typeof value !== "object") throw new TypeError("Invalid COG evidence");
  const e = value as CogProfileEvidence;
  if (
    e.kind !== "cog-range-v1" ||
    !/^[a-f0-9]{64}$/.test(e.sha256) ||
    !Number.isSafeInteger(e.byteSize) ||
    e.byteSize < 1 ||
    e.byteSize > 64 * 1024 * 1024 ||
    typeof e.projectId !== "string" ||
    !e.projectId ||
    !Array.isArray(e.sources) ||
    e.sources.length < 1 ||
    e.sources.length > 8
  )
    throw new TypeError("Invalid COG evidence identity");
  for (const source of e.sources) {
    assertCogSource(source);
    if (source.projectId !== e.projectId)
      throw new TypeError("COG sources must belong to the evidence project");
  }
  if (new Set(e.sources.map((s) => s.sha256)).size !== e.sources.length)
    throw new TypeError("Duplicate COG source");
}
