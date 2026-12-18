import type { CompletedResponse, Finding, ReviewRequest } from "@contract";
import { ASSESSMENT_MEANING, PROPOSAL_NOTICE, formatSourceRef } from "./labels";
import { locateQuote, splitAroundMatch, type HighlightSegments } from "./quoteMatcher";
import type { ReviewProgress } from "./reviewState";

/** Pure helpers for the result header and the list rows. The UI only renders what they return. */

type Assessment = CompletedResponse["assessment"];

export interface Verdict {
  readonly assessment: Assessment;
  /** Short, plain-language headline. */
  readonly label: string;
  /** One sentence that explains the headline. */
  readonly explanation: string;
  /** Marks the headline's tone. The UI must still show the label, never color alone. */
  readonly tone: "positive" | "warning" | "negative";
  /** Always shown with the verdict: the result is a proposal (W-09). */
  readonly proposalNotice: string;
}

const VERDICT_LABEL: Readonly<Record<Assessment, string>> = {
  ready: "Listo para probar",
  needs_changes: "Necesita ajustes antes de probar",
  not_testable: "No se puede probar todavía",
};

const VERDICT_TONE: Readonly<Record<Assessment, Verdict["tone"]>> = {
  ready: "positive",
  needs_changes: "warning",
  not_testable: "negative",
};

export function buildVerdict(assessment: Assessment): Verdict {
  return {
    assessment,
    label: VERDICT_LABEL[assessment],
    explanation: ASSESSMENT_MEANING[assessment],
    tone: VERDICT_TONE[assessment],
    proposalNotice: PROPOSAL_NOTICE,
  };
}

const SEVERITY_ORDER: Readonly<Record<Finding["severity"], number>> = {
  blocker: 0,
  major: 1,
  minor: 2,
};

/** Blocking first, then major, then minor. Findings of the same severity keep their original order. */
export function sortFindingsBySeverity(findings: readonly Finding[]): Finding[] {
  return [...findings].sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
}

/** The "N de M revisados" line (W-16). */
export function formatReviewProgress(progress: ReviewProgress): string {
  return progress.total === 0
    ? "No hay elementos para revisar"
    : `${progress.decided} de ${progress.total} revisados`;
}

export const FINDING_STATEMENT_MAX_LENGTH = 110;

/**
 * The text of a finding row (W-10). The contract has no short field, so it is the
 * explanation (the statement of the problem) on one line, cut at a word boundary
 * and marked with an ellipsis when it is longer than `maxLength`.
 */
export function findingStatement(
  finding: Pick<Finding, "explanation">,
  maxLength: number = FINDING_STATEMENT_MAX_LENGTH,
): string {
  const text = finding.explanation.replace(/\s+/g, " ").trim();
  if (text.length <= maxLength) {
    return text;
  }
  const room = text.slice(0, Math.max(1, maxLength - 1));
  const lastSpace = room.lastIndexOf(" ");
  const cut = lastSpace > 0 ? room.slice(0, lastSpace) : room;
  return `${cut.trimEnd()}…`;
}

export const QUOTE_CONTEXT_CHARS = 160;

export type QuoteContext =
  | {
      readonly status: "found";
      readonly sourceLabel: string;
      /** Render each part as a text node; wrap `match` in `<mark>`. */
      readonly segments: HighlightSegments;
      /** The excerpt does not start at the beginning of the source. */
      readonly leadingEllipsis: boolean;
      readonly trailingEllipsis: boolean;
    }
  | {
      readonly status: "quote_not_found";
      readonly sourceLabel: string;
      /** Beginning of the source, so the user still sees where to look. */
      readonly excerpt: string;
      readonly truncated: boolean;
      readonly message: string;
    }
  | {
      readonly status: "source_missing";
      readonly sourceLabel: string;
      readonly message: string;
    };

function startOfWindow(text: string, from: number, matchStart: number): number {
  if (from <= 0) {
    return 0;
  }
  const space = text.slice(from, matchStart).search(/\s/);
  return space === -1 ? from : from + space + 1;
}

function endOfWindow(text: string, matchEnd: number, to: number): number {
  if (to >= text.length) {
    return text.length;
  }
  const space = text.slice(matchEnd, to).search(/\s\S*$/);
  return space === -1 ? to : matchEnd + space;
}

/**
 * The part of the submitted text that a finding's quote comes from, ready to show
 * with the quote highlighted (AC-W6). A long source is cut to `contextChars`
 * characters on each side of the quote, at word boundaries. Matching is the
 * tolerant one of `locateQuote`.
 */
export function buildQuoteContext(
  request: ReviewRequest,
  finding: Pick<Finding, "id" | "sourceRef" | "quote">,
  options: { readonly contextChars?: number } = {},
): QuoteContext {
  const contextChars = options.contextChars ?? QUOTE_CONTEXT_CHARS;
  const sourceLabel = formatSourceRef(finding.sourceRef);
  const { sourceText, match } = locateQuote(request, finding.sourceRef, finding.quote);

  if (sourceText === null) {
    return {
      status: "source_missing",
      sourceLabel,
      message: `No se pudo ubicar la cita de ${finding.id}: la fuente indicada (${sourceLabel}) no existe en el texto enviado.`,
    };
  }

  if (match === null) {
    const limit = contextChars * 2;
    const truncated = sourceText.length > limit;
    let excerpt = sourceText;
    if (truncated) {
      const head = sourceText.slice(0, limit);
      const lastSpace = head.lastIndexOf(" ");
      excerpt = (lastSpace > 0 ? head.slice(0, lastSpace) : head).trimEnd();
    }
    return {
      status: "quote_not_found",
      sourceLabel,
      excerpt,
      truncated,
      message: `No se pudo ubicar la cita de ${finding.id} en el texto enviado (${sourceLabel}); no se resalta nada.`,
    };
  }

  const start = startOfWindow(sourceText, match.start - contextChars, match.start);
  const end = endOfWindow(sourceText, match.end, match.end + contextChars);
  const excerpt = sourceText.slice(start, end);
  return {
    status: "found",
    sourceLabel,
    segments: splitAroundMatch(excerpt, { start: match.start - start, end: match.end - start }),
    leadingEllipsis: start > 0,
    trailingEllipsis: end < sourceText.length,
  };
}
