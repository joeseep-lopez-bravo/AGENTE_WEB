import { useRef } from "react";
import { Dialog } from "./Dialog";

interface ClipboardFallbackDialogProps {
  readonly text: string;
  readonly onClose: () => void;
  readonly title?: string;
  /** Accessible name of the text field. */
  readonly fieldLabel?: string;
}

/** Shows the text ready to select when the clipboard is not available (W-32): the pending questions or the improved story. */
export function ClipboardFallbackDialog({
  text,
  onClose,
  title = "Copie las preguntas a mano",
  fieldLabel = "Mensaje con las preguntas pendientes",
}: ClipboardFallbackDialogProps) {
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  return (
    <Dialog
      title={title}
      description="El navegador no permitió copiar automáticamente. Seleccione el texto y cópielo."
      testIdPrefix="clipboard-fallback"
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            className="button button-secondary"
            data-test-id="clipboard-fallback-select"
            onClick={() => fieldRef.current?.select()}
          >
            Seleccionar todo
          </button>
          <button type="button" className="button button-primary" data-autofocus data-test-id="clipboard-fallback-close" onClick={onClose}>
            Cerrar
          </button>
        </>
      }
    >
      <label htmlFor="clipboard-fallback-text" className="sr-only">
        {fieldLabel}
      </label>
      <textarea
        id="clipboard-fallback-text"
        ref={fieldRef}
        className="fallback-text"
        readOnly
        rows={10}
        value={text}
        data-test-id="clipboard-fallback-text"
        onFocus={(event) => event.currentTarget.select()}
      />
    </Dialog>
  );
}
