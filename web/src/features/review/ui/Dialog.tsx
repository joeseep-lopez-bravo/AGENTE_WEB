import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { motion } from "motion/react";

const EXECUTIVE_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];

interface DialogProps {
  readonly title: string;
  readonly description?: string;
  readonly testIdPrefix: string;
  readonly onClose: () => void;
  readonly children?: ReactNode;
  readonly footer: ReactNode;
  readonly wide?: boolean;
  /** Wider than `wide`: for dialogs that hold the test-data editor, whose name and value fields need room. */
  readonly extraWide?: boolean;
}

const FOCUSABLE =
  'button:not([aria-disabled="true"]), [href], input:not([readonly]), select, textarea, [tabindex]:not([tabindex="-1"])';

const openDialogs: symbol[] = [];

export function Dialog({ title, description, testIdPrefix, onClose, children, footer, wide = false, extraWide = false }: DialogProps) {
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
    <motion.div
      className="dialog-backdrop"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.16, ease: "easeOut" }}
    >
      <motion.div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description === undefined ? undefined : descriptionId}
        tabIndex={-1}
        className={extraWide ? "dialog dialog-wide dialog-extra-wide" : wide ? "dialog dialog-wide" : "dialog"}
        data-test-id={`${testIdPrefix}-dialog`}
        onKeyDown={trapFocus}
        initial={{ opacity: 0, y: 14, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.22, ease: EXECUTIVE_EASE }}
      >
        <h2 id={titleId} className="dialog-title">
          {title}
        </h2>
        {description === undefined ? null : <p id={descriptionId} className="muted">{description}</p>}
        {children}
        <div className="button-row dialog-footer">{footer}</div>
      </motion.div>
    </motion.div>,
    document.body,
  );
}