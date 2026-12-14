/**
 * A presentation-only site code is an uppercase 2–8 character prefix followed
 * by a 1–6 digit suffix (for example, DEN-001 or LOCAL-42).
 */
const SITE_CODE_TAG = /^[A-Z][A-Z0-9]{1,7}-\d{1,6}$/u;

export function siteCodeFromTags(tags: readonly string[]): string | undefined {
  return tags.find((tag) => SITE_CODE_TAG.test(tag));
}
