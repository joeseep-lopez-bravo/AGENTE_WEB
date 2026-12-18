import { useMemo } from "react";
import type { Finding, ReviewRequest, SourceRef } from "@contract";
import { buildQuoteContext, locateQuote, splitAroundMatch } from "../index";

type QuotedFinding = Pick<Finding, "id" | "sourceRef" | "quote">;

interface SourceBlock {
  readonly key: string;
  readonly label: string;
  readonly text: string;
  readonly ref: SourceRef;
}

function sameRef(a: SourceRef, b: SourceRef): boolean {
  return a.kind === b.kind && (a.kind !== "acceptance_criterion" || a.id === b.id);
}

/**
 * The part of the submitted text the quote comes from, with the quote in a `<mark>` (AC-W6).
 * The mark is bold and underlined, so it never relies on color. A quote that cannot be
 * found is said in words and nothing is highlighted. Everything is rendered as text nodes.
 */
export function QuoteExcerpt({ request, finding, testId }: { readonly request: ReviewRequest; readonly finding: QuotedFinding; readonly testId: string }) {
  const context = useMemo(() => buildQuoteContext(request, finding), [request, finding]);
  if (context.status === "found") {
    const { before, match, after } = context.segments;
    return (
      <div className="excerpt" data-test-id={`${testId}-excerpt`}>
        <p className="excerpt-caption">Texto de {context.sourceLabel}, con la cita marcada:</p>
        <p className="preline excerpt-text">
          {context.leadingEllipsis ? "… " : ""}
          {before}
          <mark data-test-id={`${testId}-quote-highlight`}>{match}</mark>
          {after}
          {context.trailingEllipsis ? " …" : ""}
        </p>
      </div>
    );
  }
  return (
    <div className="excerpt" data-test-id={`${testId}-excerpt`}>
      <p className="excerpt-missing" data-test-id={`${testId}-quote-missing`}>
        {context.message}
      </p>
      {context.status === "quote_not_found" ? (
        <p className="preline excerpt-text">
          {context.excerpt}
          {context.truncated ? " …" : ""}
        </p>
      ) : null}
    </div>
  );
}

/** The full submitted text (story, criteria, context). The quote of `finding` is marked where it is found. */
export function SubmittedText({ request, finding, testId }: { readonly request: ReviewRequest; readonly finding?: QuotedFinding; readonly testId: string }) {
  const blocks = useMemo<SourceBlock[]>(
    () => [
      { key: "story", label: "Historia", text: request.story, ref: { kind: "story" } },
      ...request.acceptanceCriteria.map((criterion): SourceBlock => ({
        key: criterion.id,
        label: criterion.id,
        text: criterion.text,
        ref: { kind: "acceptance_criterion", id: criterion.id },
      })),
      ...(request.context === undefined || request.context.length === 0
        ? []
        : [{ key: "context", label: "Contexto", text: request.context, ref: { kind: "context" } } satisfies SourceBlock]),
    ],
    [request],
  );
  const location = useMemo(
    () => (finding === undefined ? null : locateQuote(request, finding.sourceRef, finding.quote)),
    [request, finding],
  );

  return (
    <div className="submitted-text" data-test-id={`${testId}-text`}>
      {blocks.map((block) => {
        const match = finding !== undefined && location?.match != null && sameRef(block.ref, finding.sourceRef) ? location.match : null;
        const parts = match === null ? null : splitAroundMatch(block.text, match);
        return (
          <div key={block.key} className="source-block" data-test-id={`${testId}-source-${block.key.toLowerCase()}`}>
            <p className="source-label">{block.label}</p>
            <p className="preline">
              {parts === null ? (
                block.text
              ) : (
                <>
                  {parts.before}
                  <mark data-test-id={`${testId}-text-highlight`}>{parts.match}</mark>
                  {parts.after}
                </>
              )}
            </p>
          </div>
        );
      })}
    </div>
  );
}
