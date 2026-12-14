import { type ReactNode, useCallback, useState } from "react";
import { ModalDialog } from "./ModalDialog";

export interface ConfirmRequest {
  title: string;
  /** Structured explanation of what each choice does (candidate cards, counts, names). */
  body?: ReactNode;
  /**
   * The proceeding action, which may discard work. Resolves `true`. Never a bare
   * "OK": label it with its outcome, e.g. "Restore checkpoint from 14:32".
   */
  confirmLabel: string;
  /**
   * The safe choice that keeps current work. Resolves `false`. Default-focused and
   * triggered by Escape — a data-discarding outcome always needs an explicit,
   * non-default action.
   */
  cancelLabel: string;
  /** Danger styles the proceed button when it destroys or replaces work. */
  tone?: "danger" | "default";
}

interface PendingRequest extends ConfirmRequest {
  resolve: (value: boolean) => void;
}

export interface ConfirmApi {
  /** Opens a decision dialog and resolves true (proceed) or false (safe/keep). */
  confirm: (request: ConfirmRequest) => Promise<boolean>;
  /** Render this in the tree; it hosts the active dialog (at most one at a time). */
  confirmDialog: ReactNode;
}

/**
 * Promise-based decision dialogs replacing blind `window.confirm`. The highest-stakes
 * choices (divergent recovery restore, discard-unsaved) present what each outcome does
 * with outcome-labeled buttons instead of OK/Cancel, so no data-discarding choice is
 * ever the default or unlabeled.
 */
export function useConfirm(): ConfirmApi {
  const [pending, setPending] = useState<PendingRequest | null>(null);

  const confirm = useCallback(
    (request: ConfirmRequest) =>
      new Promise<boolean>((resolve) => {
        setPending({ ...request, resolve });
      }),
    [],
  );

  const settle = useCallback((value: boolean) => {
    setPending((current) => {
      current?.resolve(value);
      return null;
    });
  }, []);

  const confirmDialog = pending ? (
    <ModalDialog
      open
      hideClose
      className="decision-dialog"
      title={pending.title}
      onDismiss={() => settle(false)}
      footer={
        <>
          <button
            type="button"
            data-autofocus
            className="btn btn--secondary"
            onClick={() => settle(false)}
          >
            {pending.cancelLabel}
          </button>
          <button
            type="button"
            className={pending.tone === "danger" ? "btn btn--danger" : "btn btn--primary"}
            onClick={() => settle(true)}
          >
            {pending.confirmLabel}
          </button>
        </>
      }
    >
      {pending.body ?? null}
    </ModalDialog>
  ) : null;

  return { confirm, confirmDialog };
}
