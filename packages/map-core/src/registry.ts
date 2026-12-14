import type { DatasetMetadata, ProviderMetadata } from "./types.js";

const FEDERAL_PUBLIC_DATA_LICENSE = {
  name: "U.S. federal public data",
  url: "https://www.usa.gov/government-copyright",
  requiresAttribution: false,
  allowsRedistribution: true,
  notes:
    "Federal source data is generally not copyrightable in the United States. Verify every resolved item for third-party material, privacy, security, trademark, and use disclaimers.",
} as const;

const USGS_ATTRIBUTION = {
  text: "U.S. Geological Survey",
  url: "https://www.usgs.gov/information-policies-and-instructions/acknowledging-or-crediting-usgs",
} as const;

const USGS_3DEP: DatasetMetadata = {
  id: "usgs-3dep-elevation",
  providerId: "usgs",
  name: "3D Elevation Program (3DEP)",
  layerType: "elevation",
  description: "U.S. elevation products, including DEM resolutions resolved by The National Map.",
  geography: "United States",
  attribution: USGS_ATTRIBUTION,
  license: FEDERAL_PUBLIC_DATA_LICENSE,
  provenance: {
    publisher: "U.S. Geological Survey",
    landingPage: "https://www.usgs.gov/3d-elevation-program",
    metadataEndpoint: "https://tnmaccess.nationalmap.gov/api/v1/products",
    downloadEndpoint: "https://epqs.nationalmap.gov/v1/json",
    notes:
      "Bulk packages resolve product ID, publication date, resolution, source URL, and upstream metadata. Selected-link point profiles may use the fixed EPQS v1 endpoint while retaining each raster ID, acquisition date, resolution, retrieval time, and response checksum.",
  },
  access: [
    {
      kind: "metadata-api",
      uri: "https://tnmaccess.nationalmap.gov/api/v1/products",
      purpose: "metadata",
    },
    {
      kind: "metadata-api",
      uri: "https://epqs.nationalmap.gov/v1/json",
      purpose: "download",
    },
  ],
  versionResolution: "adapter-must-resolve-exact-version",
  nominalResolutionMeters: 10,
  warnings: [
    "3DEP resolution and acquisition dates vary by location.",
    "The nominal resolution is not a promise of local availability or vertical accuracy.",
  ],
};

const USGS_NLCD: DatasetMetadata = {
  id: "usgs-nlcd-land-cover",
  providerId: "usgs",
  name: "National Land Cover Database (NLCD)",
  layerType: "land-cover-clutter",
  description:
    "Land-cover classifications suitable for RF clutter modeling after model calibration.",
  geography: "CONUS",
  attribution: USGS_ATTRIBUTION,
  license: FEDERAL_PUBLIC_DATA_LICENSE,
  provenance: {
    publisher: "U.S. Geological Survey, MRLC consortium",
    landingPage: "https://www.mrlc.gov/data",
    metadataEndpoint: "https://www.mrlc.gov/data-services-page",
    downloadEndpoint: "https://www.mrlc.gov/data",
    notes:
      "The adapter must select a named NLCD release/product and preserve its class legend. Land-cover class is not itself an RF attenuation value.",
  },
  access: [
    {
      kind: "bulk-files",
      uri: "https://www.mrlc.gov/data",
      purpose: "download",
    },
  ],
  versionResolution: "adapter-must-resolve-exact-version",
  nominalResolutionMeters: 30,
  warnings: [
    "Translate land-cover classes to RF clutter only through an explicit, versioned propagation model.",
    "Coverage and release years vary outside CONUS.",
  ],
};

const USDA_NAIP: DatasetMetadata = {
  id: "usda-naip-aerial",
  providerId: "usda-apfo",
  name: "National Agriculture Imagery Program (NAIP)",
  layerType: "aerial-imagery",
  description: "Leaf-on aerial imagery acquired on state-specific cycles.",
  geography: "United States",
  attribution: {
    text: "USDA Farm Production and Conservation, Aerial Photography Field Office",
    url: "https://www.fpacbc.usda.gov/about/naip",
  },
  license: FEDERAL_PUBLIC_DATA_LICENSE,
  provenance: {
    publisher: "USDA Aerial Photography Field Office",
    landingPage: "https://www.fpacbc.usda.gov/about/naip",
    metadataEndpoint:
      "https://gis.apfo.usda.gov/arcgis/rest/services/NAIP/USDA_CONUS_PRIME/ImageServer",
    downloadEndpoint:
      "https://gis.apfo.usda.gov/arcgis/rest/services/NAIP/USDA_CONUS_PRIME/ImageServer",
    notes:
      "Resolve imagery acquisition year, source mosaic/item IDs, pixel size, bands, and service metadata for the requested area.",
  },
  access: [
    {
      kind: "arcgis-image-service",
      uri: "https://gis.apfo.usda.gov/arcgis/rest/services/NAIP/USDA_CONUS_PRIME/ImageServer",
      purpose: "metadata",
    },
  ],
  versionResolution: "adapter-must-resolve-exact-version",
  nominalResolutionMeters: 0.6,
  warnings: [
    "Acquisition year and ground sample distance vary by state and source item.",
    "Service availability is not an offline redistribution guarantee; resolve and record item terms.",
  ],
};

