import { useEffect } from "react";
import { Disclosure } from "./Disclosure";
import { testId } from "./ids";

/** How long the "Deshacer" notice stays. Only tidiness: the section "Descartados" always keeps the way back (CH-52). */
export const DISCARD_NOTICE_MS = 10_000;

export interface DiscardedEntry {
  readonly id: string;
  /** Short text that says what the entry is, for example "Problema F-001" or "Pregunta Q-001". */
  readonly heading: string;
  readonly text: string;
  /** "Descartado" or "Descartada". */
  readonly statusLabel: string;
  /** Accessible name of the restore button. */
  readonly restoreLabel: string;
  readonly onRestore: () => void;
}

interface DiscardedSectionProps {
  /** Prefix of the `data-test-id`s, for example `findings-discarded`. */
  readonly idPrefix: string;
  readonly entries: readonly DiscardedEntry[];
  readonly ariaLabel: string;
}

/**
 * The discarded items of a tab, collapsed (CH-52). Each one keeps its text and a "Restaurar" action that brings
 * the problem and its question back as pending. Nothing is shown when nothing was discarded.
 */
export function DiscardedSection({ idPrefix, entries, ariaLabel }: DiscardedSectionProps) {
  if (entries.length === 0) {
    return null;
  }
  return (
    <section className="discarded" data-test-id={idPrefix}>
      <Disclosure testId={testId(idPrefix, "list")} label={`Descartados (${entries.length})`}>
        <ul className="question-list" aria-label={ariaLabel}>
          {entries.map((entry) => (
            <li key={entry.id} className="question" data-test-id={testId(idPrefix, entry.id)}>
              <div className="question-head">
                <span className="chip chip-rejected" data-test-id={testId(idPrefix, entry.id, "status")}>
                  <span className="sr-only">Estado: </span>
                  {entry.statusLabel}
                </span>
                <span className="muted">{entry.heading}</span>
              </div>
              <p className="question-text">{entry.text}</p>
              <button
                type="button"
                className="button button-small button-secondary"
                aria-label={entry.restoreLabel}
                data-test-id={testId(idPrefix, entry.id, "restore")}
                onClick={entry.onRestore}
              >
                Restaurar
              </button>
            </li>
          ))}
        </ul>
      </Disclosure>
    </section>
  );
}

interface DiscardNoticeProps {
  readonly message: string;
  readonly onUndo: () => void;
  readonly onDismiss: () => void;
}

/**
 * Small notice right after a discard, with "Deshacer". It goes away on its own after a few seconds, and on
 * navigation (the owner unmounts it). Correctness does not depend on the timer: the way back is also in "Descartados".
 */
export function DiscardNotice({ message, onUndo, onDismiss }: DiscardNoticeProps) {
  useEffect(() => {
    const timer = window.setTimeout(onDismiss, DISCARD_NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [message, onDismiss]);
  return (
    <div className="notice" data-test-id="discard-notice">
      <span data-test-id="discard-notice-text">{message}</span>{" "}
      <button type="button" className="button button-small button-link" data-test-id="discard-notice-undo" onClick={onUndo}>
        Deshacer
      </button>
    </div>
  );
}
