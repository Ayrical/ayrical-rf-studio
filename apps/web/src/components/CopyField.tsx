import { CopyButton } from "../studio/components/CopyButton";

/** A value shown exactly as it will be pasted, with a labelled copy action beside it. */
export function CopyField({
  value,
  label,
  multiline = false,
}: {
  readonly value: string;
  /** What is being copied, e.g. "hosted MCP URL"; used in the button's accessible name. */
  readonly label: string;
  readonly multiline?: boolean;
}) {
  return (
    <div className={multiline ? "copy-field copy-field--block" : "copy-field"}>
      {multiline ? <pre>{value}</pre> : <code>{value}</code>}
      <CopyButton value={value} label={label} className="copy-field__button" />
    </div>
  );
}
