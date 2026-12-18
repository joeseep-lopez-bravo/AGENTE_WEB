import { useEffect, useRef, type ReactNode } from "react";

interface FocusHeadingProps {
  readonly testId: string;
  readonly id?: string;
  readonly children: ReactNode;
  /** When false the heading does not take focus on mount (first page load). */
  readonly focusOnMount?: boolean;
}

/** Level-2 heading that receives focus on mount so each state change is announced and keyboard users land on it. */
export function FocusHeading({ testId, id, children, focusOnMount = true }: FocusHeadingProps) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focusOnMount) {
      ref.current?.focus();
    }
  }, [focusOnMount]);
  return (
    <h2 ref={ref} id={id} tabIndex={-1} className="screen-heading" data-test-id={testId}>
      {children}
    </h2>
  );
}
