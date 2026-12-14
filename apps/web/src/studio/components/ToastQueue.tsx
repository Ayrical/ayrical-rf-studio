import { AlertCircle, AlertTriangle, CheckCircle2, Info, X } from "lucide-react";
import type { Notice, NoticeSeverity } from "../domain/notifications";

const SEVERITY_ICON: Record<NoticeSeverity, typeof Info> = {
  success: CheckCircle2,
  info: Info,
  warning: AlertTriangle,
  error: AlertCircle,
};

const SEVERITY_LABEL: Record<NoticeSeverity, string> = {
  success: "Success",
  info: "Notice",
  warning: "Warning",
  error: "Error",
};

interface ToastQueueProps {
  notices: readonly Notice[];
  onDismiss: (id: string) => void;
  onAction?: (actionId: string) => void;
}

/**
 * The transient outcome stack. Errors announce with role=alert (assertive) and
 * persist; everything else is a polite role=status. Each notice is independently
 * dismissable — nothing is ever silently replaced (see domain/notifications.ts).
 */
export function ToastQueue({ notices, onDismiss, onAction }: ToastQueueProps) {
  if (notices.length === 0) return null;
  return (
    <section className="toast-queue" aria-label="Notifications">
      {notices.map((notice) => {
        const Icon = SEVERITY_ICON[notice.severity];
        return (
          <div
            key={notice.id}
            className="toast"
            data-severity={notice.severity}
            role={notice.severity === "error" ? "alert" : "status"}
            aria-live={notice.severity === "error" ? "assertive" : "polite"}
          >
            <Icon className="toast__icon" size={16} aria-hidden="true" />
            <span className="toast__body">
              <span className="toast__severity">{SEVERITY_LABEL[notice.severity]}</span>
              <span className="toast__message">{notice.message}</span>
              {notice.repeatCount > 1 ? (
                <span className="notice-repeat">
                  <span className="visually-hidden">Repeated {notice.repeatCount} times</span>
                  <span aria-hidden="true">×{notice.repeatCount}</span>
                </span>
              ) : null}
              {notice.actions && onAction ? (
                <span className="notice-actions">
                  {notice.actions.map((action) => (
                    <button
                      type="button"
                      className="notice-action"
                      key={action.id}
                      onClick={() => onAction(action.id)}
                    >
                      {action.label}
                    </button>
                  ))}
                </span>
              ) : null}
            </span>
            <button
              type="button"
              className="toast__dismiss"
              aria-label={`Dismiss ${SEVERITY_LABEL[notice.severity].toLowerCase()}`}
              onClick={() => onDismiss(notice.id)}
            >
              <X size={14} aria-hidden="true" />
            </button>
          </div>
        );
      })}
    </section>
  );
}
