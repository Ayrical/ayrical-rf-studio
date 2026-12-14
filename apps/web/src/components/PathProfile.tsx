/**
 * The landing page's only illustration: a terrain profile with the line of sight
 * and the first Fresnel zone drawn over it, the ridge grazing the ellipse.
 *
 * It is inline SVG rather than an asset so it inherits the theme tokens, costs no
 * request, and stays legible at any width. The geometry is illustrative — a
 * drawing of the problem the tool solves, not the output of a calculation, which
 * is why nothing in it is labelled with a number.
 */

const TERRAIN =
  "0,212 60,204 120,208 180,198 240,184 300,172 360,160 420,150 470,146 520,154 580,170 640,164 700,178 760,190 820,200 880,196 960,204";

export function PathProfile() {
  return (
    <figure className="profile">
      <svg viewBox="0 0 960 260" role="img" aria-labelledby="path-profile-title">
        <title id="path-profile-title">
          A terrain cross-section between two masts, with the line of sight between their antennas
          and the first Fresnel zone around it grazing the ridge in between.
        </title>
        {/* `color-mix` against --ink keeps the ground readable in both themes
            without a second set of illustration tokens. */}
        <polygon
          points={`${TERRAIN} 960,260 0,260`}
          fill="color-mix(in srgb, var(--ink) 7%, transparent)"
        />
        <polyline
          points={TERRAIN}
          fill="none"
          stroke="color-mix(in srgb, var(--ink) 34%, transparent)"
          strokeWidth="1.5"
        />
        <ellipse
          cx="470"
          cy="110"
          rx="350"
          ry="36"
          transform="rotate(-1.64 470 110)"
          fill="none"
          stroke="var(--accent)"
          strokeOpacity="0.5"
          strokeDasharray="4 5"
        />
        <line
          x1="120"
          y1="208"
          x2="120"
          y2="120"
          stroke="color-mix(in srgb, var(--ink) 45%, transparent)"
          strokeWidth="1.5"
        />
        <line
          x1="820"
          y1="200"
          x2="820"
          y2="100"
          stroke="color-mix(in srgb, var(--ink) 45%, transparent)"
          strokeWidth="1.5"
        />
        <line x1="120" y1="120" x2="820" y2="100" stroke="var(--accent)" strokeWidth="1.5" />
        <circle cx="120" cy="120" r="4.5" fill="var(--good)" />
        <circle cx="820" cy="100" r="4.5" fill="var(--good)" />
      </svg>
      {/* A key, not a caption: each entry carries the mark it names. */}
      <figcaption>
        <span className="key key--terrain">Terrain profile</span>
        <span className="key key--sight">Line of sight</span>
        <span className="key key--fresnel">First Fresnel zone</span>
      </figcaption>
    </figure>
  );
}
