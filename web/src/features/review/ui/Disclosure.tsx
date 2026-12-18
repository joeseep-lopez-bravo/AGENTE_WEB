import { useId, useState, type ReactNode } from "react";

interface DisclosureProps {
  /** Prefix of the `data-test-id`s: `<testId>-toggle` and `<testId>-panel`. */
  readonly testId: string;
  readonly label: ReactNode;
  readonly children: ReactNode;
  readonly defaultOpen?: boolean;
  readonly className?: string;
}

/**
 * Button that shows or hides a block (`aria-expanded`, `aria-controls`). The panel element always
 * exists so `aria-controls` is valid; its content is mounted only while open, which keeps long
 * lists light.
 */
export function Disclosure({ testId, label, children, defaultOpen = false, className }: DisclosureProps) {
  const panelId = useId();
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className={className === undefined ? "disclosure" : `disclosure ${className}`}>
      <button
        type="button"
        className="disclosure-toggle"
        aria-expanded={open}
        aria-controls={panelId}
        data-test-id={`${testId}-toggle`}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="disclosure-marker" aria-hidden="true" />
        {label}
      </button>
      <div id={panelId} className="disclosure-panel" hidden={!open} data-test-id={`${testId}-panel`}>
        {open ? children : null}
      </div>
    </div>
  );
}
