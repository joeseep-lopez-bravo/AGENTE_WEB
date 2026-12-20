import type { KnowledgeModule } from "../types.js";

export const StateTransition: KnowledgeModule = {
  id: "state-transition",
  title: "State transition testing",
  appliesWhen: "The story describes states, statuses, a lifecycle, events that change status, or actions allowed only in some states: order status, account locked/unlocked, approval flows.",
  tokensEstimate: 464,
  content: [
    "IDEA. A state model shows states and the valid transitions between them. A transition is started by an event, optionally limited by a guard, and may trigger an action: event [guard] / action. In a state table, rows are states, columns are events, and empty cells are invalid transitions.",
    "DERIVE from the story/ACs:",
    "1. List the states the text names and the events that move between them; add no states of your own.",
    "2. Write each valid transition (from-state, event [guard], to-state, action). Each is one coverage item (kind: transition), cited to its AC.",
    "3. Write the invalid transitions the story implies (an event that must be rejected in a state, e.g. 'cancel a shipped order'). Each is one item (kind: negative).",
    "COVERAGE criteria, weakest to strongest:",
    "- All states: states visited / total states. Reachable without exercising every transition.",
    "- Valid transitions (0-switch): valid transitions exercised / total valid transitions. The usual default; implies all-states.",
    "- All transitions: valid plus attempted invalid / total. For safety or mission-critical rules.",
    "MINIMUM CASES. At least one case per valid transition, plus one per implied invalid transition; exercise only ONE invalid transition per case so a defect cannot mask another. Practice (not from the syllabus): in this pipeline, one case per item: a precondition puts the system in the starting state and one event triggers the transition.",
    "RECORD: technique `state_transition`; techniqueRationale names the transition ('Pending -> Approved on approve'). Valid = positive; invalid = negative. Expected result: final state plus any action (message, stored change).",
    "MISTAKES TO AVOID:",
    "- Stopping at all-states coverage and skipping transitions.",
    "- Several invalid transitions in one case.",
    "- Inventing states, guards or invalid transitions the story neither states nor implies; ask instead.",
  ].join("\n"),
  sources: ["4.1", "4.2.4"],
};
