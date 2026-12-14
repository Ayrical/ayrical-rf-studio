import { X } from "lucide-react";
import { type ReactNode, useId } from "react";
import { useFocusTrap } from "./useFocusTrap";

interface ModalDialogProps {
  open: boolean;
  title: string;
  description?: string;
  children: ReactNode;
  /**
   * Footer actions. Given the dialog's own dismiss so an explicit Cancel closes through
   * the same call the header close button and Escape use, rather than reaching around the
   * dialog to the caller's close handler and leaving focus restoration to teardown.
   */
  footer?: ReactNode | ((dismiss: () => void) => ReactNode);
  /** Fired by Escape, backdrop click, and the header close button. */
  onDismiss: () => void;
  /** Extra class on the panel for per-dialog width/tone. */
  className?: string;
  /** Hide the header close affordance (decision dialogs use footer buttons instead). */
  hideClose?: boolean;
  /**
   * When false the dialog refuses every dismiss route, including Escape and the footer
   * dismiss. A dialog in the middle of an irreversible step says so here instead of
   * passing a no-op `onDismiss`, which would leave the dismiss looking honoured.
   */
  dismissible?: boolean;
  labelledOverride?: string;
}

/**
 * The single modal shell built on the tokens-only `.modal` primitive and the shared
 * focus trap. Replaces four hand-rolled ~30-line traps. role=dialog + aria-modal,
 * labelled by its title, Escape/backdrop dismiss, focus restored on close.
 */
export function ModalDialog({
  open,
  title,
  description,
  children,
  footer,
  onDismiss,
  className,
  hideClose = false,
  dismissible = true,
}: ModalDialogProps) {
  const titleId = useId();
  const descriptionId = useId();
  const { containerRef, restoreFocus } = useFocusTrap<HTMLDivElement>({
    active: open,
    onEscape: () => requestDismiss(),
  });
  /**
   * The one way this dialog closes. Focus goes back to the invoking control before the
   * dialog unmounts, so no assistive technology has to recover from the element it was
   * tracking being destroyed under it, and Escape and an explicit Cancel produce the same
   * sequence rather than two restorations with different timing.
   */
  const requestDismiss = () => {
    if (!dismissible) return;
    restoreFocus();
    onDismiss();
  };
  if (!open) return null;
  return (
    <div className="modal-backdrop">
      <div
        ref={containerRef}
        // Focusable only programmatically: the trap makes the dialog itself the first
        // focus stop so its name and description are announced before the control inside.
        tabIndex={-1}
        className={className ? `modal ${className}` : "modal"}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descriptionId : undefined}
      >
        <header className="modal__header">
          <div>
            <h2 id={titleId}>{title}</h2>
            {description ? <p id={descriptionId}>{description}</p> : null}
          </div>
          {hideClose ? null : (
            <button
              type="button"
              className="icon-button"
              aria-label={`Close ${title}`}
              onClick={requestDismiss}
            >
              <X size={18} aria-hidden="true" />
            </button>
          )}
        </header>
        <div className="modal__body">{children}</div>
        {footer ? (
          <footer className="modal__footer">
            {typeof footer === "function" ? footer(requestDismiss) : footer}
          </footer>
        ) : null}
      </div>
    </div>
  );
}
