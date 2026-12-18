import { useEffect, useRef } from "react";
import { CONNECTION_LOST_MESSAGE, describeCaseFinished, describeRunFinished, type RunState } from "../index";

const FINISHED_CASE = new Set(["passed", "failed", "blocked"]);

/**
 * Tells a screen reader how a run goes (AC-X11, X-22), politely and in one sentence per change: the run starting,
 * each case that finished (those that finish in the same second are said together), the connection lost, and the
 * end of the run. It lives in the app shell, so it keeps working while another tab or screen is shown.
 */
export function useRunAnnouncements(state: RunState, announce: (message: string) => void): void {
  const said = useRef({ runId: null as string | null, cases: new Set<string>(), connection: "ok", finished: false });

  useEffect(() => {
    const view = state.view;
    const memory = said.current;
    if (view === null || view.runId === null) {
      said.current = { runId: null, cases: new Set(), connection: "ok", finished: false };
      return;
    }
    const messages: string[] = [];
    if (memory.runId !== view.runId) {
      said.current = { runId: view.runId, cases: new Set(), connection: "ok", finished: false };
      messages.push("Ejecución iniciada. Se avisará cada vez que termine un caso.");
    }
    const current = said.current;

    for (const item of view.run?.progress.cases ?? []) {
      if (FINISHED_CASE.has(item.status) && !current.cases.has(item.caseId)) {
        current.cases.add(item.caseId);
        messages.push(describeCaseFinished(item));
      }
    }
    if (view.connection !== current.connection) {
      current.connection = view.connection;
      if (view.connection === "lost") {
        messages.push(CONNECTION_LOST_MESSAGE);
      }
    }
    if (state.phase === "finished" && !current.finished) {
      current.finished = true;
      messages.push(view.run === null ? "La ejecución terminó." : describeRunFinished(view.run));
    }
    if (messages.length > 0) {
      announce(messages.join(" "));
    }
  }, [state, announce]);
}
