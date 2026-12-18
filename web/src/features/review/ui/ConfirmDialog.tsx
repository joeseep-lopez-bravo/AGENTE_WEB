import { Dialog } from "./Dialog";

interface ConfirmDialogProps {
  readonly title: string;
  readonly description: string;
  readonly confirmLabel: string;
  readonly cancelLabel?: string;
  /** Prefix of the `data-test-id` of the dialog and its buttons. */
  readonly testIdPrefix: string;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}

/** Two-button confirmation on top of `Dialog`. Focus starts on the safe option (cancel). */
export function ConfirmDialog({
  title,
  description,
  confirmLabel,
  cancelLabel = "Cancelar",
  testIdPrefix,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  return (
    <Dialog
      title={title}
      description={description}
      testIdPrefix={testIdPrefix}
      onClose={onCancel}
      footer={
        <>
          <button
            type="button"
            className="button button-secondary"
            data-autofocus
            data-test-id={`${testIdPrefix}-cancel`}
            onClick={onCancel}
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            className="button button-primary"
            data-test-id={`${testIdPrefix}-confirm`}
            onClick={onConfirm}
          >
            {confirmLabel}
          </button>
        </>
      }
    />
  );
}
