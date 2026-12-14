import { AlertTriangle, ChevronRight } from "lucide-react";
import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { useUnitSystem } from "../../domain/unitPreference";
import {
  crossSystemEcho,
  formatLength,
  isMagnitudeSuspicious,
  lengthUnitLabel,
  parseLengthToMeters,
  type UnitSystem,
} from "../../domain/units";

export type FieldErrors = Record<string, string>;

/**
 * Moves focus to the first invalid control after a failed submit. Validation errors
 * can otherwise render below the fold with no cue about why submit did nothing.
 * Matches on `aria-invalid`, so a control missing that attribute is unreachable here.
 * Disabled controls are skipped: they cannot take focus, and stopping at one would
 * strand the user with no caret at all.
 */
function focusFirstInvalid(container: HTMLElement | null): void {
  container?.querySelector<HTMLElement>('[aria-invalid="true"]:not([disabled])')?.focus();
}

export interface SubmitErrorFocus {
  /** Attach to the `<form>`; the search for the first invalid control is scoped to it. */
  formRef: RefObject<HTMLFormElement | null>;
  /**
   * Call with the errors the submit handler collected, immediately before `setErrors`.
   * Focus only moves for the render those errors cause.
   */
  armSubmitErrorFocus: (submitErrors: FieldErrors) => void;
}

/**
 * Focus half of the failed-submit contract: a blocked submit must land the caret on
 * the first field to fix, otherwise a screen-reader user hears nothing and the button
 * appears to have done nothing.
 *
 * The arm/consume latch is the point. Focusing on every `errors` change would yank the
 * caret out of whatever field the user is currently correcting, so only a submit arms
 * it, and the effect consumes it once.
 */
export function useSubmitErrorFocus(errors: FieldErrors): SubmitErrorFocus {
  const formRef = useRef<HTMLFormElement>(null);
  const armed = useRef(false);
  useEffect(() => {
    if (armed.current && Object.keys(errors).length) {
      armed.current = false;
      focusFirstInvalid(formRef.current);
    }
  }, [errors]);
  const armSubmitErrorFocus = useCallback((submitErrors: FieldErrors) => {
    armed.current = Object.keys(submitErrors).length > 0;
  }, []);
  return { formRef, armSubmitErrorFocus };
}

/**
 * Top-of-form summary that a submit was blocked. It deliberately reports a count
 * rather than repeating each field message — the per-field errors already show
 * inline, and duplicating them would create two copies of the same text.
 */
export function ValidationSummary({ errors }: { errors: FieldErrors }) {
  const count = Object.keys(errors).length;
  if (count === 0) return null;
  return (
    <p className="form-error-summary" role="alert">
      <AlertTriangle size={14} aria-hidden="true" />
      Fix {count} field{count === 1 ? "" : "s"} below to continue.
    </p>
  );
}

interface FieldProps {
  children: ReactNode;
  error?: string | undefined;
  htmlFor: string;
  label: string;
  hint?: string | undefined;
}

export function Field({ children, error, htmlFor, label, hint }: FieldProps) {
  const errorId = `${htmlFor}-error`;
  const hintId = `${htmlFor}-hint`;
  return (
    <div className="editor-field">
      <label htmlFor={htmlFor}>{label}</label>
      {children}
      {hint && !error ? <small id={hintId}>{hint}</small> : null}
      {error ? (
        <small className="editor-field__error" id={errorId}>
          {error}
        </small>
      ) : null}
    </div>
  );
}

export function describedBy(id: string, error?: string, hint?: string): string | undefined {
  if (error) return `${id}-error`;
  return hint ? `${id}-hint` : undefined;
}