const OVERTURE_LICENSE = {
  name: "Mixed Overture release and upstream licenses",
  url: "https://docs.overturemaps.org/attribution/",
  requiresAttribution: true,
  allowsRedistribution: false,
  notes:
    "Do not infer one license for every theme. The adapter must resolve the exact Overture release manifest and preserve theme/source attribution and license obligations, including OSM-derived data where applicable.",
} as const;

const OVERTURE_ATTRIBUTION = {
  text: "Overture Maps Foundation and contributing sources",
  url: "https://docs.overturemaps.org/attribution/",
} as const;

const OVERTURE_BASEMAP: DatasetMetadata = {
  id: "overture-vector-basemap",
  providerId: "overture",
  name: "Overture vector basemap source themes",
  layerType: "vector-basemap",
  description:
    "Global vector source data used by an adapter to build a styled local basemap; not a hosted tile service.",
  geography: "global",
  attribution: OVERTURE_ATTRIBUTION,
  license: OVERTURE_LICENSE,
  provenance: {
    publisher: "Overture Maps Foundation",
    landingPage: "https://docs.overturemaps.org/getting-data/",
    metadataEndpoint: "https://docs.overturemaps.org/release/",
    downloadEndpoint: "s3://overturemaps-us-west-2/release/",
    notes:
      "Select exact release and theme partitions. A separate transformation adapter creates locally stored vector tiles and a style.",
  },
  access: [
    {
      kind: "cloud-object-store",
      uri: "s3://overturemaps-us-west-2/release/",
      purpose: "download",
    },
  ],
  versionResolution: "adapter-must-resolve-exact-version",
  warnings: [
    "This is source data, not permission to bulk-download from public openstreetmap.org tile servers.",
    "Attribution and license obligations must be derived from the selected release and source records.",
  ],
};

const OVERTURE_BUILDINGS: DatasetMetadata = {
  ...OVERTURE_BASEMAP,
  id: "overture-buildings",
  name: "Overture buildings theme",
  layerType: "buildings",
  description:
    "Global building footprints and attributes used for visualization and model inputs after quality checks.",
  warnings: [
    "Building coverage, height attributes, source accuracy, and licensing vary geographically.",
    "Absence of a building feature must not be interpreted as open line of sight.",
  ],
};

const NOAA_NORMALS: DatasetMetadata = {
  id: "noaa-us-climate-normals-1991-2020",
  providerId: "noaa-ncei",
  name: "U.S. Climate Normals 1991-2020",
  layerType: "weather-climate",
  description:
    "Station and gridded climate normals for contextual planning; not live weather or a propagation reliability model by itself.",
  geography: "United States",
  attribution: {
    text: "NOAA National Centers for Environmental Information",
    url: "https://www.ncei.noaa.gov/products/land-based-station/us-climate-normals",
  },
  license: FEDERAL_PUBLIC_DATA_LICENSE,
  provenance: {
    publisher: "NOAA National Centers for Environmental Information",
    landingPage: "https://www.ncei.noaa.gov/products/land-based-station/us-climate-normals",
    metadataEndpoint: "https://www.ncei.noaa.gov/access/search/datasets/normals-monthly-1991-2020/",
    downloadEndpoint: "https://www.ncei.noaa.gov/access/services/data/v1",
    notes:
      "Resolve the dataset release, station or gridded product, variables, units, quality flags, and query parameters. The 1991-2020 station normals include a documented v1.0.1 correction for some sites.",
  },
  access: [
    {
      kind: "metadata-api",
      uri: "https://www.ncei.noaa.gov/access/services/data/v1",
      purpose: "download",
    },
  ],
  versionResolution: "adapter-must-resolve-exact-version",
  warnings: [
    "Climate normals describe historical averages and are not forecasts.",
    "Station and gridded products have different coverage, resolution, variables, and release identifiers.",
  ],
};

export const MAP_DATA_PROVIDERS: readonly ProviderMetadata[] = [
  {
    id: "usgs",
    name: "U.S. Geological Survey",
    website: "https://www.usgs.gov/",
    termsUrl: "https://www.usgs.gov/information-policies-and-instructions/copyrights-and-credits",
    datasets: [USGS_3DEP, USGS_NLCD],
  },
  {
    id: "usda-apfo",
    name: "USDA Aerial Photography Field Office",
    website: "https://www.fpacbc.usda.gov/about/naip",
    termsUrl: "https://www.usda.gov/policies-and-links",
    datasets: [USDA_NAIP],
  },
  {
    id: "overture",
    name: "Overture Maps Foundation",
    website: "https://overturemaps.org/",
    termsUrl: "https://docs.overturemaps.org/attribution/",
    datasets: [OVERTURE_BASEMAP, OVERTURE_BUILDINGS],
  },
  {
    id: "noaa-ncei",
    name: "NOAA National Centers for Environmental Information",
    website: "https://www.ncei.noaa.gov/",
    termsUrl: "https://www.noaa.gov/disclaimer",
    datasets: [NOAA_NORMALS],
  },
] as const;

export const MAP_DATASETS: readonly DatasetMetadata[] = MAP_DATA_PROVIDERS.flatMap(
  ({ datasets }) => datasets,
);

export function datasetMetadata(datasetId: string): DatasetMetadata | undefined {
  return MAP_DATASETS.find(({ id }) => id === datasetId);
}

export function providerMetadata(providerId: string): ProviderMetadata | undefined {
  return MAP_DATA_PROVIDERS.find(({ id }) => id === providerId);
}
