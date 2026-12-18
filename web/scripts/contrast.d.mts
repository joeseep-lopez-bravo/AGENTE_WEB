export interface ContrastRow {
  readonly label: string;
  readonly fg: string;
  readonly fgHex: string;
  readonly bg: string;
  readonly bgHex: string;
  readonly ratio: number;
  readonly min: number;
  readonly kind: "text" | "ui" | "decor";
  readonly pass: boolean;
}

export function buildReport(css: string): { readonly default: ContrastRow[]; readonly more: ContrastRow[] };
export function failures(report: { readonly default: ContrastRow[]; readonly more: ContrastRow[] }): ContrastRow[];
export function parseTokens(css: string): { readonly defaults: Map<string, string>; readonly more: Map<string, string> };
export function ratio(a: { r: number; g: number; b: number; a: number }, b: { r: number; g: number; b: number; a: number }): number;
export function markdownReport(report: { readonly default: ContrastRow[]; readonly more: ContrastRow[] }): string;
export function spliceDoc(doc: string, report: { readonly default: ContrastRow[]; readonly more: ContrastRow[] }): string | null;
export const DOC_START: string;
export const DOC_END: string;
