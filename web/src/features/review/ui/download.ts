import type { Clock } from "../index";

const REVOKE_DELAY_MS = 1000;

/** Saves text as a file with no server: Blob, object URL and a temporary anchor. */
export function downloadTextFile(fileName: string, content: string, mimeType: string, clock: Clock): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  anchor.rel = "noopener";
  anchor.hidden = true;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  clock.setTimeout(() => URL.revokeObjectURL(url), REVOKE_DELAY_MS);
}
