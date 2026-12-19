import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode } from "react";
import { motion } from "motion/react";
import { Activity, AlertTriangle, ClipboardCheck, HelpCircle, Layers, Sparkles } from "lucide-react";

export interface TabDefinition<Id extends string> {
  readonly id: Id;
  readonly label: string;
  readonly count: string | null;
  readonly panel: ReactNode;
}

interface ResultTabsProps<Id extends string> {
  readonly tabs: readonly TabDefinition<Id>[];
  readonly active: Id;
  readonly onChange: (id: Id) => void;
  readonly focusRequest?: { readonly id: Id; readonly token: number } | null;
}

function tabIcon(id: string): ReactNode {
  switch (id) {
    case "problems":
      return <AlertTriangle size={15} aria-hidden="true" />;
    case "questions":
      return <HelpCircle size={15} aria-hidden="true" />;
    case "improved":
      return <Sparkles size={15} aria-hidden="true" />;
    case "test-cases":
      return <ClipboardCheck size={15} aria-hidden="true" />;
    case "coverage":
      return <Layers size={15} aria-hidden="true" />;
    case "execution":
      return <Activity size={15} aria-hidden="true" />;
    default:
      return null;
  }
}

export function ResultTabs<Id extends string>({ tabs, active, onChange, focusRequest = null }: ResultTabsProps<Id>) {
  const uid = useId();
  const tabRefs = useRef(new Map<Id, HTMLButtonElement>());

  useEffect(() => {
    if (focusRequest !== null) {
      tabRefs.current.get(focusRequest.id)?.focus();
    }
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
              {selected ? (
                <motion.span
                  layoutId={`${uid}-active-tab-pill`}
                  className="tab-pill-bg"
                  aria-hidden="true"
                  transition={{ type: "spring", stiffness: 460, damping: 35 }}
                />
              ) : null}
              <span className="tab-inner">
                {tabIcon(tab.id)}
                <span>{tab.label}</span>
                {tab.count === null ? null : <span className="tab-count"> {tab.count}</span>}
              </span>
            </button>
          );
        })}
      </div>
      {tabs.map((tab) => {
        const isActive = tab.id === active;
        return (
          <div
            key={tab.id}
            role="tabpanel"
            id={`${uid}-panel-${tab.id}`}
            aria-labelledby={`${uid}-tab-${tab.id}`}
            hidden={!isActive}
            className={isActive ? "tabpanel tabpanel-active" : "tabpanel"}
            data-test-id={`tabpanel-${tab.id}`}
          >
            {tab.panel}
          </div>
        );
      })}
    </div>
  );
}