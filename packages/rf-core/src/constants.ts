/** Exact speed of light in vacuum, in metres per second. */
export const SPEED_OF_LIGHT_METERS_PER_SECOND = 299_792_458;

/** IUGG mean Earth radius, in metres. */
export const MEAN_EARTH_RADIUS_METERS = 6_371_008.8;

/** The conventional terrestrial-radio effective-Earth-radius multiplier. */
export const STANDARD_EFFECTIVE_EARTH_RADIUS_FACTOR = 4 / 3;

/** Maximum supported planning-policy multiplier for required Fresnel-zone clearance. */
export const MAXIMUM_REQUIRED_FRESNEL_CLEARANCE_RATIO = 3;

/** Documented accuracy bound for default-radius spherical geodesy versus WGS 84. */
export const SPHERICAL_GEODESY_WGS84_ERROR_ASSUMPTION =
  "With the default IUGG mean Earth radius, spherical geodesic distance can differ from a WGS 84 ellipsoidal geodesic by up to approximately 0.56% (approximately 0.3% typical)";
