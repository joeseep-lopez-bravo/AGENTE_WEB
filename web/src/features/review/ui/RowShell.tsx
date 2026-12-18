import { useId, useState, type ReactNode } from "react";

interface RowShellProps {
  /** `data-test-id` of the row. The toggle is `<testId>-toggle`. */
  readonly testId: string;
  /** Short chips and the one-line text, inside the expand button. */
  readonly summary: ReactNode;
  /** State chips next to the summary (not part of the button). */
  readonly meta: ReactNode;
  /** The selection checkbox, present only in "select several" mode. */
  readonly select?: ReactNode;
  readonly actions: ReactNode;
  /** The comment box, when open. */
  readonly extra?: ReactNode;
  /** Full content. Mounted only while the row is expanded. */
  readonly detail: ReactNode;
}

/**
 * A compact row that expands to its full content (W-10, W-12). The toggle is a button with
 * `aria-expanded` and `aria-controls`; the detail is mounted only while open.
 */
export function RowShell({ testId, summary, meta, select, actions, extra, detail }: RowShellProps) {
  const detailId = useId();
  const [open, setOpen] = useState(false);
  return (
    <li className={open ? "row row-open" : "row"} data-test-id={testId}>
      <div className="row-main">
        {select === undefined ? null : <div className="row-select">{select}</div>}
        <button
          type="button"
          className="row-toggle"
          aria-expanded={open}
          aria-controls={detailId}
          data-test-id={`${testId}-toggle`}
          onClick={() => setOpen((value) => !value)}
        >
          <span className="disclosure-marker" aria-hidden="true" />
          {summary}
        </button>
        <div className="row-meta">{meta}</div>
        <div className="row-actions">{actions}</div>
      </div>
      {extra}
      <div id={detailId} className="row-detail" hidden={!open}>
        {open ? detail : null}
      </div>
    </li>
  );
}
