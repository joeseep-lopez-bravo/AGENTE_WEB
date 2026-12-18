import { vi } from "vitest";

export interface DownloadCapture {
  readonly blobs: Blob[];
  readonly downloads: string[];
}

/** Replaces the browser download plumbing so a test can read what was exported. Restore with `vi.restoreAllMocks()`. */
export function captureDownloads(): DownloadCapture {
  const capture: DownloadCapture = { blobs: [], downloads: [] };
  URL.createObjectURL = vi.fn((blob: Blob | MediaSource) => {
    capture.blobs.push(blob as Blob);
    return `blob:test-${capture.blobs.length}`;
  });
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function click(this: HTMLAnchorElement) {
    capture.downloads.push(this.download);
  });
  return capture;
}

/** Fires `beforeunload` and tells whether the page asked the browser to warn. */
export function beforeUnloadWarns(): boolean {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}
