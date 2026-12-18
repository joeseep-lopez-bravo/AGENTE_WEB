import type { EventEmitter } from "node:events";

export interface ClientConnection extends EventEmitter {
  readonly writableFinished: boolean;
  readonly destroyed: boolean;
  readonly socket?: { readonly destroyed: boolean } | null;
}

/**
 * Aborts the review when the client leaves before the response finished, so a paid ICA call is not left
 * running for nobody. Returns a function that removes the listener.
 *
 * 'close' fires once and only to listeners that already exist. A client that left before this point
 * (for example right after sending the body) would never be noticed, so that case is checked directly.
 */
export function abortWhenClientLeaves(raw: ClientConnection, controller: AbortController): () => void {
  const onClose = () => {
    if (!raw.writableFinished) controller.abort();
  };
  raw.once("close", onClose);
  if (raw.destroyed || raw.socket?.destroyed === true) controller.abort();
  return () => {
    raw.off("close", onClose);
  };
}