export function optionalText(value: string): string | undefined {
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

export function optionalNumber(value: string): number | undefined {
  return value.trim() ? Number(value) : undefined;
}

export function requiredText(errors: FieldErrors, key: string, value: string, label: string): void {
  if (!value.trim()) errors[key] = `${label} is required.`;
}

export function finiteNumber(
  errors: FieldErrors,
  key: string,
  value: string,
  label: string,
  limits: { required?: boolean; min?: number; max?: number } = {},
): void {
  if (!value.trim()) {
    if (limits.required) errors[key] = `${label} is required.`;
    return;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) errors[key] = `${label} must be a number.`;
  else if (limits.min !== undefined && parsed < limits.min)
    errors[key] = `${label} must be at least ${limits.min}.`;
  else if (limits.max !== undefined && parsed > limits.max)
    errors[key] = `${label} must be at most ${limits.max}.`;
}

/**
 * Validate a unit-aware length field (item 05) and return the canonical metres, or
 * set an error and return undefined. Accepts a bare number in the project's unit
 * system OR an explicit unit suffix (e.g. "40 ft") — the mix-up self-corrects rather
 * than being silently trusted. `min` is expressed in metres (canonical).
 */
export function lengthField(
  errors: FieldErrors,
  key: string,
  raw: string,
  label: string,
  system: UnitSystem,
  limits: { required?: boolean; min?: number } = {},
): number | undefined {
  if (!raw.trim()) {
    if (limits.required) errors[key] = `${label} is required.`;
    return undefined;
  }
  const parsed = parseLengthToMeters(raw, system);
  if (!parsed.ok) {
    errors[key] = `${label} must be a number.`;
    return undefined;
  }
  if (limits.min !== undefined && parsed.meters < limits.min) {
    errors[key] = `${label} must be at least ${limits.min} m.`;
    return undefined;
  }
  return parsed.meters;
}

interface UnitLengthFieldProps {
  htmlFor: string;
  label: ReactNode;
  value: string;
  onChange: (value: string) => void;
  error?: string | undefined;
  hint?: string | undefined;
  /** The stored canonical value being edited; enables the ~3x magnitude guard. */
  previousMeters?: number | undefined;
  autoFocus?: boolean | undefined;
}

/**
 * A length input whose unit adornment and live cross-system echo make the project's
 * unit system visible at entry time (item 05). While typing, a small line shows the
 * value in the OTHER system ("= 98.4 ft"), so a ft/m confusion is caught before it
 * is committed; an edit that jumps ~3x from the stored value raises a non-blocking
 * confirm note. The unit system comes from context, so the same system drives entry
 * and every read surface.
 */
export function UnitLengthField({
  htmlFor,
  label,
  value,
  onChange,
  error,
  hint,
  previousMeters,
  autoFocus,
}: UnitLengthFieldProps) {
  const system = useUnitSystem();
  const unit = lengthUnitLabel(system);
  const parsed = parseLengthToMeters(value, system);
  const echo = parsed.ok ? crossSystemEcho(parsed.meters, system) : undefined;
  const suspicious =
    parsed.ok &&
    previousMeters !== undefined &&
    isMagnitudeSuspicious(previousMeters, parsed.meters);
  const describedBy =
    [
      error ? `${htmlFor}-error` : hint ? `${htmlFor}-hint` : undefined,
      echo && !error ? `${htmlFor}-echo` : undefined,
    ]
      .filter(Boolean)
      .join(" ") || undefined;
  return (
    <div className="editor-field unit-field">
      <label htmlFor={htmlFor}>
        {label} <span className="unit-field__unit">({unit})</span>
      </label>
      <div className="unit-field__control">
        <input
          {...(autoFocus ? { "data-editor-initial-focus": true } : {})}
          id={htmlFor}
          inputMode="decimal"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          aria-invalid={Boolean(error)}
          aria-describedby={describedBy}
        />
        <span className="unit-field__adornment" aria-hidden="true">
          {unit}
        </span>
      </div>
      {echo && !error ? (
        <small id={`${htmlFor}-echo`} className="unit-field__echo">
          = {echo}
        </small>
      ) : null}
      {suspicious && previousMeters !== undefined ? (
        <small className="unit-field__guard" role="status">
          Was {formatLength(previousMeters, system)} ({crossSystemEcho(previousMeters, system)}) —
          confirm this is not a ft/m mix-up
        </small>
      ) : null}
      {hint && !error ? <small id={`${htmlFor}-hint`}>{hint}</small> : null}
      {error ? (
        <small className="editor-field__error" id={`${htmlFor}-error`}>
          {error}
        </small>
      ) : null}
    </div>
  );
}

interface AdvancedSectionProps {
  children: ReactNode;
  /**
   * Names what is inside, in the reader's terms ("radio and licensing detail"), so
   * the collapsed state still says what it is hiding.
   */
  summary: string;
  /**
   * Open on first render. Callers pass true when the record ALREADY carries values
   * in here: collapsing populated fields hides real engineering data behind a
   * control the reader has no reason to click, which is worse than a longer form.
   */
  defaultOpen?: boolean;
  /** Invalid advanced values must be visible when form validation moves focus. */
  hasErrors?: boolean;
}

/**
 * The shared Advanced disclosure (#321).
 *
 * Deliberately a button + region rather than `<details>`. Nine of the ten `<details>`
 * elements in this app mean *evidence, provenance, or licensing* — content a reader
 * opens to audit a claim. An expert-controls tier that reused the same element would
 * read as one more evidence drawer. A labelled toggle with `aria-expanded` is the
 * distinct treatment #321 asks for, and Enter/Space work on it natively.
 */
export function AdvancedSection({
  children,
  summary,
  defaultOpen = false,
  hasErrors = false,
}: AdvancedSectionProps) {
  const regionId = useId();
  const [open, setOpen] = useState(defaultOpen);
  const expanded = open || hasErrors;
  return (
    <section className="advanced-section">
      <button
        type="button"
        className="advanced-section__toggle"
        aria-expanded={expanded}
        aria-controls={regionId}
        onClick={() => setOpen((current) => !current)}
      >
        <ChevronRight size={14} aria-hidden="true" className="advanced-section__chevron" />
        <span>Advanced</span>
        <small>{summary}</small>
      </button>
      <div className="advanced-section__body" id={regionId} hidden={!expanded}>
        {children}
      </div>
    </section>
  );
}

export function integerList(value: string): number[] {
  if (!value.trim()) return [];
  return [...new Set(value.split(",").map((item) => Number(item.trim())))];
}

export interface EntityFormActionsProps {
  isEditing: boolean;
  /**
   * The noun this form commits, lower-case and singular ("site", "RF link"). The
   * commit button names it — "Create site", not "Create record" — so the button
   * says what happens instead of naming the database it happens in.
   */
  entityLabel: string;
  onRequestDelete?: (() => void) | undefined;
  /** Escape hatch shown in the left slot when there is nothing to delete. */
  secondaryAction?: ReactNode;
}

export function EntityFormActions({
  isEditing,
  entityLabel,
  onRequestDelete,
  secondaryAction,
}: EntityFormActionsProps) {
  return (
    <div className="entity-form__actions">
      {isEditing && onRequestDelete ? (
        <button className="editor-delete-button" type="button" onClick={onRequestDelete}>
          Delete…
        </button>
      ) : (
        (secondaryAction ?? <span />)
      )}
      <button className="editor-save-button" type="submit">
        {isEditing ? "Save" : "Create"} {entityLabel}
      </button>
    </div>
  );
}
