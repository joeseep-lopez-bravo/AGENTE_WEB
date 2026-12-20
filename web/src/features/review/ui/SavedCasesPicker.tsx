import { useId, useState, type ChangeEvent } from "react";
import { Play } from "lucide-react";
import { SAVED_CASES_ENTRY, SAVED_CASES_MESSAGE, checkSavedFileSize, parseSavedCases, type SavedCasesLoad } from "../index";
import { useSessionApi } from "./context";

interface SavedCasesPickerProps {
  readonly onLoaded: (load: SavedCasesLoad) => void;
}

export function SavedCasesPicker({ onLoaded }: SavedCasesPickerProps) {
  const { testData } = useSessionApi();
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
          input.value = "";
          // The test data of the file (if any) become the session's list; the run dialog opens with them (X-86).
          if (result.load.executionTestData.valid.length > 0) {
            testData.set(result.load.executionTestData.valid);
          }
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
      <div className="saved-cases-head">
        <span className="section-icon-box section-icon-cyan" aria-hidden="true">
          <Play size={17} />
        </span>
        <div>
          <h3 id={`${fileId}-heading`}>{SAVED_CASES_ENTRY.heading}</h3>
          <p id={hintId} className="hint">
            {SAVED_CASES_ENTRY.hint}
          </p>
        </div>
      </div>
      <div className="field">
        <label htmlFor={fileId}>{SAVED_CASES_ENTRY.fileLabel}</label>
        <div className="file-drop-zone">
          <input
            id={fileId}
            type="file"
            accept={SAVED_CASES_ENTRY.accept}
            aria-describedby={`${hintId} ${statusId}`}
            data-test-id="saved-cases-file"
            onChange={(event) => void onChange(event)}
          />
        </div>
        <p id={statusId} role="status" className={error === null ? "hint" : "field-error"} data-test-id="saved-cases-status">
          {error === null ? "" : `Error: ${error}`}
        </p>
      </div>
    </section>
  );
}