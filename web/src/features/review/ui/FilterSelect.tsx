import { useId } from "react";

interface FilterSelectProps<T extends string> {
  readonly testId: string;
  readonly label: string;
  readonly value: T | "all";
  readonly options: readonly { readonly value: T; readonly label: string }[];
  readonly onChange: (value: T | "all") => void;
}

export function FilterSelect<T extends string>({ testId, label, value, options, onChange }: FilterSelectProps<T>) {
  const id = useId();
  return (
    <div className="filter">
      <label htmlFor={id}>{label}</label>
      <select
        id={id}
        value={value}
        data-test-id={testId}
        onChange={(event) => onChange(event.currentTarget.value as T | "all")}
      >
        <option value="all">Todos</option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
}

export function optionsFromLabels<T extends string>(labels: Readonly<Record<T, string>>): { value: T; label: string }[] {
  return (Object.keys(labels) as T[]).map((value) => ({ value, label: labels[value] }));
}
