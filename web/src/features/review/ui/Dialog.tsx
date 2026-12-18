import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";

interface DialogProps {
  readonly title: string;
  /** Short text under the title, linked with `aria-describedby`. */
  readonly description?: string;
  /** Prefix of the `data-test-id` of the dialog (`<prefix>-dialog`). */
  readonly testIdPrefix: string;
  /** Called on Escape. The owner decides how to close. */
  readonly onClose: () => void;
  readonly children?: ReactNode;
  /** The buttons row. The element marked `data-autofocus` takes the initial focus. */
  readonly footer: ReactNode;
  readonly wide?: boolean;
}

const FOCUSABLE =
  'button:not([aria-disabled="true"]), [href], input:not([readonly]), select, textarea, [tabindex]:not([tabindex="-1"])';

/** Open dialogs, oldest first. Only the last one reacts to Escape, so stacked dialogs close one at a time. */
const openDialogs: symbol[] = [];

/**
 * Modal dialog in a portal. Focus starts on the element marked `data-autofocus` (the safe
 * option), Tab is trapped inside, Escape closes the top dialog and focus returns to the
 * element that opened it.
 */
export function Dialog({ title, description, testIdPrefix, onClose, children, footer, wide = false }: DialogProps) {
  const titleId = useId();
  const descriptionId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const token = Symbol("dialog");
    openDialogs.push(token);
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = dialogRef.current;
    const initial =
      dialog?.querySelector<HTMLElement>("[data-autofocus]") ?? dialog?.querySelector<HTMLElement>(FOCUSABLE) ?? dialog;
    initial?.focus();
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape" && openDialogs[openDialogs.length - 1] === token) {
        event.preventDefault();
        onCloseRef.current();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      openDialogs.splice(openDialogs.indexOf(token), 1);
      if (opener?.isConnected === true) {
        opener.focus();
      } else {
        // The opener is gone (for example a button that disappeared): fall back to a dialog underneath.
        const below = [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].filter((element) => element !== dialog);
        below[below.length - 1]?.focus();
      }
    };
  }, []);

  const trapFocus = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Tab") {
      return;
    }
    const focusable = dialogRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE);
    if (focusable === undefined || focusable.length === 0) {
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (first === undefined || last === undefined) {
      return;
    }
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  return createPortal(
    <div className="dialog-backdrop">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description === undefined ? undefined : descriptionId}
        tabIndex={-1}
        className={wide ? "dialog dialog-wide" : "dialog"}
        data-test-id={`${testIdPrefix}-dialog`}
        onKeyDown={trapFocus}
      >
        <h2 id={titleId} className="dialog-title">
          {title}
        </h2>
        {description === undefined ? null : <p id={descriptionId}>{description}</p>}
        {children}
        <div className="button-row dialog-footer">{footer}</div>
      </div>
    </div>,
    document.body,
  );
}
