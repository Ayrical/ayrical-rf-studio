import { type CoordinateInterpretation, interpretCoordinates } from "@ayrical-rf/import-core";
import type { Site } from "@ayrical-rf/project-core";
import { createUsgsEpqsProvider } from "@ayrical-rf/terrain-core";
import { Info } from "lucide-react";
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  type CoordinatePlausibility,
  evaluateCoordinatePlausibility,
  type PlausibilitySite,
} from "../../domain/coordinatePlausibility";
import { useCoordinateRegion } from "../../domain/regionPreference";
import { siteCodeFromTags } from "../../domain/siteCode";
import { manualProvenance } from "../../domain/topologyEditor";
import { useUnitSystem } from "../../domain/unitPreference";
import { lengthEntryValue } from "../../domain/units";
import {
  AdvancedSection,
  describedBy,
  EntityFormActions,
  Field,
  type FieldErrors,
  lengthField,
  optionalText,
  requiredText,
  UnitLengthField,
  useSubmitErrorFocus,
  ValidationSummary,
} from "./FormControls";

interface SiteFormProps {
  entityId: string;
  existing?: Site | undefined;
  scenarioId: string;
  otherSites?: readonly Site[] | undefined;
  initialCoordinates?: { latitude: number; longitude: number } | undefined;
  onRequestDelete?: (() => void) | undefined;
  /** Rendered in the actions row when there is nothing to delete (the New site sheet). */
  secondaryAction?: ReactNode;
  onSubmit: (entity: Site) => void;
}

function siteDisplayCode(site: Site): string | undefined {
  return siteCodeFromTags(site.tags);
}

/**
 * Six decimal places is ~0.11 m at the equator — finer than any structure this
 * app plans. The old eight (~1 mm) implied a survey precision a map click cannot
 * have. This affects DISPLAY only: an untouched field submits the stored location
 * unchanged (see `submittedLocation`), so full precision survives a round trip.
 */
const COORDINATE_DECIMALS = 6;

function formatCoordinate(value: number): string {
  return value.toFixed(COORDINATE_DECIMALS).replace(/0+$/u, "").replace(/\.$/u, "");
}

function explicitCoordinatePair(interpretation: {
  readonly latitude: number;
  readonly longitude: number;
}): string {
  const latitudeHemisphere = interpretation.latitude < 0 ? "S" : "N";
  const longitudeHemisphere = interpretation.longitude < 0 ? "W" : "E";
  return `${formatCoordinate(Math.abs(interpretation.latitude))}°${latitudeHemisphere}, ${formatCoordinate(Math.abs(interpretation.longitude))}°${longitudeHemisphere}`;
}

