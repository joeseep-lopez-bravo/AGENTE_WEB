import { useId, useState, type ChangeEvent } from "react";
import { SAVED_CASES_ENTRY, SAVED_CASES_MESSAGE, checkSavedFileSize, parseSavedCases, type SavedCasesLoad } from "../index";

interface SavedCasesPickerProps {
  /** Called with the approved cases the file carries. The file itself is not kept. */
  readonly onLoaded: (load: SavedCasesLoad) => void;
}

/**
 * "Ejecutar casos guardados" on the entry screen (X-33, X-34, X-58): a JSON or Markdown file exported by this tool, read
 * in the browser. The size is checked before the text is read; nothing the file says is echoed in a message.
 */
export function SavedCasesPicker({ onLoaded }: SavedCasesPickerProps) {
  const fileId = useId();
  const hintId = `${fileId}-hint`;
  const statusId = `${fileId}-status`;
  const [error, setError] = useState<string | null>(null);

  const onChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (file === undefined) {
      return;
    }
    setError(null);
    const tooLarge = checkSavedFileSize(file.size);
    if (tooLarge !== null && !tooLarge.ok) {
      setError(tooLarge.message);
    } else {
      let text: string | null = null;
      try {
        text = await file.text();
      } catch {
        setError(SAVED_CASES_MESSAGE.unreadable);
      }
      if (text !== null) {
        const result = parseSavedCases(text, file.name);
        if (result.ok) {
          // The input is cleared first: choosing the same file again later must trigger a new change.
          input.value = "";
          onLoaded(result.load);
          return;
        }
        setError(result.message);
      }
    }
    input.value = "";
  };

  return (
    <section className="panel saved-cases" aria-labelledby={`${fileId}-heading`} data-test-id="saved-cases-entry">
      <h3 id={`${fileId}-heading`}>{SAVED_CASES_ENTRY.heading}</h3>
      <p id={hintId} className="hint">
        {SAVED_CASES_ENTRY.hint}
      </p>
      <div className="field">
        <label htmlFor={fileId}>{SAVED_CASES_ENTRY.fileLabel}</label>
        <input
          id={fileId}
          type="file"
          accept={SAVED_CASES_ENTRY.accept}
          aria-describedby={`${hintId} ${statusId}`}
          data-test-id="saved-cases-file"
          onChange={(event) => void onChange(event)}
        />
        <p id={statusId} role="status" className={error === null ? "hint" : "field-error"} data-test-id="saved-cases-status">
          {error === null ? "" : `Error: ${error}`}
        </p>
      </div>
    </section>
  );
}
