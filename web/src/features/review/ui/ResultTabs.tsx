import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode } from "react";

export interface TabDefinition<Id extends string> {
  readonly id: Id;
  readonly label: string;
  /** Short text next to the label, for example `5` or `2 sin prueba`. */
  readonly count: string | null;
  readonly panel: ReactNode;
}

interface ResultTabsProps<Id extends string> {
  readonly tabs: readonly TabDefinition<Id>[];
  readonly active: Id;
  readonly onChange: (id: Id) => void;
  /** Moves focus to a tab when the token changes: used by links that jump to another view. */
  readonly focusRequest?: { readonly id: Id; readonly token: number } | null;
}

/**
 * WAI-ARIA tabs: `tablist`, `tab`, `tabpanel`, roving tabindex, arrow keys, Home and End.
 * Activation is automatic. Every panel stays mounted (the inactive ones are hidden), so the state
 * of a view (filters, expanded rows, select mode) survives a change of tab.
 */
export function ResultTabs<Id extends string>({ tabs, active, onChange, focusRequest = null }: ResultTabsProps<Id>) {
  const uid = useId();
  const tabRefs = useRef(new Map<Id, HTMLButtonElement>());

  useEffect(() => {
    if (focusRequest !== null) {
      tabRefs.current.get(focusRequest.id)?.focus();
    }
    // Only a new request moves focus, never a re-render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusRequest?.token]);

  const move = (target: Id) => {
    onChange(target);
    tabRefs.current.get(target)?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = tabs.findIndex((tab) => tab.id === active);
    let target: number | null = null;
    switch (event.key) {
      case "ArrowRight":
        target = (index + 1) % tabs.length;
        break;
      case "ArrowLeft":
        target = (index - 1 + tabs.length) % tabs.length;
        break;
      case "Home":
        target = 0;
        break;
      case "End":
        target = tabs.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    const next = tabs[target];
    if (next !== undefined) {
      move(next.id);
    }
  };

  return (
    <div className="tabs">
      <div role="tablist" aria-label="Vistas del resultado" className="tablist" onKeyDown={onKeyDown}>
        {tabs.map((tab) => {
          const selected = tab.id === active;
          return (
            <button
              key={tab.id}
              ref={(element) => {
                if (element === null) {
                  tabRefs.current.delete(tab.id);
                } else {
                  tabRefs.current.set(tab.id, element);
                }
              }}
              type="button"
              role="tab"
              id={`${uid}-tab-${tab.id}`}
              className={selected ? "tab tab-selected" : "tab"}
              aria-selected={selected}
              aria-controls={`${uid}-panel-${tab.id}`}
              tabIndex={selected ? 0 : -1}
              data-test-id={`tab-${tab.id}`}
              onClick={() => onChange(tab.id)}
            >
              {tab.label}
              {tab.count === null ? null : <span className="tab-count"> {tab.count}</span>}
            </button>
          );
        })}
      </div>
      {tabs.map((tab) => (
        <div
          key={tab.id}
          role="tabpanel"
          id={`${uid}-panel-${tab.id}`}
          aria-labelledby={`${uid}-tab-${tab.id}`}
          hidden={tab.id !== active}
          className="tabpanel"
          data-test-id={`tabpanel-${tab.id}`}
        >
          {tab.panel}
        </div>
      ))}
    </div>
  );
}