export function SiteForm({
  entityId,
  existing,
  scenarioId,
  otherSites,
  initialCoordinates,
  onRequestDelete,
  secondaryAction,
  onSubmit,
}: SiteFormProps) {
  const prefix = useId();
  const unitSystem = useUnitSystem();
  const coordinateRegion = useCoordinateRegion();
  const [name, setName] = useState(existing?.name ?? "");
  // Seed with explicit hemispheres so re-parsing a stored location is an
  // identity: a bare "8, 45" seed could be reinterpreted (order or sign) by the
  // region inference and silently move an existing site on save.
  const [coordinates, setCoordinates] = useState(() => {
    const location = existing?.location ?? initialCoordinates;
    return location ? explicitCoordinatePair(location) : "";
  });
  const [structureType, setStructureType] = useState<NonNullable<Site["structureType"]>>(
    existing?.structureType ?? "tower",
  );
  const [structureHeight, setStructureHeight] = useState(() =>
    lengthEntryValue(existing?.structureHeightM, unitSystem),
  );
  const [groundElevation, setGroundElevation] = useState(() =>
    lengthEntryValue(existing?.groundElevationM, unitSystem),
  );
  const [elevationSource, setElevationSource] = useState<{
    label: string;
    source: string;
    sourceRevision: string;
    retrievedAt: string;
    elevationMeters: number;
    latitude: number;
    longitude: number;
  }>();
  const [elevationLookup, setElevationLookup] = useState<"idle" | "loading" | "unavailable">(
    "idle",
  );
  const elevationManuallyEdited = useRef(existing?.groundElevationM !== undefined);
  const lookupGeneration = useRef(0);
  const coordinatesTouched = useRef(false);
  const [address, setAddress] = useState(existing?.address ?? "");
  const [notes, setNotes] = useState(existing?.notes ?? "");
  const [tags, setTags] = useState(existing?.tags.join(", ") ?? "planned");
  const [errors, setErrors] = useState<FieldErrors>({});
  const { formRef, armSubmitErrorFocus } = useSubmitErrorFocus(errors);
  const id = (field: string) => `${prefix}-${field}`;
  const invalidateCoordinateElevation = () => {
    lookupGeneration.current += 1;
    if (elevationManuallyEdited.current) return;
    setGroundElevation("");
    setElevationSource(undefined);
    setElevationLookup("idle");
  };

  const coordinateInterpretation = useMemo<CoordinateInterpretation | null>(() => {
    if (!coordinates.trim()) return null;
    try {
      return interpretCoordinates(coordinates, {
        region: coordinateRegion,
        referencePoints: (otherSites ?? []).map((site) => site.location),
      });
    } catch {
      return null;
    }
  }, [coordinateRegion, coordinates, otherSites]);

  // Pin the accepted reading across region changes. Ambiguous text like
  // "40, 75" is interpreted per region, so switching the Settings region with
  // the field untouched would silently relocate a pending site on submit.
  // Rewriting to explicit hemispheres freezes the reading the user already saw.
  const previousRegionRef = useRef(coordinateRegion);
  useEffect(() => {
    const previousRegion = previousRegionRef.current;
    previousRegionRef.current = coordinateRegion;
    if (previousRegion === coordinateRegion || !coordinates.trim()) return;
    let prior: CoordinateInterpretation;
    try {
      prior = interpretCoordinates(coordinates, {
        region: previousRegion,
        referencePoints: (otherSites ?? []).map((site) => site.location),
      });
    } catch {
      return;
    }
    const pinned = explicitCoordinatePair(prior);
    if (pinned !== coordinates) setCoordinates(pinned);
  }, [coordinateRegion, coordinates, otherSites]);

  const plausibility = useMemo<CoordinatePlausibility | null>(() => {
    if (!coordinateInterpretation) return null;
    const sites: PlausibilitySite[] = (otherSites ?? []).map((site) => {
      const code = siteDisplayCode(site);
      return {
        ...(code === undefined ? {} : { code }),
        name: site.name,
        longitude: site.location.longitude,
        latitude: site.location.latitude,
      };
    });
    return evaluateCoordinatePlausibility(
      {
        longitude: coordinateInterpretation.longitude,
        latitude: coordinateInterpretation.latitude,
        sites,
      },
      unitSystem,
    );
  }, [coordinateInterpretation, otherSites, unitSystem]);

  // Value-keyed so a parent re-render (otherSites gets a fresh array identity,
  // recreating the interpretation object) cannot clear and refetch an elevation
  // for coordinates that did not actually change.
  const interpretedLatitude = coordinateInterpretation?.latitude;
  const interpretedLongitude = coordinateInterpretation?.longitude;
  useEffect(() => {
    const generation = ++lookupGeneration.current;
    if (!elevationManuallyEdited.current) {
      setGroundElevation("");
      setElevationSource(undefined);
      setElevationLookup("idle");
    }
    if (interpretedLatitude === undefined || interpretedLongitude === undefined) return;
    const normalized = { latitude: interpretedLatitude, longitude: interpretedLongitude };
    if (elevationManuallyEdited.current) return;
    const controller = new AbortController();
    setElevationLookup("loading");
    const timer = setTimeout(() => {
      const provider = createUsgsEpqsProvider({ fetch: globalThis.fetch.bind(globalThis) });
      void provider
        .fetchPoint(
          {
            index: 0,
            distanceMeters: 0,
            position: normalized,
          },
          { attempt: 0, signal: controller.signal },
        )
        .then((observation) => {
          if (generation !== lookupGeneration.current || controller.signal.aborted) return;
          if (observation.elevationMeters === null) {
            setElevationLookup("unavailable");
            return;
          }
          setGroundElevation(lengthEntryValue(observation.elevationMeters, unitSystem, 1));
          const resolution =
            observation.source.resolutionMeters === null
              ? "resolution unknown"
              : `${observation.source.resolutionMeters} m source`;
          setElevationSource({
            label: `USGS 3DEP estimate · ${resolution}`,
            source: observation.source.endpoint,
            sourceRevision: [
              `latitude=${normalized.latitude}`,
              `longitude=${normalized.longitude}`,
              `service=${observation.source.serviceVersion}`,
              `raster=${observation.source.rasterId ?? "unknown"}`,
              `acquired=${observation.source.acquisitionDate ?? "unknown"}`,
              `resolutionM=${observation.source.resolutionMeters ?? "unknown"}`,
              `responseSha256=${observation.source.responseSha256}`,
            ].join(";"),
            retrievedAt: observation.source.retrievedAt,
            elevationMeters: observation.elevationMeters,
            latitude: normalized.latitude,
            longitude: normalized.longitude,
          });
          setElevationLookup("idle");
        })
        .catch(() => {
          if (generation === lookupGeneration.current && !controller.signal.aborted)
            setElevationLookup("unavailable");
        });
    }, 300);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [interpretedLatitude, interpretedLongitude, unitSystem]);

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const nextErrors: FieldErrors = {};
    requiredText(nextErrors, "name", name, "Name");
    let interpreted: CoordinateInterpretation | undefined;
    if (!coordinates.trim()) {
      nextErrors.coordinates = "Coordinates are required.";
    } else {
      try {
        interpreted = interpretCoordinates(coordinates, {
          region: coordinateRegion,
          referencePoints: (otherSites ?? []).map((site) => site.location),
        });
      } catch (error) {
        nextErrors.coordinates =
          error instanceof Error ? error.message : "Coordinates are invalid.";
      }
    }
    // Unit-aware: parsed to canonical metres in the project's system (item 05).
    const structureHeightM = lengthField(
      nextErrors,
      "structureHeight",
      structureHeight,
      "Structure height",
      unitSystem,
      { min: 0 },
    );
    const groundElevationM = lengthField(
      nextErrors,
      "groundElevation",
      groundElevation,
      "Ground elevation",
      unitSystem,
    );
    armSubmitErrorFocus(nextErrors);
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length || interpreted === undefined) return;
    const originalLocation = existing?.location ?? initialCoordinates;
    const submittedLocation =
      !coordinatesTouched.current && originalLocation ? originalLocation : interpreted;
    const { latitude: latitudeDegrees, longitude: longitudeDegrees } = submittedLocation;
    const occurredAt = new Date().toISOString();
    const normalizedAddress = optionalText(address);
    const normalizedNotes = optionalText(notes);
    const applicableElevationSource =
      elevationSource?.latitude === latitudeDegrees &&
      elevationSource.longitude === longitudeDegrees
        ? elevationSource
        : undefined;
    // A derived elevation is valid only for the exact normalized coordinate pair
    // that produced it. The event handlers clear it eagerly, while this submit-time
    // guard closes the render/effect timing window so stale terrain data can never
    // be persisted as though it belonged to newly entered coordinates.
    const applicableGroundElevationM = elevationManuallyEdited.current
      ? groundElevationM
      : applicableElevationSource?.elevationMeters;
    const coordinatesUnchanged =
      existing !== undefined &&
      existing.location.latitude === latitudeDegrees &&
      existing.location.longitude === longitudeDegrees;
    onSubmit({
      id: entityId,
      scenarioId,
      name: name.trim(),
      location: { latitude: latitudeDegrees, longitude: longitudeDegrees },
      structureType,
      ...(structureHeightM === undefined ? {} : { structureHeightM }),
      ...(applicableGroundElevationM === undefined
        ? {}
        : { groundElevationM: applicableGroundElevationM }),
      ...(normalizedAddress ? { address: normalizedAddress } : {}),
      ...(normalizedNotes ? { notes: normalizedNotes } : {}),
      tags: tags
        .split(",")
        .map((tag) => tag.trim())
        .filter(Boolean),
      provenance: coordinatesUnchanged ? existing.provenance : manualProvenance(occurredAt),
    });
  };

  return (
    <form className="entity-form" onSubmit={submit} noValidate ref={formRef}>
      <ValidationSummary errors={errors} />
      <div className="entity-form__grid">
        <Field htmlFor={id("name")} label="Site name" error={errors.name}>
          <input
            data-editor-initial-focus
            id={id("name")}
            value={name}
            onChange={(event) => setName(event.target.value)}
            aria-invalid={Boolean(errors.name)}
            aria-describedby={describedBy(id("name"), errors.name)}
          />
        </Field>
        <Field htmlFor={id("type")} label="Structure type">
          <select
            id={id("type")}
            value={structureType}
            onChange={(event) =>
              setStructureType(event.target.value as NonNullable<Site["structureType"]>)
            }
          >
            {(["tower", "building", "pole", "vehicle", "portable", "other"] as const).map(
              (value) => (
                <option key={value}>{value}</option>
              ),
            )}
          </select>
        </Field>
        <Field htmlFor={id("coordinates")} label="Coordinates" error={errors.coordinates}>
          <input
            id={id("coordinates")}
            value={coordinates}
            onChange={(event) => {
              const next = event.target.value;
              coordinatesTouched.current = true;
              let nextInterpretation: CoordinateInterpretation | undefined;
              let parseError: unknown;
              if (next.trim()) {
                try {
                  nextInterpretation = interpretCoordinates(next, {
                    region: coordinateRegion,
                    referencePoints: (otherSites ?? []).map((site) => site.location),
                  });
                } catch (error) {
                  parseError = error;
                }
              }
              if (
                !nextInterpretation ||
                !coordinateInterpretation ||
                nextInterpretation.latitude !== coordinateInterpretation.latitude ||
                nextInterpretation.longitude !== coordinateInterpretation.longitude
              )
                invalidateCoordinateElevation();
              setCoordinates(next);
              setErrors((current) => {
                const { coordinates: _removed, ...rest } = current;
                if (!next.trim()) return rest;
                if (parseError)
                  return {
                    ...rest,
                    coordinates:
                      parseError instanceof Error ? parseError.message : "Coordinates are invalid.",
                  };
                return rest;
              });
            }}
            aria-invalid={Boolean(errors.coordinates)}
            aria-describedby={
              [
                describedBy(id("coordinates"), errors.coordinates),
                coordinateInterpretation ? `${id("coordinates")}-interpretation` : undefined,
              ]
                .filter(Boolean)
                .join(" ") || undefined
            }
          />
          {coordinateInterpretation ? (
            <div id={`${id("coordinates")}-interpretation`}>
              <small>
                Read as {formatCoordinate(coordinateInterpretation.latitude).replace("-", "−")},{" "}
                {formatCoordinate(coordinateInterpretation.longitude).replace("-", "−")}
                {coordinateInterpretation.assumptions.map(({ message }) => ` ${message}`).join("")}
              </small>
              {coordinateInterpretation.alternates.slice(0, 2).map((alternate) => (
                <button
                  type="button"
                  key={`${alternate.latitude},${alternate.longitude}`}
                  onClick={() => {
                    coordinatesTouched.current = true;
                    invalidateCoordinateElevation();
                    setCoordinates(explicitCoordinatePair(alternate));
                    setErrors((current) => {
                      const { coordinates: _removed, ...rest } = current;
                      return rest;
                    });
                  }}
                >
                  Use {formatCoordinate(alternate.latitude)},{" "}
                  {formatCoordinate(alternate.longitude)}
                </button>
              ))}
            </div>
          ) : null}
        </Field>
        <UnitLengthField
          htmlFor={id("height")}
          label="Structure height"
          value={structureHeight}
          onChange={setStructureHeight}
          error={errors.structureHeight}
          previousMeters={existing?.structureHeightM}
        />
        <UnitLengthField
          htmlFor={id("elevation")}
          label={
            <>
              Ground elevation{" "}
              {elevationSource ? (
                <span
                  className="field-source-info"
                  role="img"
                  aria-label={elevationSource.label}
                  title={elevationSource.label}
                >
                  <Info size={12} aria-hidden />
                </span>
              ) : null}
            </>
          }
          value={groundElevation}
          onChange={(value) => {
            elevationManuallyEdited.current = true;
            lookupGeneration.current += 1;
            setElevationSource(undefined);
            setElevationLookup("idle");
            setGroundElevation(value);
          }}
          error={errors.groundElevation}
          hint={
            elevationLookup === "loading"
              ? "Looking up an interpolated USGS 3DEP estimate…"
              : elevationLookup === "unavailable"
                ? "USGS elevation was unavailable. The site can still be created with this field blank or entered manually."
                : (elevationSource?.label ?? "Leave blank when not surveyed or sourced.")
          }
          previousMeters={existing?.groundElevationM}
        />
      </div>
      <AdvancedSection
        summary="Address, tags and notes"
        defaultOpen={Boolean(existing?.address || existing?.notes || existing?.tags.length)}
      >
        <div className="entity-form__grid">
          <Field htmlFor={id("address")} label="Address">
            <input
              id={id("address")}
              value={address}
              onChange={(event) => setAddress(event.target.value)}
            />
          </Field>
          <Field htmlFor={id("tags")} label="Tags" hint="Comma-separated">
            <input
              id={id("tags")}
              value={tags}
              onChange={(event) => setTags(event.target.value)}
              aria-describedby={`${id("tags")}-hint`}
            />
          </Field>
          <Field htmlFor={id("notes")} label="Notes">
            <textarea
              id={id("notes")}
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
            />
          </Field>
        </div>
      </AdvancedSection>
      {plausibility ? (
        <div className="site-plausibility" aria-live="polite">
          {plausibility.warnings.length > 0 ? (
            <ul className="site-plausibility__warnings">
              {plausibility.warnings.map((warning) => (
                <li key={warning.code} className="site-plausibility__warning">
                  <span aria-hidden="true">⚠</span>
                  <span>{warning.message}</span>
                </li>
              ))}
            </ul>
          ) : null}
          {plausibility.context ? (
            <p className="site-plausibility__context numeric">{plausibility.context}</p>
          ) : plausibility.warnings.length === 0 ? (
            <p className="site-plausibility__context">Coordinates look plausible.</p>
          ) : null}
        </div>
      ) : null}
      <EntityFormActions
        isEditing={Boolean(existing)}
        entityLabel="site"
        onRequestDelete={onRequestDelete}
        secondaryAction={secondaryAction}
      />
    </form>
  );
}
