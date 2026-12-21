import { isPendingValue, slugTestDataName, splitDataLine } from "@contract";

const PLACEHOLDER = /(\{\{\s*[^{}]{1,60}?\s*\}\})/g;

/** A step (or any text of a case) with its `{{names}}` shown as light monospace chips: the data it types, by name. */
export function PlaceholderText({ text }: { readonly text: string }) {
  return (
    <>
      {text.split(PLACEHOLDER).map((part, index) =>
        /^\{\{[^{}]+\}\}$/.test(part) ? (
          <code key={index} className="data-name">
            {part}
          </code>
        ) : (
          part
        ),
      )}
    </>
  );
}

/**
 * One line of «Datos de prueba»: `usuario: standard_user` shows the name as a chip and its value; `contrasena: <valor de
 * contrasena>` shows the name and says the value is missing. A line that is not `name: value` (a hint from an older case)
 * is shown as written.
 */
export function TestDataLine({ line }: { readonly line: string }) {
  const split = splitDataLine(line);
  if (split === null || slugTestDataName(split.label) !== split.label) {
    return <>{line}</>;
  }
  if (split.text === "" || isPendingValue(split.text)) {
    return (
      <>
        <code className="data-name">{split.label}</code>: <span className="unknown">falta el valor</span>
        {split.text === "" ? null : <span className="muted"> ({split.text.slice(1, -1)})</span>}
      </>
    );
  }
  return (
    <>
      <code className="data-name">{split.label}</code>: {split.text}
    </>
  );
}
