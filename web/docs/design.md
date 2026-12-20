# QA Agent web app: design (phase 3)

Requirements: `docs/features/qa-agent-web-app/requirements.md` (W-01..W-36, AC-W1..AC-W16).
Stage 1 delivered the domain, application, adapters, fixtures, tooling and tests. Stage 2 built the screens in `ui/` on top of the API below. The result redesign (tabs Problemas, Preguntas, Casos de prueba, Cobertura; questions, answers and rounds) added the domain and application API below first (phase A) and then rebuilt the UI on top of it (phase B, see "UI"). The review-improve-verify chain with a closure gate (`docs/features/qa-agent-chain`, CH-11..CH-19, CH-25..CH-29) did the same in two phases: the chain's domain, application and adapters (phase A), then its screens (phase B). "Chain" below describes the whole of it; it supersedes the web spec where they conflict.

## Tooling

| Item | Choice |
| --- | --- |
| Stack | React 19, TypeScript 7 (strict, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`), Vite 8, Vitest 5 (jsdom), Testing Library, vitest-axe |
| Contract sharing | Alias `@contract` -> `../agent/src/contract/index.ts` in `tsconfig.json` (`paths`) and `vite.config.ts` (`resolve.alias`). `zod` is aliased to `web/node_modules/zod` so one zod copy is loaded. Nothing is copied or re-declared. |
| Scripts | `dev`, `build` (`tsc --noEmit && vite build`), `typecheck`, `test` (`vitest run`), `test:watch` |
| Tests | Colocated `*.test.ts(x)` under `src`; setup in `vitest.setup.ts` (jest-dom, axe matchers, cleanup) |

## Folder structure

```
web/src
  main.tsx, App.tsx, styles.css     entry; App is the composition root (injectable service, clock, delay, scenario)
  zodConfig.ts, devFlags.ts, devFixtures.ts   CSP-safe zod, the `?escenarios` rule, dev-only fixture factory
  features/review
    index.ts                        public API for the UI (barrel)
    domain/                         pure, no React, no I/O
      input.ts                      limits, draft, validation, request builder, import
      quoteMatcher.ts               tolerant quote search, source lookup
      reviewState.ts                per-item decisions, counts, filters, bulk, edits
      traceability.ts               criterion -> cases -> gaps
      export.ts                     Markdown and JSON builders, escaping
      labels.ts                     Spanish labels for contract enums
      testCaseText.ts               plain-text rendering of one test case (clipboard, W-22)
      questions.ts                  question list (one item per question), answer and assumption state, limits
      clarifications.ts             pending-questions message (W-32), clarified request for the next round (W-33, W-36)
      rounds.ts                     header counts and round comparison (W-09, W-35)
      resultSummary.ts              verdict, severity order, progress line, finding statement, quote excerpt
    application/
      ports.ts                      ReviewService, Clock
      executeReview.ts              call + validate against the contract -> ReviewOutcome
      session.ts                    state machine (reducer), constants
      sessionController.ts          store that runs the reducer and its effects
    adapters/
      scenarios.ts                  scenario registry + active-scenario store (developer-only)
      fixtureReviewService.ts       ReviewService backed by fixtures (developer-only)
      restReviewService.ts          ReviewService backed by POST /api/review (the product)
      systemClock.ts                real Clock
    ui/                             React components (see "UI" below)
  fixtures/                         stories.ts (EXAMPLE_STORIES, used by the product) and responses.ts (RESPONSE_FIXTURES, developer-only)
  shared/format.ts                  formatElapsed
  test/                             fakeClock, builders, architecture test
```

Dependency rule: `domain` imports only `@contract`; `application` imports `domain` and its own ports; `adapters` import the ports (only `application/ports`); `ui` imports the feature barrel. Enforced by `src/test/architecture.test.ts`.

## Domain API (names for the UI)

- Input: `INPUT_LIMITS`, `emptyDraft()`, `addCriterion(draft, text?)`, `updateCriterion(draft, key, text)`, `removeCriterion(draft, key)`, `criterionIdAt(index)`, `validateDraft(draft): InputError[]`, `isDraftValid`, `draftToRequest(draft): { ok: true; request } | { ok: false; errors }`, `requestToDraft(request)`, `importRequestJson(text): { ok: true; draft } | { ok: false; message }`. Criterion ids (`AC-n`) derive from position, so they renumber after a removal; `key` is the stable React key.
- Quote matcher: `findQuote(source, quote): { start; end } | null` (offsets into the ORIGINAL text; case, whitespace and quote-character insensitive), `locateQuote(request, sourceRef, quote): { sourceText; match }`, `resolveSourceText`, `splitAroundMatch(text, match): { before; match; after }` (render as text nodes, never HTML).
- Questions (`questions.ts`): `buildQuestionItems(response): readonly QuestionItem[]` (memoized per response object), `findQuestionForFinding(items, findingId)`, `questionStatus(review): "pending" | "answered" | "not_applicable"`, `validateAnswer(text)`, `ANSWER_MAX_LENGTH` (1000). `QuestionItem = { id; text; sourceRef; findingId: string | null; listedByAgent; origin: "agent_list" | "finding_question" | "finding_without_question" }`. See "Questions and rounds" below for how the list is built.
- Review state: `createReviewState(response)`, `setDecision`, `setComment`, `applyBulkDecision(state, kind, ids, decision)` (empty selection returns the same state), `countDecisions(state, kind)`, `filterFindings`, `filterTestCases` (`NO_FINDING_FILTER`, `NO_TEST_CASE_FILTER`), `previewTestCaseEdit`, `editTestCase`, `revertTestCaseEdit`, `effectiveTestCase`, `isEdited`, `applyReviewAction(state, response, action)` with `ReviewAction`. `kind` is `"finding" | "testCase"`; decision is `"pending" | "approved" | "rejected"`. `ReviewState` also holds `questions` (keyed by `QuestionItem.id`, value `{ answer, notApplicable }`) and `assumptions` (keyed by assumption id, value `{ state: "unreviewed" | "confirmed" | "incorrect", correction }`). Accessors and setters: `getQuestionReview`, `getQuestionStatus`, `setQuestionAnswer(state, id, text)` (refuses text over 1000 characters and unknown ids), `setQuestionNotApplicable(state, id, boolean)`, `getAssumptionReview`, `setAssumptionState`, `setAssumptionCorrection`, `countQuestions(state): { pending; answered; notApplicable; total }`, `countAssumptions(state): { unreviewed; confirmed; incorrect; total }`. New `ReviewAction`s: `set_answer {id, answer}`, `set_question_not_applicable {id, notApplicable}`, `set_assumption_state {id, state}`, `set_assumption_correction {id, correction}`. Progress and warnings: `reviewProgress(state): { decided; total }` (findings and test cases only; answers do not count), `hasReviewDecisions(state)` (approvals, rejections, comments, edits). Every setter returns the very same state for a no-op, and only the touched record changes identity.
- Clarifications (`clarifications.ts`): `buildPendingQuestionsMessage(request, response, review): { ok: true; text; count } | { ok: false; reason: "no_pending"; message }` and `buildClarifiedRequest(request, response, review): { ok: true; request; clarificationsBlock; answeredCount; assumptionCount } | { ok: false; reason: "no_answers" | "request_invalid"; message } | { ok: false; reason: "context_too_long"; excess; message }`. `ok: false` is what the UI uses to disable or refuse the action.
- Rounds (`rounds.ts`): `summarizeCounts(request, response, traceability?): RoundCounts` (`problems`, `questions`, `testCases`, `criteriaWithoutTest`), `compareRounds(previous, current): { problems; questions; testCases; criteriaWithoutTest: { previous; current; delta }; changed }`. Convergence (CH-36, CH-38): `collectAskedQuestions(previous, analysis)`, `withRoundContext(request, round, askedQuestions)`, `reviewAgainLabel(nextRound)`, `describeConvergenceWarning(nextRound)`.
- Result summary (`resultSummary.ts`): `buildVerdict(assessment): { label; explanation; tone; proposalNotice }`, `sortFindingsBySeverity(findings)` (blocker, major, minor; stable), `formatReviewProgress(progress)` ("N de M revisados"), `findingStatement(finding, maxLength = 110)` (the short text of a finding row), `buildQuoteContext(request, finding, { contextChars = 160 })` (excerpt of the source with the quote split into `before`/`match`/`after`; `status` is `found`, `quote_not_found` or `source_missing`).
- Traceability: `buildTraceability(request, response, testCases?): { rows; unlinkedTestCaseIds; unlinkedGaps; flaggedCount }` (`unlinkedGaps`: declared gaps whose source is not a row, for example the context, so the Cobertura view loses none). Row: `key`, `label`, `text`, `testCaseIds`, `gapReasons`, `status` (`covered | gap_declared | uncovered`), `flagged`. Every criterion without cases is flagged; the story row is flagged only when the request has no criteria.
- Export: `buildMarkdownExport(input)`, `buildJsonExport(input)`, `buildExportDocument(input)`, `exportFileName(format, scope, date)`, `escapeMarkdown`, with `ExportInput = { request, response, review, reviewerName, exportedAt: Date, scope: "full" | "approved_test_cases", round?: number }`. The full scope also exports every question with its `status`, `answer`, `sourceRef` and `findingId` (`questions`), the confirmation of each assumption (`assumptions[].review`) and their counts; the header carries `round` and the Markdown names the round only when it is above 1. The approved-only scope exports approved cases and the assumptions they use, with their confirmation (no findings, questions or gaps). The progress statement still follows findings and test cases only. Edited cases export their edited version; JSON also carries the original.
- Labels: `DECISION_LABEL`, `ASSESSMENT_LABEL`, `ASSESSMENT_MEANING`, `SEVERITY_LABEL`, `CATEGORY_LABEL`, `TECHNIQUE_LABEL`, `TEST_TYPE_LABEL`, `PRIORITY_LABEL`, `BLOCKED_REASON_LABEL`, `ERROR_CODE_LABEL`, `formatSourceRef`, plus `VIEW_LABEL` (Problemas, Preguntas, Casos de prueba, Cobertura), `COUNT_LABEL`, `ACTION_LABEL` (Deshacer, Sin prueba), `QUESTION_STATUS_LABEL` (Pendiente, Respondida, No aplica), `ASSUMPTION_STATE_LABEL` (Sin revisar, Confirmado, Incorrecto), `PROPOSAL_NOTICE`. `buildVerdict` has its own plain-language headlines ("Listo para probar", "Necesita ajustes antes de probar", "No se puede probar todavía"); `ASSESSMENT_LABEL` keeps the older wording used by the Markdown export.

## Application

Port (the only way to reach the agent, W-28):

```ts
interface ReviewService {
  review(request: ReviewRequest, options: { signal: AbortSignal }): Promise<unknown>;
}
```

`executeReview(service, request, { signal }): Promise<ReviewOutcome>` validates the raw body with `ReviewResponseSchema`:

| Outcome | When |
| --- | --- |
| `completed` (`response`) | valid completed response |
| `blocked` (`reason`, `requiredValidation`) | valid blocked response |
| `failed` (`error`) | valid failed response, or the service threw (`service_unreachable`, retryable) |
| `invalid` (`error`, `issues`) | the body does not conform: `invalid_response`, not retryable, nothing of the body is kept |
| `cancelled` | the signal aborted |

Session state machine (`sessionReducer(state, action)`), phases `input | processing | completed | blocked | failed`. The `draft` is kept in every phase; `runId` increases on every submit, retry, cancel, back and new review, and results with an older `runId` are ignored.

| Action | Effect |
| --- | --- |
| `draft_changed {draft}` | input only |
| `submit {now}` | input -> processing if valid, otherwise `showErrors = true`; ignored while processing |
| `retry {now}` | failed (retryable only) -> processing with the same request (and the same round) |
| `start_next_round {request, now}` | completed -> processing as round + 1; the request is validated like a submit and ignored when invalid (W-33) |
| `cancel` | processing -> input, draft intact (first review); processing -> the previous result, untouched (a later round) |
| `timeout {runId}` | processing -> failed (`timeout`, retryable) |
| `outcome_received {runId, outcome}` | processing -> completed / blocked / failed |
| `back_to_input` | failed or blocked -> input (first review); -> the previous result (a later round) |
| `review {action}` | completed only; bumps `revision` (decisions, comments, edits, answers, assumption marks) |
| `mark_exported` | completed: `exportedRevision = revision` |
| `new_review` | anything -> empty input, round 1 |

Every state carries `round` (1 for the first review) and `previousCounts` (`RoundCounts` of the previous round, `null` in round 1). `processing`, `failed` and `blocked` also carry `resumeTo: CompletedState | null`: the result a later round started from, `null` for a first review. When the round completes, the new `completed` state starts with a fresh `ReviewState`, `revision = 0`, and the round and previous counts; `resumeTo` is dropped.

Helpers: `hasUnexportedWork(state)` (drives the leave/reload warning; while a later round runs or has failed it reports the previous result, because cancel brings it back), `hasDecisionsAtRisk(state)` (W-34: unexported approvals, rejections, comments or edits that review again would lose; answers alone are not at risk because they travel into the next request), `elapsedMs(state, now)`, `MAX_WAIT_MS` (7 min), `EXPECTED_WAIT_SECONDS` (30 to 70).

`createSessionController({ service, clock, maxWaitMs?, initialState? })` runs the reducer and the effects (service call, hard-stop timer, abort). Bind with `useSyncExternalStore(c.subscribe, c.getState)`; use `c.dispatch(action)`, `c.submit()`, `c.retry()`, `c.cancel()`, `c.startNextRound(request)`, `c.newReview()`, `c.markExported()`, `c.dispose()`. The elapsed counter is a UI concern: `clock.setInterval` + `elapsedMs` + `formatElapsed`.

`Clock { now, setTimeout, clearTimeout, setInterval, clearInterval }` is injected everywhere time matters; tests use `src/test/fakeClock.ts`.

## Questions and rounds

**What a question is.** The contract states questions twice: a finding has an optional `question` (required for `ambiguity`), and the response has a `questions` list (`Q-nnn`, text, source). They largely overlap, so the app builds one list, `buildQuestionItems`, and never shows the same question twice (W-11, AC-W13).

- A finding's question and a listed question are the same item when they have the same source and either identical text (ignoring case and whitespace) or overlapping wording: at least two shared significant words (four letters or more, accent-free, without common question words) and an overlap of at least 0.3 of the shorter question. Each listed question and each finding is used once, best matches first. Real outputs shorten the finding's question in the list, so exact comparison alone would show duplicates.
- A merged item keeps the listed id (`Q-nnn`), the finding's own wording (the fuller one) and `findingId`, so the UI shows the same item inside the finding and in the Questions view. A finding question that no listed question matches becomes its own item with the id `Q-F-nnn` (from the finding id, which cannot collide with a contract `Q-nnn`). A listed question without a finding has `findingId: null`.
- Order: the agent's list first, then the findings' own questions, then the problems without a question, each in finding order. Ids are stable for the life of a response, so answers key on them, and the contract ids of the questions the agent wrote never shift when a problem without a question is added.
- **Problem without a question (CH-44).** Every `blocker` or `major` finding that carries no `question` also yields an item, `origin: "finding_without_question"`, with the id `Q-F-nnn`, `findingId` set, the finding's full explanation as `text` (trimmed; the UI shows it as a paragraph and the copy and clarification texts collapse it to one line) and the finding's `sourceRef`. A `minor` finding never gets one (CH-35). It is a question everywhere: it starts Pendiente, takes an answer (the person's decision, at most 1000 characters) or "No aplica", counts in the tab, the header and the pending counters, travels to the improvement request as a question (`text` = the explanation, `answer` = the decision) under the next free `Q-nnn` (`buildQuestionIdMap`), appears in the clarifications block with the existing wording for answered questions, is a pending question in the closure input and links its finding through `questionId` (so "No aplica" closes the finding and verification gets `questionState` through the same link). "Copiar preguntas pendientes" prefixes it with "Problema sin pregunta F-00N:"; the Markdown export shows "Q-F-00N (Problema sin pregunta, Fuente: ..., hallazgo F-00N)" and the JSON export carries `origin`. Its explanation is not a question the agent asked, so it is not added to `askedQuestions` (CH-43). Rejecting the finding does not answer its item: like any pending question, it still has to be answered or marked "No aplica" before the story can close.
- The heuristic can be wrong in both directions (a missed merge shows a near duplicate; a false merge hides the listed wording). The finding link is always the finding's own `question`, so nothing is lost either way.

**Answers.** Status is derived: a non-blank answer is Respondida, unless the question is explicitly marked No aplica; otherwise Pendiente. The answer text is kept when No aplica is set, so the mark can be undone. The 1000 character limit is enforced in the state (a longer text is refused; the UI sets `maxLength` and can show `validateAnswer`). Answers and assumption marks live in `ReviewState`, so they take part in `revision`, `hasUnexportedWork` and the exports. Assumptions start Sin revisar; Incorrecto may carry a correction (same 1000 limit), which is ignored while the state is not Incorrecto.

**The clarifications block (W-33, W-36).** `buildClarifiedRequest` keeps title, story, criteria and language, and sets `context = original context + blank line + block` (or the block alone). The block lists the answered questions in list order, each with its source and answer, then the assumptions marked Confirmado or Incorrecto (Incorrecto with its correction, or "(no se indicó)"). No aplica questions and Sin revisar assumptions are left out. Headings follow the request language (`es` or `en`).

- Decision: at least one answered question is always required (AC-W16). Assumption marks alone, or only No aplica marks, are refused with `no_answers`; assumptions never justify a new round by themselves.
- The block is plain text. Answers are untrusted: control and direction-override characters are removed, lines are trimmed, blank lines dropped, and every line after the first of an answer is indented four spaces, which no generated line uses, so an answer cannot create a heading, an item or a fake answer. Question and assumption text from the agent is collapsed to one line. Nothing is interpreted as HTML (the app renders text nodes only).
- The result goes through `draftToRequest`, the same validation as a submit, except for the context ceiling: the form field keeps 4000 characters, but once answers are appended the context is held only to a technical ceiling (`CLARIFIED_CONTEXT_LIMIT`, 50,000 characters, far inside the 256 KB server body limit). Over that, the result is `context_too_long` with `excess` and a Spanish message that names exactly how many characters to remove. The same ceiling applies when a new round starts and when a round is built over the improved story, so a long context is never accepted in the dialog and then dropped silently.

**The pending message (W-32).** `buildPendingQuestionsMessage` is always Spanish: greeting with the story title, numbered pending questions each followed by `Fuente: ...`, and a closing line. Question and title text is collapsed to one line. With nothing pending it returns `{ ok: false, reason: "no_pending" }`.

**What a round tells the agent (CH-36, AC-C16).** Every analysis request after the first carries `round` (the session round it starts) and `askedQuestions`; the first review sends neither (a request without them behaves as round 1). This covers "Revisar de nuevo (ronda N)" (`start_next_round`) and "Revisar esta historia mejorada" (`review_improved_story`), through one function (`nextRoundRequest` in `session.ts`). `askedQuestions` is not session state: the request of a completed round already holds the questions of the rounds before it, so the next request is `collectAskedQuestions(state.request.askedQuestions, analysis of state)`. That makes the rules fall out by themselves: a cancelled or failed round never produced a completed state, so it adds nothing; a retry resends the same request; `new_review` starts again with none. The list holds every question the agent asked, both the response's `questions` and each finding's own `question`, de-duplicated only when equal after collapsing spaces and lower-casing (the same question worded differently in both places is kept twice, because the agent compares wording). Each text is cut to 500 characters, none is empty, and when there are more than 100 the most recent ones are kept (the contract limits). The context keeps its clarification blocks as before, and the improvement, verification and cases requests carry neither field (`plainStory` strips them). The request body stays far below the server limit (100 x 500 characters).

**Rounds (W-35).** `start_next_round` follows the same path as a submit (validation, `ReviewService`, run id, 7-minute stop, abort). The round increases by one and `previousCounts` stores `summarizeCounts` of the result it started from. Failure behavior, decided so no work is lost:

- Cancel while a later round runs, or `back_to_input` after it failed or was blocked, returns to the previous result exactly as it was (same review state, answers, `revision`, `exportedRevision`), with the previous round number. The draft was never changed.
- A retryable failure can be retried with the same clarified request and the same round. `resumeTo` is kept through retries.
- Only the first review goes back to the empty-of-results input form. `new_review` always resets round and counts.

## Chain: improve, verify, closure, cases

Spec: `docs/features/qa-agent-chain/requirements.md` (CH-11..CH-19, CH-25..CH-29). It supersedes the web spec where they conflict: the first review no longer shows test cases, Cobertura exists only with cases, and nothing is generated without a human act.

### The flow in one picture

```
Revisar (analysis, no cases) -> Responder (human) -> Proponer historia mejorada (human)
   improve (step 1) -> verify (step 2) -> Historia mejorada (a proposal)
   -> resolve what is open (human) -> Cerrar historia y generar casos (human) -> cases (closed)
                                  \-> Generar casos provisionales (human, any time) -> cases (provisional)
```

The agent never advances on its own past the analysis, with one exception the person can turn off (CH-48, see "Automatic generation of cases" below). Three human acts start a run: "Proponer historia mejorada" (preview first), "Cerrar historia y generar casos" (preview first; confirming calls `confirmClosure()` and then `generateCases("closed")`) and "Generar casos provisionales" (warning and preview first). `generateCases("closed")` is refused by the reducer unless the closure was confirmed and nothing changed since (`isClosureConfirmed`), so a story that is merely ready to close generates nothing when the setting is off (AC-C12).

### Port, adapters, state

**Port and adapters.** `ReviewService` has `review` (every mode), `improve(ImproveRequest)` and `verify(VerifyRequest)`. `executeReview`, `executeImprove` and `executeVerify` validate with `ReviewResponseSchema`, `ImproveResponseSchema` and `VerifyResponseSchema` and return a `StepOutcome<T>` (`completed | blocked | failed | invalid | cancelled`). The REST adapter posts to `/api/review`, `/api/improve` and `/api/verify` (`IMPROVE_ENDPOINT`, `VERIFY_ENDPOINT`) with the same transport rules. The fixture service honors `request.mode` (`fixtureChain.ts`): `analysis` gets the scenario's response without test cases, `cases` gets its cases (provisional, with `dependsOn` ids that exist in `casesInput`, when `closed` is false), and `improve`/`verify` write a plausible response from their request. Scenarios `chain-verify-failed` and `chain-blocked-answer` override one step. There is no way to make the fixture service ignore the mode: the tests that need test cases go through the chain (`generateProvisionalCases` and `runToCases` in `src/test/renderApp.tsx`) or use a service that answers a `full` response (`fullResponseService`).

**State.** `CompletedState.chain: ChainState` holds `improvement` (`improved`, `basis`, `verification: verified | unverified`), `newProblemDecisions` (by `NP-nnn`), `confirmedClosure` (a fingerprint) and `cases` (`request`, `closed`, `closedBy: "manual" | "auto"`, `analysis`, `meta`). The analysis response is never mutated; once cases arrive `state.response` is the analysis merged with them (`mergeCases`: `mode: "cases"`, the cases' own gaps, assumptions appended) and `chain.cases.analysis` keeps the original (`analysisOf`). `hasCases(response, chain)` is false for an `analysis` result. A proposal is current (`isImprovementCurrent`) until an answer, a "No aplica" mark or an assumption decision changes; verdicts of an out-of-date proposal do not count for closure. A new improvement discards the previous verification, the decisions on new problems and the confirmed closure. A new round (`review_improved_story`, review again) starts with an empty chain.

**Processing.** `ProcessingState`, `FailedState` and `BlockedState` carry `job: ProcessingJob`: `review`, `improve` (`step: "improving" | "verifying"`) or `cases` (`casesKind: "closed" | "provisional"`, `closedBy: "manual" | "auto"`). An improvement run is one action: `start_improvement` runs step 1; its success moves to step 2 under a new run id; a verify failure, block, invalid body or timeout keeps the improved story as `unverified` with the error (AC-C5). Cancel, or `back_to_input` after a failure or block, restores the previous result untouched; a late answer of a cancelled call is ignored by run id (AC-C6). `describeProcessing(state)` gives `{ kind, step, steps, label, automatic, expectedSeconds }`.

**Actions** (`SessionAction`, controller wrappers in brackets): `start_improvement` [`startImprovement()`], `retry_verification` [`retryVerification()`], `review_improved_story` [`reviewImprovedStory()`: a new round in `analysis` mode over the improved story], `generate_cases {kind}` [`generateCases("closed" | "provisional")`], `confirm_closure` / `revoke_closure` [`confirmClosure()`, `revokeClosure()`: confirm needs `computeClosure(...).ready`], `set_new_problem_decision {id, decision}`. Submit and rounds send `mode: "analysis"`.

### Domain

`chain.ts`: `buildImproveRequest`, `buildVerifyRequest`, `buildImprovedStoryRequest`, `buildCasesRequest`, `buildOpenItems`, `questionStateOfFinding`, `buildQuestionAnswers`, `buildAssumptionDecisions`, `resolveDependency`, `hasCases`, `coverageRequest`. A question only a finding carries (`Q-F-nnn`) travels under the next free `Q-nnn` (`buildQuestionIdMap`). `closure.ts`: `buildClosureInput`, `computeStoryClosure` (wraps the contract's `computeClosure`, never re-implemented), `isClosureConfirmed`. `chainView.ts` (pure selectors for the screens): `summarizeVerification` (sentence "N de M problemas resueltos, K nuevos, P sin resolver"), `buildTabAvailability`, `buildClosureChecklist`, `buildProgressLine`, `progressTarget` (the view where the next action is done), `buildClosurePreview`, `buildAcceptedLimitationViews`, `MINOR_ONLY_NOTICE`, `describeChange`, `groupChangesByTarget`, `describeDependencies`, `summarizeImproveRequest`, `formatImproveRequestPreview`, `summarizeCasesRequest`, `formatImprovedStory` (the plain text that "Copiar historia mejorada" copies), `hasCaseReviewWork`. `export.ts` takes an optional `chain` and exports the improved story, changes, open items, verification, closure with accepted limitations and the provisional mark of cases.

**How `questionState` is computed.** The verification request gives the agent, for each original finding, what happened to its question. The state comes from `questionStateOfFinding`, which follows the same link the Questions view uses (`findQuestionForFinding` over `buildQuestionItems`): `answered` (the person typed an answer), `not_applicable` (marked "No aplica"; the mark wins over a kept answer text), `unanswered` (a question exists and neither) and `none` (the finding carries no question). The agent must not call a finding `resolved` while its question is unanswered. The closure uses the same link: a finding is closed when verification says `resolved` (only while the proposal is current), when the person rejected it as not a problem, or when its question is "No aplica" (that question is then listed as an accepted limitation).

**Closure (CH-22, CH-23, CH-35).** `buildClosureInput` passes the real `severity` of every finding. Ready means: no pending question, every blocker or major finding closed (an open `minor` finding never blocks), no blocker or major new problem left open (a new problem is open until the person rejects it, "Descartar" in the UI), every assumption confirmed or marked incorrect. A review with no findings needs no improvement. "Ready" is a suggestion; the person closes (`confirmClosure`), and the confirmation is a fingerprint of the closure input, the answers and the improved story, so any later change withdraws it.

**Minor findings (CH-35, CH-37).** An open minor finding is an accepted limitation of kind `minor_finding`, next to the `not_applicable_question` kind of the "No aplica" points: `AcceptedLimitationView` is a union on `kind` and nothing reads `findingIds` without narrowing it. The closure dialog lists both kinds apart ("Observación menor F-007: ..." with the explanation on one line, cut at 140 characters), the Markdown export has one list per kind and the JSON export carries each limitation with its `kind`. The "N problemas abiertos" counters come from `missing`, so a minor finding is not counted there; it stays in the Problemas tab and in the problem count of the header. When the only open points are minor findings and the closure is not confirmed yet, `buildProgressLine` sets `note` to "Solo quedan observaciones menores: puede cerrar y pasarán como limitaciones aceptadas": the header shows it after the progress line (`chain-progress-note`), the locked Casos de prueba panel under "La historia está lista para cerrar" (`test-cases-minor-only`) and the closure dialog at its top (`close-story-minor-only`). "Cerrar historia y generar casos" is available as usual. The dev scenario `completed-minor-only` (`?escenarios`) shows it.

### Screens

**Result header.** Verdict, proposal label, counts, then one compact line (`chain-progress`): "Siguiente: responder 4 preguntas" with a link-style "Ir a ..." that jumps to the view where the action is (`progressTarget`) and moves focus to that tab. When blocker or major findings are open the line always names an action (CH-45): a problem without a question is a pending question, so it reads "responder N preguntas" (counting those items); after a verification that left a problem open it reads "resolver N problemas abiertos: corrija su respuesta, márquelo «No aplica» o recházelo" (`nextActionText`), never only "resolver problemas". It replaces a stepper; there is no extra panel. Without cases only Problemas and Preguntas are counted (`summarizeCounts` would report every criterion as "sin prueba"); the round comparison follows the same rule. A result that is not an analysis (a `full` response) shows no chain line.

**Tabs.** Problemas, Preguntas, Historia mejorada (only once an improvement exists), Casos de prueba (always present), Cobertura (only with cases). Casos de prueba is locked while there are no cases: its tab says "bloqueada" in words, it is reachable and not a dead end. The panel says "Se generan cuando la historia esté cerrada", lists what is missing (`buildClosureChecklist`: "4 preguntas pendientes", "2 problemas abiertos", "1 supuesto sin confirmar"), repeats the next step with a link, offers "Cerrar historia y generar casos" only when the closure is ready, and always offers the quieter "Generar casos provisionales". With cases it shows them (and a line saying whether they came from a closed or an open story) above the same actions: the person can generate again; the dialogs warn before cases that were reviewed are replaced (`hasCaseReviewWork`), with "Exportar primero".

**What opens after a run.** The result screen unmounts while a run is processing, so `AppShell` keeps a small `ResultMemory` (open tab and the parts of the result already shown). On return `landingTab` opens the new cases, else the new improved story, a new analysis round starts at Problemas, and a cancelled or failed run returns to the tab the person had open.

**Questions tab (CH-38).** "Proponer historia mejorada" is the primary action (the only solid indigo button of the toolbar) and comes first; "Revisar de nuevo (ronda N)" is secondary and carries the round it would start (the current round plus one: the first result shows "ronda 2"). "Copiar preguntas pendientes" follows, then the checkbox of the automatic generation (CH-48). "Proponer historia mejorada" is `aria-disabled` until a question is answered. No CSS change was needed: the toolbar already has one `.button-primary`, so the existing rule against two gradient pills in a group is untouched and `npm run contrast` is unchanged. The re-review dialog (`ReviewAgainDialog`), when the round it would start is 3 or more, shows before the preview "Cada ronda nueva puede traer observaciones nuevas. Si ya respondió lo importante, proponga la historia mejorada o cierre la historia." and, from round 4, "Ya van N rondas." (N = rounds completed). It is a `role="note"` warning and never disables the action. The dialog of "Revisar esta historia mejorada" says the agent gets the questions already asked. Its dialog (`ImproveDialog`) previews exactly the request: counts, each question with its state and answer, each assumption with its decision, the expected time (two steps), and a notice when it replaces an earlier proposal. Nothing is sent before confirming.

**Processing, failure, block.** `ProcessingScreen` follows `describeProcessing`: "Paso 1 de 2: redactando la historia mejorada" and "Paso 2 de 2: verificando la propuesta", the expected time of that step, milestone announcements counted from the start of the step, and cancel (step 2 says the half-made proposal is dropped). Failure and block screens take their words from the job (`jobCopy`). The failure screen leads with three plain rows before the technical detail, from `describeFailure` (`ui/failureGuide.ts`, CH-40/CH-41): "Dónde ocurrió" (the step: review round, improvement step 1 or 2, generation of cases), "Qué falló" (who detected it, by error code) and "Qué hacer". A request rejected for unknown fields (`Unrecognized key(s)` from an older server, or the Spanish "no reconoce estos campos" from the current one) is explained as a version difference between the application and the server, with the remedy "detener el servidor y arrancarlo de nuevo con `npm start`". The server words that rejection itself in Spanish (`describeIssue` in `server/src/operationRoutes.ts`), naming only the field names, never their values. A step 2 failure is not a failure screen: the improved story is kept and labelled "No verificada" with the step 2 error and "Reintentar la verificación" (`retryVerification`, only when the error is retryable and the proposal is current).

**Historia mejorada tab** (`ImprovedStoryView`). In this order: the verdict sentence; "Propuesta pendiente de revisión humana" (and "No verificada" when verification failed); the error with retry, or a notice when the proposal is out of date (with "Volver a proponer..."); the actions "Copiar historia mejorada" (primary, plain text, clipboard with the existing fallback dialog), "Revisar esta historia mejorada" (confirmation dialog, then a new analysis round, starting clean) and "Exportar"; "Sigue sin decidir" (open items, each with its source question and a link); "Problemas nuevos" (short list with Aprobar / Descartar / Deshacer, `aria-pressed`); and, in disclosures, "Cambios respecto a la historia original" (open by default: per part of the story, each change with its kind and a plain reason, before and after; a `reword` is smaller and muted, an `answer` has an accent border), "Verificación de cada problema original" (status chip and the justifying quote; closed by default) and "Ver la historia mejorada completa". There are no approval controls per change (CH-19): the person decides by copying, ignoring, or reviewing it whole.

**Cases.** `TestCasesView` rows of a provisional case carry a "Provisional" chip and a "Depende de: Q-002" line whose ids are buttons (question: Preguntas tab with that answer field focused; finding: Problemas; assumption: Preguntas). Cases of a closed story show neither. Review states (Aprobar, Rechazar, comment, edit) are unchanged. `ClosureDialog` previews what is closed (answered questions, counting the answers of earlier rounds, closed problems, assumptions) and lists the accepted limitations (questions marked "No aplica"); `ProvisionalCasesDialog` warns that the cases may change and previews what is sent.

**Export.** `ExportDialog` passes `chain` to the export builders, says what the file includes (improved story, provisional cases) and hides "only approved cases" while there are no cases. The statement of human review keeps following the real progress (findings and cases with a decision over all of them). The closure section says who closed the story: `closure.by` (`auto` or `manual`) in the JSON and "- Cierre: automático" or "- Cierre: manual" in the Markdown; it is omitted while no closure act exists (no cases and no confirmation), and a human confirmation without cases reads `manual`.

### Automatic generation of cases (CH-47, CH-48, CH-49)

Amends CH-23: the human closes the story, except when the person left the setting on and nothing is open.

**Setting.** `SessionBase.autoCases` (boolean, in memory only, no storage). `initialSessionState(draft, autoCases = false)` and `createSessionController({ autoCases })` default to **false**, so the many tests that assume the manual flow stay stable; `App` passes `autoCases = true` by default (production wiring, covered by a test that renders `App` with no prop), and `renderApp` passes `false` unless a test opts in. `set_auto_cases` / `controller.setAutoCases(enabled)` works in any phase and also updates `resumeTo`, so the result a run returns to agrees with the current choice. `new_review`, cancel, rounds and failures keep it. The checkbox lives in the Questions tab toolbar (`auto-cases-toggle`, also shown when the agent has no questions) with the label "Generar los casos automáticamente cuando no queden preguntas ni problemas abiertos".

**Trigger.** `isAutoCasesDue(state)` is true for a `completed` result with the setting on, `autoCasesAttempted` false, assessment other than `not_testable`, no cases (`hasCases`) and `computeStoryClosure(...).ready`. The controller asks for it only right after a `completed` outcome of a review round (`outcome_received`) or of a verification (`verify_outcome_received`), never after an answer is typed, a setting change, a timeout or a failure: `dispatch` runs the `start_auto_cases { now }` action on the state the outcome produced, before listeners are notified, so no intermediate result is rendered. The reducer marks `autoCasesAttempted: true` on the result **before** the run starts and uses that result as `resumeTo`, then starts the same `cases` job as the human path (`buildCasesRequest(..., "closed")`) with `job.closedBy = "auto"` (`"manual"` for `generate_cases`). So a cancel, `back_to_input` after a failure or a block restores a result that never triggers again; Reintentar is a person's action and repeats the same automatic job; merged cases leave `hasCases` true, so nothing loops. A new round or a new verification (`withImprovement`) is a new result and starts with the flag false. When the cases arrive, `CasesState.closedBy` records the closure and `confirmedClosure` takes the fingerprint of the result the run started from (an implicit closure: the progress line says "Casos de prueba generados" and a later change makes the cases "desactualizados" like a manual closure).

**Screens.** `ProcessingScreen` shows "Se inició automáticamente porque no quedan preguntas ni problemas abiertos." under the title (`processing-automatic`, from `describeProcessing(...).automatic`) and keeps the real step, the expected time and cancel. `landingTab` now opens the cases first when cases are new, even if the result itself was never shown (the first review can trigger it). `CasesTab` shows, for `closedBy: "auto"`, a note at the top (`cases-auto-note`): the CH-49 sentence, "Respuestas usadas: N." and, when any, "Limitaciones aceptadas:" with the same wording as the closure dialog (`buildAutomaticClosureNote`; the limitations are those of the closure as it stands now). Cases of a manual closure keep today's wording.

**Answers used (CH-47).** Earlier answers live in the clarification blocks of `request.context`. `countEarlierAnswers(context)` in `clarifications.ts` reads them with the same vocabulary `buildClarifiedRequest` writes (both languages; one `VOCABULARY` table, no second copy): the block heading, the answers section and, in it, each question line followed by its answer line; text typed by a person cannot forge an entry because continuation lines are indented. `countAnswersUsed(current, context)` adds the current round's answered questions. `buildClosurePreview(response, review, chain, request)` now takes the request and returns `earlierAnswers` and `answersUsed`; the closing dialog reads "5 preguntas respondidas (2 de rondas anteriores)" and never "0" when earlier rounds were answered. The note uses the same function over the cases request.

### Limits

- The expected times are constants (`EXPECTED_IMPROVEMENT_STEP_SECONDS` 45-90 s per step, `EXPECTED_WAIT_SECONDS` 30-70 s): provisional, from the spec's 1.5-3 minutes for both steps.
- The improved story is read-only in the app (CH open question 1); "Revisar esta historia mejorada" starts clean, without the earlier answers (CH open question 2).
- Verification and closure are only as good as the answers: a finding without a question can only be closed by the person (reject it) or by verification.
- Staleness is by answers, "No aplica" marks and assumption decisions; editing a finding decision does not make the proposal out of date.
- The cases are always generated from the improved story when one exists, even an out-of-date one; the dialogs say so.
- Contrast is calculated (`scripts/contrast.mjs`), not measured on a real display; screen readers, real devices, the real clipboard, forced-colors and `prefers-contrast` in a real browser were not checked (see the README).

## Model choice (M-06 to M-09)

The person can choose the model per session, from the list the server allows. Full description in `web/README.md` ("Choosing the model"); the design decisions:

- **Port and adapters.** `ModelCatalogService.loadModels(signal): Promise<ModelCatalog | null>` never rejects; `null` means "no list". `adapters/restModelCatalog.ts` reads `GET /api/models` and parses it with a strict zod schema in the web (not the contract: the response is not part of it); `adapters/fixtureModelCatalog.ts` is the fake list and is reachable only through `devFixtures.ts` (`null` in production). `App` loads it once at start in an effect and never blocks the form; `renderApp` defaults to a null list so existing tests do not see the selector.
- **State outside the reducer.** The choice lives in `application/modelChoice.ts` (`{ catalog, selected }`, `useSyncExternalStore` through `useModelChoice`), not in `SessionState`: "Nueva revisión" resets the session but keeps the model, and the reducer has no place that carries `autoCases`-style flags through every transition.
- **Applied at the service boundary.** `startRun` in `sessionController.ts` adds `model` to the review request, or `original.model` to improve and verify, from the choice at that moment (`domain/models.ts`). Stored requests stay free of it, so retries use the current choice and a change in a result affects the next step only (AC-M5). Nothing is sent for `null` or for the catalog default.
- **UI.** One `ModelSelect` (label, select, optional hint) used twice: "Modelo" in the input form and "Modelo para los próximos pasos" in "Detalles técnicos". It renders nothing without two or more models, so the screen stays as calm as before when the list fails (AC-M6). "(predeterminado)" and "(sin validar)" are in the option text, never only color; the hint is tied with `aria-describedby`.
- **Result and export.** `meta.model` of each response is shown (analysis in `meta`, the other stages in `meta-stages`) and exported (`header.models`).

## Adapter and scenarios

`createFixtureReviewService({ clock, delayMs = 3000, getScenarioId })` implements the port: waits `delayMs`, then resolves a structured clone of the active scenario's body; rejects with `AbortError` on abort. `SCENARIOS` lists: `completed-rich`, `completed-es`, `completed-unknown-expected`, `completed-minor-only`, `completed-major-no-question`, `chain-verify-failed`, `chain-blocked-answer`, `not-testable`, `blocked-credentials`, `blocked-authorization`, `failed-retryable`, `failed-permanent`, `invalid-contract`, `service-unreachable`, `hang`. Each has `id`, Spanish `label`, `description`, matching `request`, `expectation`. `createScenarioStore(initial)` holds the active id (`get`, `set`, `subscribe`). The developer selector (`ui/DevScenarioSelector.tsx`, visible only when `import.meta.env.DEV`) writes to the store. In phase 4 the product uses `createRestReviewService()` (`adapters/restReviewService.ts`): `POST /api/review`, returns the parsed JSON body even on HTTP 4xx/5xx, rejects on network errors, non-JSON bodies and aborts. Fixtures are built only through `devFixtures.ts`, which is `null` in production builds.

## Fixtures

Rich, Spanish and not-testable responses are recorded agent outputs (`agent/evaluations`: `gpt-6.1-terra-2026-12-17T22-35-11-989Z` for rich and not-testable, `claude-sonnet-5-5-2026-12-17T21-49-41-015Z` for Spanish). Their requests (discount rules, ambiguous login, no criteria) are no longer picker examples: the picker offers six SauceDemo stories (`stories.ts`), and the three recorded ones stay in `fixtures/stories/` as scenario requests; the test harness injects them as the picker list (`test/recordedExamples.ts`, `App`'s `examples` prop). `completed-saucedemo-basic` and `completed-saucedemo-advanced` are hand-written responses for the first and last SauceDemo example. Blocked, failed, invalid and `completed-unknown-expected` are hand-written. `completed-unknown-expected` uses a login variant (`stories/login-quote-variants.json`) to exercise: unknown expected result with missing information, quotes that differ by case, whitespace and curly quotes, one quote absent from the source, an uncovered criterion (AC-1, no case and no gap) and a declared gap (AC-4). All data is synthetic. `EXAMPLE_STORIES` (W-04): `discount-rules`, `login-ambiguous`, `no-criteria`, unchanged from `agent/examples` and within the W-02 limits.

## UI

`App` builds the scenario store, the fixture service and the `SessionController` once, and provides them through `SessionApiContext`. `AppShell` binds the controller with `useSyncExternalStore`, renders header, `main`, footer, the live region, the `beforeunload` guard (registered only while `hasUnexportedWork`) and the "Nueva revisión" dialog, and switches on `state.phase`:

| Phase | Component | Notes |
| --- | --- | --- |
| `input` | `InputScreen` | `TextField` (counters, `aria-describedby`, `aria-invalid`), criteria editor, `aria-disabled` submit that still reveals errors, the data notice always visible, the dev `DevScenarioSelector`. Example stories and the JSON import sit in one collapsed `Disclosure` ("Probar con un ejemplo o importar un archivo") |
| `processing` | `ProcessingScreen` | read-only summary, elapsed counter, the real step and expected range of the run (review, improvement step 1 or 2, cases), milestone announcements, cancel. In a later round the heading says "ronda N" and the hint says cancel returns to the previous result |
| `completed` | `ResultScreen` | header, up to five tabs, and the dialogs (export, clipboard fallback, improve, review improved, close story, provisional cases), see below |
| `blocked` | `BlockedScreen` | reason, explanation, required validation, "nothing was sent", back (to the input, or to the previous result in a later round); title by job |
| `failed` | `FailedScreen` | where it happened, what failed, what to do (`failureGuide`), then code and technical message, "Reintentar" only when `retryable`, back (same rule); title and notice by job (`jobCopy`) |

### Result screen components

| Component | Role |
| --- | --- |
| `ResultScreen` | Owns the UI-only state (active tab, jump target, open dialogs, reviewer name). Builds the derived data once (`buildQuestionItems`, `buildTraceability`, `summarizeCounts`, `compareRounds`). Wraps `controller.dispatch` so a review action also announces itself (`announcements.ts`). Copy of the pending questions lives here because the header and the Preguntas view both use it |
| `ResultHeader` | Verdict (the `h2`, focus target), proposal label, two or four counts (four only with cases), round label and its comparison in words, the chain progress line with its "Ir a" link, "Copiar preguntas pendientes", "Exportar", the single "N de M revisados" line, collapsed "Detalles técnicos" (the model that answered, the models of later stages and, with two or more models, the "Modelo para los próximos pasos" select) |
| `ModelSelect` | One select fed by the model catalog (`useModelChoice`): the default marked "(predeterminado)", a model not evaluated marked "(sin validar)" with one hint line while chosen. Renders nothing without a list or with one model. Used by the input screen (`input-model`) and the result details (`next-model`) |
| `ResultTabs` | Generic WAI-ARIA tabs (see below). Every panel stays mounted (inactive ones `hidden`) so a view keeps its state |
| `FindingsView` + `FindingRow` | Rows sorted by `sortFindingsBySeverity`; filters under a "Filtrar" `Disclosure`; "Seleccionar varios" mode; always visible under a row whose finding is a problem without a question (CH-44): the line "Sin pregunta: indique cómo se resuelve en la pestaña Preguntas" with its status chip and "Ir a la pregunta Q-F-00N" (the same jump and focus as the link below); expanded row: quote, full explanation, the question text (rendered as text) with its status chip and "Ir a la pregunta" (no answer field here; not repeated for a problem without a question, whose text is the explanation already shown), `QuoteExcerpt`, and "Ver el texto enviado" (`SubmittedText`) |
| `TestCasesView` + `TestCaseRow` | Compact rows (id, title, type, priority, technique, state); expanded: every field, copy, edit (`TestCaseEditor`), original and restore |
| `QuestionsView` + `QuestionRows` (`QuestionRow`, `AssumptionRow`) | The working list: answer field (`LimitedTextarea`, 1000 characters, counter and error), "No aplica", copy pending, "Aplicar respuestas y revisar de nuevo", "Proponer historia mejorada", assumptions with Confirmado / Incorrecto and a correction field. A problem without a question (CH-44) is a `QuestionRow` with the chip "Problema sin pregunta", its source, "Viene del problema F-00N", the finding's explanation as text and the field labelled "Cómo se resuelve F-00N (opcional)"; no other control is added |
| `ImprovedStoryView` | The "Historia mejorada" tab (see Chain, Screens) |
| `CasesTab` | The "Casos de prueba" tab: locked state with checklist, or the cases with their actions; wraps `TestCasesView` |
| `ImproveDialog`, `ReviewImprovedDialog`, `ClosureDialog`, `ProvisionalCasesDialog` | Previews and confirmations of the four human acts of the chain. All use `Dialog`: focus on Cancelar, Tab trap, Escape closes, focus returns to the opener |
| `CoverageView` | The only place for gaps and traceability: one table, "Sin prueba" flagged in words, unlinked gaps and cases below it |
| `RowShell`, `Disclosure` | Shared expand/collapse (`aria-expanded`, `aria-controls`; detail mounted only while open) |
| `ReviewActions` | `DecisionChip`, `DecisionActions` (Aprobar / Rechazar with `aria-pressed`, Deshacer only when decided, Comentar), `CommentBox`, `SelectModeToggle`, `RowCheckbox`, `BulkToolbar` |
| `Dialog`, `ConfirmDialog` | Portal modal (`role="dialog"`, `aria-modal`, focus on `data-autofocus`, Tab trap, Escape closes the top dialog only, focus returns to the opener or, when it is gone, to the dialog underneath) |
| `ExportDialog` | Reviewer name, "only approved cases", Markdown and JSON. Exporting calls `controller.markExported()` |
| `ReviewAgainDialog` | Preview of the clarifications block, the W-34 warning with "Exportar primero", confirm calls `controller.startNextRound(request)` |
| `ClipboardFallbackDialog` | The pending-questions message or the improved story in a read-only textarea, selected on focus |

Choices worth knowing:

- Each screen's `h2` (`FocusHeading`, `tabindex=-1`) takes focus on mount; on the result screen the `h2` is the verdict. The input screen skips it on the first page load so the skip link stays the first Tab stop.
- Rows are `React.memo` and receive stable callbacks plus the per-item review object, which the reducers keep referentially stable for unchanged items, so a decision re-renders only that row. Details are mounted only while a row is expanded.
- One source of truth for a question: the answer and its status live in Preguntas. The expanded problem shows the question text once, its status and a button that switches to Preguntas and focuses that answer field; there is no second answer field and no extra list of questions.
- Bulk selection exists only inside "Seleccionar varios" (off at start and on leaving), is local to each view and is intersected with the visible ids, so a filter can never widen the action. The bulk buttons use `aria-disabled` and a hint when nothing is selected. The confirmation shows the count.
- A refused "Aplicar respuestas" (no answer, context too long) shows the domain message in a `role="alert"` and sends nothing. The refusal is tied to the review state it was made against, so any change clears it.
- The answer field keeps its own text so an over-long paste is shown with its error; only texts within the limit reach the review state.
- Downloads use `Blob`, an object URL and a temporary anchor; the URL is revoked one second later through the injected clock.
- The scenario selector is gated by `import.meta.env.DEV` in `ui/devTools.ts`; in production the constant is `null` and the component is tree-shaken. Tests run in dev mode, so `showScenarioSelector={false}` is how they hide it.
- `EXAMPLE_STORIES` is re-exported by the feature barrel so the UI never imports fixtures directly.
- W-18 (edit a test case) lives in the expanded test case row; the original stays in the response and can be shown or restored; exports carry the edited version and the original.
- Testing Library is configured with `testIdAttribute: "data-test-id"` in `vitest.setup.ts`.

### Tabs pattern

`ResultTabs` follows the WAI-ARIA tabs pattern: `role="tablist"` with `aria-label`, `role="tab"` buttons with `aria-selected` and `aria-controls`, `role="tabpanel"` with `aria-labelledby`, roving `tabindex` (0 on the selected tab, -1 on the others), ArrowLeft and ArrowRight with wrap-around, Home and End. Activation is automatic and focus stays on the tab; Tab then reaches the panel's content. Changing the tab announces "Vista X." in the live region. Tab labels carry counts (Problemas 5, Preguntas 5, Casos de prueba 17 or "bloqueada") and Cobertura shows "N sin prueba" when criteria lack a test. The set of tabs changes with the chain (Historia mejorada and Cobertura appear later), so the arrow keys move over whatever tabs exist; links that jump to another view move focus to its tab (`focusRequest`).

### `data-test-id` scheme

Kebab-case, built with `testId(...)` (`ui/ids.ts`). Every interactive element has one.

| Pattern | Examples |
| --- | --- |
| `screen-<phase>`, `<screen>-heading` | `screen-result`, `result-heading` |
| `<kind>-<item id>` for a row or a card, and `<kind>-<item id>-<part>` for its parts | `finding-f-001`, `finding-f-001-toggle`, `-approve`, `-reject`, `-undo`, `-comment-toggle`, `-comment`, `-select`, `-go-to-question`, `-quote-highlight`; `test-case-tc-001-edit`; `question-q-001-answer`, `-not-applicable`, `-status`; `assumption-a-001-confirm`, `-incorrect`, `-correction` |
| `tab-<view>`, `tabpanel-<view>`, `view-<view>` | `tab-test-cases`, `tabpanel-questions` |
| `<name>-toggle` and `<name>-panel` for each `Disclosure` | `finding-filters-toggle`, `technical-details-toggle`, `input-options-toggle` |
| `<views>-select-mode`, `<views>-select-visible`, `<views>-bulk-approve` | `findings-select-mode`, `test-cases-bulk-reject` |
| `<dialog>-dialog` and its buttons `-cancel`, `-confirm`, `-close` | `export-dialog`, `review-again-confirm`, `findings-bulk-confirm-confirm`, `new-review-cancel` |
| Header and toolbars | `verdict`, `proposal-label`, `count-problems`, `review-progress`, `chain-progress`, `chain-progress-go`, `open-export`, `copy-pending-questions`, `questions-copy-pending`, `questions-apply`, `questions-propose` |
| Chain | `improved-verdict`, `improved-copy`, `improved-review`, `improved-export`, `improved-open-q-002-go`, `improved-change` (with `data-kind`), `new-problem-np-001-approve` / `-discard` / `-undo`, `test-cases-locked-notice`, `test-cases-checklist`, `close-story`, `generate-provisional`, `test-case-tc-001-provisional`, `test-case-tc-001-depends-on`, `improve-dialog`, `close-story-dialog`, `provisional-dialog` |

## Accessibility plan (W-25)

Native controls first; visible focus; skip link; landmarks and one `h1`; one `aria-live="polite"` region for meaningful changes only (result and round ready, a decision with the progress, an answer's status change, the opened view, a copy result, a refusal), never for typing; inline errors linked with `aria-describedby` and `aria-invalid`; WAI-ARIA tabs with roving tabindex; disclosures and expandable rows with `aria-expanded` and `aria-controls`; state buttons with `aria-pressed`; dialogs trap focus, close with Escape and return focus; every state has a text label next to its color (chips say Pendiente, Aprobado, Sin prueba; the quote highlight is a `<mark>` that is also bold and underlined); tables with headers and a caption; `data-test-id` on every interactive element. Heading levels never skip (the labels inside rows are not headings). Inside a modal dialog the status line is a live region of the dialog itself (export result), because content outside an `aria-modal` dialog is not announced.

Palette: the theme is a corporate light theme (see "Visual theme and design tokens" below). Every foreground/background pair is calculated by `scripts/contrast.mjs` from the tokens in `src/styles.css` and the full table is in that section; `npm test` fails if any pair drops below its threshold (text 4.5:1, borders and focus 3:1) in the default theme or in `prefers-contrast: more`. `color-contrast` cannot run in jsdom (the axe rule is disabled), so contrast is calculated, not measured on screen: check it in a browser.

Checked with axe in component tests (the locked tab, the improved story verified, not verified and out of date, provisional cases, the four chain dialogs and the chain's processing and block screens, in `chainA11y.test.tsx`; each of the four tabs, an expanded problem with quote, full text and comment box, an expanded test case with the editor and select mode, the questions view with answers, an over-limit field and a refusal, and the dialogs: new review, bulk confirm, export, review-again preview with the warning, clipboard fallback), by the `data-test-id` and kebab-case tests, and by a keyboard-only test of the full flow (AC-W12), which now includes answering a question, asking for provisional cases, bulk approval and export, and by keyboard tests of proposing, closing and reviewing the improved story (`chainA11y.test.tsx`).

## Visual theme and design tokens

Corporate light workspace with a dark executive header, on a blue, cyan and orange palette: a light grey page (`#f1f5f9`), opaque white surfaces with a 1px neutral border, a dark gradient header with light text, rounded cards, and system fonts only (strict CSP: no external fonts or images). Icons come from `lucide-react` and the screens and tabs animate with `motion` (`MotionConfig reducedMotion="user"`, so reduced motion is respected). It is styling and motion only; no behavior changed.

**Single source of truth.** Every colour is a CSS custom property in the `:root` block of `src/styles.css`; the rest of the stylesheet and the components use `var(--token)`. `src/theme.test.ts` fails on a `var(--x)` that is not defined, on a hex/`rgb()`/`hsl()` literal outside the `:root` blocks or in a non-test `.ts`/`.tsx`, on an inline `style={...}`, on a stale contrast table in this file, and on any contrast pair below its threshold. `index.html` carries `<meta name="theme-color" content="#0b132b">` (the header colour) and `color-scheme` is `light`, so inputs, selects, popups and scrollbars are light too. The header is dark, so its text never uses the body text colours: it uses the `topbar` tokens, and the contrast script checks them over the gradient and over the translucent pills.

### Tokens

| Token | Value | Role |
| --- | --- | --- |
| `--color-bg` | `#f1f5f9` | Page background |
| `--color-text` | `#0f172a` | Body text and headings (dark slate) |
| `--color-muted` | `#475569` | Secondary text, hints, inactive tabs |
| `--color-placeholder` | `#64748b` | Placeholder text |
| `--color-link` | `#1d4ed8` | Links, secondary-button label, tertiary actions, disclosure toggles |
| `--color-surface`, `--color-surface-solid`, `--color-field-bg` | `#ffffff` | Panels, tab panel, dialogs, inputs |
| `--color-topbar-bg`, `--color-topbar-bg-end` | `#0b132b`, `#132247` | The dark header gradient (the only dark area) |
| `--color-topbar-text`, `--color-topbar-muted` | `#f8fafc`, `#cbd5e1` | Header title and active step; subtitle and inactive steps (light text on the dark header) |
| `--color-topbar-surface`, `-surface-hover`, `-border`, `-accent-bg` | translucent white / cyan | Pills and steps inside the header (the contrast script layers them over the gradient) |
| `--color-surface-nested` | `#f8fafc` | Rows, questions, bulk bar, criteria (one grey step inside a panel) |
| `--color-neutral-bg` | `#e2e8f0` | Neutral chips, table head, read-only textarea, hover |
| `--color-disabled-bg` | `#f1f5f9` | Disabled (`aria-disabled`) buttons |
| `--color-scrim` | `rgba(11,19,43,0.58)` | Dialog backdrop (it carries no text) |
| `--color-border` | `#dbe3ef` | Subtle card and row borders (decorative) |
| `--color-border-strong` | `#64748b` | Control borders: inputs, open rows, thumbnails (3:1 or more) |
| `--color-primary`, `--color-primary-hover`, `--color-primary-text` | `#1d4ed8`, `#1e3a8a`, `#ffffff` | Solid primary button, pressed button, active tab and its underline, skip link, selection |
| `--color-accent` | `#1d4ed8` | Checkbox accent, spinner, strong change marker |
| `--color-cyan`, `--color-cyan-bright` | `#0891b2`, `#22d3ee` | Emblem gradient end; accent text on the dark header (suite label, done step, live run) |
| `--color-orange` | `#ea580c` | Non-text accent only: the mark on the emblem and the end of the header line |
| `--color-success` / `-bg` | `#047857` / `#ecfdf5` | Aprobado, Respondida, Cubierto, positive verdict |
| `--color-warning` / `-bg` | `#b45309` / `#fffbeb` | Mayor, Provisional, Editado, Ronda, proposal label, demo notice |
| `--color-danger` / `-bg` | `#be123c` / `#fff1f2` | Rechazado, Descartado, Bloqueante, Sin prueba, errors, flagged rows |
| `--color-info` / `-bg` | `#1e40af` / `#eff6ff` | Informational notices |
| `--color-mark-bg`, `--color-mark-text` | `#ffe58a`, `#1b1b2f` | Quote highlight (also bold, underlined, outlined) |
| `--color-focus`, `--color-focus-halo` | `#2a2a8c`, `#ffffff` | Focus ring (2px) and the white halo that fills its 2px offset |
| `--shadow-dialog`, `--radius-*` | | The dialog's elevation, radii (8 card, 6 field, 4 small, pill for chips) |

Semantic colours are desaturated and re-derived for light backgrounds: the text colour doubles as border and marker colour, and each sits on its own soft tint with darker text. Meaning never relies on colour: every chip, notice and button says it in words (Bloqueante, Mayor, Menor, Pendiente, Aprobado, Rechazado, Provisional, No verificada, Propuesta pendiente de revisión humana, Modo demostración, errors and blocks); the pressed button is also underlined, the active tab is also bold and underlined, and the highlight is bold and underlined.

### Hierarchy and decoration

One primary action per context is a solid indigo button with white text; secondary actions are white with an indigo border and label; tertiary actions are underlined links. Two CSS rules enforce it without touching the markup: the "Copiar preguntas pendientes" and "Exportar" buttons of the result header (both `button-primary` in the markup) render as secondary so the solid button stays with the action of the open view, and in any `.button-row` or `.cases-actions` only the first `button-primary` stays solid. Tabs are text on a hairline; the active one is indigo, bold, with a 2px indigo underline. Decoration is limited to the orange mark in the header and the 4px verdict bar of the result header and notices.

### Accessibility notes for the theme

- Text is at least 4.5:1 against every opaque backdrop it can sit on (page, panel, a row inside a panel, a chip on a row, a table head, a dialog, each semantic tint). Control borders, semantic markers and the focus ring are held to 3:1; the focus ring (2px indigo, 2px white halo in the offset) is checked against the page, panels, rows and dialogs.
- Orange (`#e4481c`) is 4.0:1 on white: it passes 3:1 as decoration but fails 4.5:1 as text, so no text uses it. Subtle card and row borders are decorative; every control that needs a visible boundary uses `--color-border-strong` or the indigo of the secondary button.
- `prefers-contrast: more` overrides the tokens: a pure white page, darker secondary text, stronger borders, darker semantic colours and a more opaque scrim. The same script checks that variant.
- `forced-colors: active`: the system colours take over; the header line, brand mark, buttons, chips, panels, rows and dialog keep a `CanvasText` border, the active tab gets a thick `Highlight` underline, and the pressed button a `Highlight` border.
- `prefers-reduced-motion: reduce` stops the spinner and the button hover transition. There is no other animation and no `backdrop-filter`.
- No print stylesheet existed, so none was added.
- Not measured on a real screen reader, a real device, real forced-colors mode or real `prefers-contrast`: see Limits.

### Contrast table

Generated by `node scripts/contrast.mjs --write-docs` from `src/styles.css`; the test fails if it is stale. Backgrounds list the stacked opaque layers (for example `surface + surface-nested + neutral-bg` for a chip on a row) and the resulting colour. "Needs" is 4.5 for text and 3 for UI boundaries and focus; "info" rows have no threshold.

<!-- contrast:start -->

### Default theme

| Pair | Foreground | Background | Ratio | Needs | Result |
| --- | --- | --- | ---: | --- | --- |
| Body text | `text` #0f172a | page #f1f5f9 | 16.30 | text 4.5 | pass |
| Secondary text | `muted` #475569 | page #f1f5f9 | 6.92 | text 4.5 | pass |
| Body text | `text` #0f172a | panel #ffffff | 17.85 | text 4.5 | pass |
| Secondary text | `muted` #475569 | panel #ffffff | 7.58 | text 4.5 | pass |
| Body text | `text` #0f172a | row (panel > row) #f8fafc | 17.06 | text 4.5 | pass |
| Secondary text | `muted` #475569 | row (panel > row) #f8fafc | 7.24 | text 4.5 | pass |
| Body text | `text` #0f172a | chip (row + neutral) #e2e8f0 | 14.48 | text 4.5 | pass |
| Secondary text | `muted` #475569 | chip (row + neutral) #e2e8f0 | 6.15 | text 4.5 | pass |
| Body text | `text` #0f172a | table head (panel + neutral) #e2e8f0 | 14.48 | text 4.5 | pass |
| Secondary text | `muted` #475569 | table head (panel + neutral) #e2e8f0 | 6.15 | text 4.5 | pass |
| Body text | `text` #0f172a | dialog #ffffff | 17.85 | text 4.5 | pass |
| Secondary text | `muted` #475569 | dialog #ffffff | 7.58 | text 4.5 | pass |
| Body text | `text` #0f172a | dialog chip #e2e8f0 | 14.48 | text 4.5 | pass |
| Secondary text | `muted` #475569 | dialog chip #e2e8f0 | 6.15 | text 4.5 | pass |
| Body text | `text` #0f172a | hovered button #e2e8f0 | 14.48 | text 4.5 | pass |
| Secondary text | `muted` #475569 | hovered button #e2e8f0 | 6.15 | text 4.5 | pass |
| Header text (title, active step) | `topbar-text` #f8fafc | header (start) #0b132b | 17.57 | text 4.5 | pass |
| Header secondary text (subtitle, steps) | `topbar-muted` #cbd5e1 | header (start) #0b132b | 12.38 | text 4.5 | pass |
| Header text (title, active step) | `topbar-text` #f8fafc | header (end) #132247 | 14.90 | text 4.5 | pass |
| Header secondary text (subtitle, steps) | `topbar-muted` #cbd5e1 | header (end) #132247 | 10.50 | text 4.5 | pass |
| Header text (title, active step) | `topbar-text` #f8fafc | header pill #243154 | 12.18 | text 4.5 | pass |
| Header secondary text (subtitle, steps) | `topbar-muted` #cbd5e1 | header pill #243154 | 8.58 | text 4.5 | pass |
| Header text (title, active step) | `topbar-text` #f8fafc | header pill (hover) #323f5f | 10.02 | text 4.5 | pass |
| Header secondary text (subtitle, steps) | `topbar-muted` #cbd5e1 | header pill (hover) #323f5f | 7.06 | text 4.5 | pass |
| Header accent text (suite label, done step, live run) | `cyan-bright` #22d3ee | header (start) #0b132b | 10.17 | text 4.5 | pass |
| Header accent text (suite label, done step, live run) | `cyan-bright` #22d3ee | header (end) #132247 | 8.62 | text 4.5 | pass |
| Header accent text (suite label, done step, live run) | `cyan-bright` #22d3ee | header pill #243154 | 7.05 | text 4.5 | pass |
| Header accent text (suite label, done step, live run) | `cyan-bright` #22d3ee | header pill (accent) #153e62 | 6.10 | text 4.5 | pass |
| Text typed in a field | `text` #0f172a | field in panel #ffffff | 17.85 | text 4.5 | pass |
| Placeholder | `placeholder` #64748b | field in panel #ffffff | 4.76 | text 4.5 | pass |
| Text typed in a field | `text` #0f172a | field in row #ffffff | 17.85 | text 4.5 | pass |
| Placeholder | `placeholder` #64748b | field in row #ffffff | 4.76 | text 4.5 | pass |
| Text typed in a field | `text` #0f172a | dialog field #ffffff | 17.85 | text 4.5 | pass |
| Placeholder | `placeholder` #64748b | dialog field #ffffff | 4.76 | text 4.5 | pass |
| Disabled button label | `muted` #475569 | disabled button #f1f5f9 | 6.92 | text 4.5 | pass |
| Link, secondary button label and active tab | `link` #1d4ed8 | page #f1f5f9 | 6.12 | text 4.5 | pass |
| Link, secondary button label and active tab | `link` #1d4ed8 | panel #ffffff | 6.70 | text 4.5 | pass |
| Link, secondary button label and active tab | `link` #1d4ed8 | row (panel > row) #f8fafc | 6.41 | text 4.5 | pass |
| Link, secondary button label and active tab | `link` #1d4ed8 | dialog #ffffff | 6.70 | text 4.5 | pass |
| Link, secondary button label and active tab | `link` #1d4ed8 | chip (row + neutral) #e2e8f0 | 5.44 | text 4.5 | pass |
| Link, secondary button label and active tab | `link` #1d4ed8 | hovered button #e2e8f0 | 5.44 | text 4.5 | pass |
| Active tab on hover | `primary` #1d4ed8 | hovered button #e2e8f0 | 5.44 | text 4.5 | pass |
| success text on its own tint | `success` #047857 | surface + success-bg #ecfdf5 | 5.21 | text 4.5 | pass |
| success text without tint | `success` #047857 | panel #ffffff | 5.48 | text 4.5 | pass |
| success text on its own tint | `success` #047857 | surface + surface-nested + success-bg #ecfdf5 | 5.21 | text 4.5 | pass |
| success text without tint | `success` #047857 | row (panel > row) #f8fafc | 5.24 | text 4.5 | pass |
| success text on its own tint | `success` #047857 | surface-solid + success-bg #ecfdf5 | 5.21 | text 4.5 | pass |
| success text without tint | `success` #047857 | dialog #ffffff | 5.48 | text 4.5 | pass |
| warning text on its own tint | `warning` #b45309 | surface + warning-bg #fffbeb | 4.84 | text 4.5 | pass |
| warning text without tint | `warning` #b45309 | panel #ffffff | 5.02 | text 4.5 | pass |
| warning text on its own tint | `warning` #b45309 | surface + surface-nested + warning-bg #fffbeb | 4.84 | text 4.5 | pass |
| warning text without tint | `warning` #b45309 | row (panel > row) #f8fafc | 4.80 | text 4.5 | pass |
| warning text on its own tint | `warning` #b45309 | surface-solid + warning-bg #fffbeb | 4.84 | text 4.5 | pass |
| warning text without tint | `warning` #b45309 | dialog #ffffff | 5.02 | text 4.5 | pass |
| danger text on its own tint | `danger` #be123c | surface + danger-bg #fff1f2 | 5.72 | text 4.5 | pass |
| danger text without tint | `danger` #be123c | panel #ffffff | 6.29 | text 4.5 | pass |
| danger text on its own tint | `danger` #be123c | surface + surface-nested + danger-bg #fff1f2 | 5.72 | text 4.5 | pass |
| danger text without tint | `danger` #be123c | row (panel > row) #f8fafc | 6.01 | text 4.5 | pass |
| danger text on its own tint | `danger` #be123c | surface-solid + danger-bg #fff1f2 | 5.72 | text 4.5 | pass |
| danger text without tint | `danger` #be123c | dialog #ffffff | 6.29 | text 4.5 | pass |
| Body text on success notice or flagged row | `text` #0f172a | bg + success-bg #ecfdf5 | 16.95 | text 4.5 | pass |
| Body text on success notice or flagged row | `text` #0f172a | surface + success-bg #ecfdf5 | 16.95 | text 4.5 | pass |
| Body text on success notice or flagged row | `text` #0f172a | surface + surface-nested + success-bg #ecfdf5 | 16.95 | text 4.5 | pass |
| Body text on success notice or flagged row | `text` #0f172a | surface-solid + success-bg #ecfdf5 | 16.95 | text 4.5 | pass |
| Body text on warning notice or flagged row | `text` #0f172a | bg + warning-bg #fffbeb | 17.22 | text 4.5 | pass |
| Body text on warning notice or flagged row | `text` #0f172a | surface + warning-bg #fffbeb | 17.22 | text 4.5 | pass |
| Body text on warning notice or flagged row | `text` #0f172a | surface + surface-nested + warning-bg #fffbeb | 17.22 | text 4.5 | pass |
| Body text on warning notice or flagged row | `text` #0f172a | surface-solid + warning-bg #fffbeb | 17.22 | text 4.5 | pass |
| Body text on danger notice or flagged row | `text` #0f172a | bg + danger-bg #fff1f2 | 16.25 | text 4.5 | pass |
| Body text on danger notice or flagged row | `text` #0f172a | surface + danger-bg #fff1f2 | 16.25 | text 4.5 | pass |
| Body text on danger notice or flagged row | `text` #0f172a | surface + surface-nested + danger-bg #fff1f2 | 16.25 | text 4.5 | pass |
| Body text on danger notice or flagged row | `text` #0f172a | surface-solid + danger-bg #fff1f2 | 16.25 | text 4.5 | pass |
| Body text on info notice or flagged row | `text` #0f172a | bg + info-bg #eff6ff | 16.40 | text 4.5 | pass |
| Body text on info notice or flagged row | `text` #0f172a | surface + info-bg #eff6ff | 16.40 | text 4.5 | pass |
| Body text on info notice or flagged row | `text` #0f172a | surface + surface-nested + info-bg #eff6ff | 16.40 | text 4.5 | pass |
| Body text on info notice or flagged row | `text` #0f172a | surface-solid + info-bg #eff6ff | 16.40 | text 4.5 | pass |
| Highlight (mark) | `mark-text` #0f172a | mark-bg #fde68a | 14.33 | text 4.5 | pass |
| Label on primary button, pressed button and skip link | `primary-text` #ffffff | primary #1d4ed8 | 6.70 | text 4.5 | pass |
| Label on primary button when hovered | `primary-text` #ffffff | primary-hover #1e3a8a | 10.36 | text 4.5 | pass |
| Control border (strong) | `border-strong` #64748b | page #f1f5f9 | 4.34 | UI 3 | pass |
| Control border (strong) | `border-strong` #64748b | panel #ffffff | 4.76 | UI 3 | pass |
| Control border (strong) | `border-strong` #64748b | row (panel > row) #f8fafc | 4.55 | UI 3 | pass |
| Control border (strong) | `border-strong` #64748b | dialog #ffffff | 4.76 | UI 3 | pass |
| Field border against its fill | `border-strong` #64748b | field in row #ffffff | 4.76 | UI 3 | pass |
| Field border against its fill | `border-strong` #64748b | dialog field #ffffff | 4.76 | UI 3 | pass |
| Secondary button border | `primary` #1d4ed8 | panel #ffffff | 6.70 | UI 3 | pass |
| Secondary button border | `primary` #1d4ed8 | row (panel > row) #f8fafc | 6.41 | UI 3 | pass |
| Invalid field border | `danger` #be123c | field in row #ffffff | 6.29 | UI 3 | pass |
| Semantic border or marker: success | `success` #047857 | row (panel > row) #f8fafc | 5.24 | UI 3 | pass |
| Semantic border or marker: success | `success` #047857 | dialog #ffffff | 5.48 | UI 3 | pass |
| Semantic border or marker: warning | `warning` #b45309 | row (panel > row) #f8fafc | 4.80 | UI 3 | pass |
| Semantic border or marker: warning | `warning` #b45309 | dialog #ffffff | 5.02 | UI 3 | pass |
| Semantic border or marker: danger | `danger` #be123c | row (panel > row) #f8fafc | 6.01 | UI 3 | pass |
| Semantic border or marker: danger | `danger` #be123c | dialog #ffffff | 6.29 | UI 3 | pass |
| Semantic border or marker: info | `info` #1e40af | row (panel > row) #f8fafc | 8.34 | UI 3 | pass |
| Semantic border or marker: info | `info` #1e40af | dialog #ffffff | 8.72 | UI 3 | pass |
| Accent (checkbox, spinner, strong change) | `accent` #1d4ed8 | row (panel > row) #f8fafc | 6.41 | UI 3 | pass |
| Brand mark (orange, decoration with no text) | `orange` #ea580c | header (start) #0b132b | 5.16 | UI 3 | pass |
| Emblem icon (white shield on the cyan end of its gradient) | `primary-text` #ffffff | cyan #0891b2 | 3.68 | UI 3 | pass |
| Header pill border | `cyan-bright` #22d3ee | header (end) #132247 | 8.62 | UI 3 | pass |
| Focus ring against the page | `focus` #1d4ed8 | page #f1f5f9 | 6.12 | UI 3 | pass |
| Focus ring against a panel | `focus` #1d4ed8 | panel #ffffff | 6.70 | UI 3 | pass |
| Focus ring against a row | `focus` #1d4ed8 | row (panel > row) #f8fafc | 6.41 | UI 3 | pass |
| Focus ring against a dialog | `focus` #1d4ed8 | dialog #ffffff | 6.70 | UI 3 | pass |
| Focus ring against its halo | `focus` #1d4ed8 | focus-halo #ffffff | 6.70 | UI 3 | pass |
| Subtle border (decorative) | `border` #dbe3ef | row (panel > row) #f8fafc | 1.24 | info | info |
| Subtle border (decorative) | `border` #dbe3ef | dialog #ffffff | 1.29 | info | info |

### prefers-contrast: more

| Pair | Foreground | Background | Ratio | Needs | Result |
| --- | --- | --- | ---: | --- | --- |
| Body text | `text` #0f172a | page #f1f5f9 | 16.30 | text 4.5 | pass |
| Secondary text | `muted` #475569 | page #f1f5f9 | 6.92 | text 4.5 | pass |
| Body text | `text` #0f172a | panel #ffffff | 17.85 | text 4.5 | pass |
| Secondary text | `muted` #475569 | panel #ffffff | 7.58 | text 4.5 | pass |
| Body text | `text` #0f172a | row (panel > row) #f8fafc | 17.06 | text 4.5 | pass |
| Secondary text | `muted` #475569 | row (panel > row) #f8fafc | 7.24 | text 4.5 | pass |
| Body text | `text` #0f172a | chip (row + neutral) #e2e8f0 | 14.48 | text 4.5 | pass |
| Secondary text | `muted` #475569 | chip (row + neutral) #e2e8f0 | 6.15 | text 4.5 | pass |
| Body text | `text` #0f172a | table head (panel + neutral) #e2e8f0 | 14.48 | text 4.5 | pass |
| Secondary text | `muted` #475569 | table head (panel + neutral) #e2e8f0 | 6.15 | text 4.5 | pass |
| Body text | `text` #0f172a | dialog #ffffff | 17.85 | text 4.5 | pass |
| Secondary text | `muted` #475569 | dialog #ffffff | 7.58 | text 4.5 | pass |
| Body text | `text` #0f172a | dialog chip #e2e8f0 | 14.48 | text 4.5 | pass |
| Secondary text | `muted` #475569 | dialog chip #e2e8f0 | 6.15 | text 4.5 | pass |
| Body text | `text` #0f172a | hovered button #e2e8f0 | 14.48 | text 4.5 | pass |
| Secondary text | `muted` #475569 | hovered button #e2e8f0 | 6.15 | text 4.5 | pass |
| Header text (title, active step) | `topbar-text` #f8fafc | header (start) #0b132b | 17.57 | text 4.5 | pass |
| Header secondary text (subtitle, steps) | `topbar-muted` #cbd5e1 | header (start) #0b132b | 12.38 | text 4.5 | pass |
| Header text (title, active step) | `topbar-text` #f8fafc | header (end) #132247 | 14.90 | text 4.5 | pass |
| Header secondary text (subtitle, steps) | `topbar-muted` #cbd5e1 | header (end) #132247 | 10.50 | text 4.5 | pass |
| Header text (title, active step) | `topbar-text` #f8fafc | header pill #243154 | 12.18 | text 4.5 | pass |
| Header secondary text (subtitle, steps) | `topbar-muted` #cbd5e1 | header pill #243154 | 8.58 | text 4.5 | pass |
| Header text (title, active step) | `topbar-text` #f8fafc | header pill (hover) #323f5f | 10.02 | text 4.5 | pass |
| Header secondary text (subtitle, steps) | `topbar-muted` #cbd5e1 | header pill (hover) #323f5f | 7.06 | text 4.5 | pass |
| Header accent text (suite label, done step, live run) | `cyan-bright` #22d3ee | header (start) #0b132b | 10.17 | text 4.5 | pass |
| Header accent text (suite label, done step, live run) | `cyan-bright` #22d3ee | header (end) #132247 | 8.62 | text 4.5 | pass |
| Header accent text (suite label, done step, live run) | `cyan-bright` #22d3ee | header pill #243154 | 7.05 | text 4.5 | pass |
| Header accent text (suite label, done step, live run) | `cyan-bright` #22d3ee | header pill (accent) #153e62 | 6.10 | text 4.5 | pass |
| Text typed in a field | `text` #0f172a | field in panel #ffffff | 17.85 | text 4.5 | pass |
| Placeholder | `placeholder` #64748b | field in panel #ffffff | 4.76 | text 4.5 | pass |
| Text typed in a field | `text` #0f172a | field in row #ffffff | 17.85 | text 4.5 | pass |
| Placeholder | `placeholder` #64748b | field in row #ffffff | 4.76 | text 4.5 | pass |
| Text typed in a field | `text` #0f172a | dialog field #ffffff | 17.85 | text 4.5 | pass |
| Placeholder | `placeholder` #64748b | dialog field #ffffff | 4.76 | text 4.5 | pass |
| Disabled button label | `muted` #475569 | disabled button #f1f5f9 | 6.92 | text 4.5 | pass |
| Link, secondary button label and active tab | `link` #1d4ed8 | page #f1f5f9 | 6.12 | text 4.5 | pass |
| Link, secondary button label and active tab | `link` #1d4ed8 | panel #ffffff | 6.70 | text 4.5 | pass |
| Link, secondary button label and active tab | `link` #1d4ed8 | row (panel > row) #f8fafc | 6.41 | text 4.5 | pass |
| Link, secondary button label and active tab | `link` #1d4ed8 | dialog #ffffff | 6.70 | text 4.5 | pass |
| Link, secondary button label and active tab | `link` #1d4ed8 | chip (row + neutral) #e2e8f0 | 5.44 | text 4.5 | pass |
| Link, secondary button label and active tab | `link` #1d4ed8 | hovered button #e2e8f0 | 5.44 | text 4.5 | pass |
| Active tab on hover | `primary` #1d4ed8 | hovered button #e2e8f0 | 5.44 | text 4.5 | pass |
| success text on its own tint | `success` #047857 | surface + success-bg #ecfdf5 | 5.21 | text 4.5 | pass |
| success text without tint | `success` #047857 | panel #ffffff | 5.48 | text 4.5 | pass |
| success text on its own tint | `success` #047857 | surface + surface-nested + success-bg #ecfdf5 | 5.21 | text 4.5 | pass |
| success text without tint | `success` #047857 | row (panel > row) #f8fafc | 5.24 | text 4.5 | pass |
| success text on its own tint | `success` #047857 | surface-solid + success-bg #ecfdf5 | 5.21 | text 4.5 | pass |
| success text without tint | `success` #047857 | dialog #ffffff | 5.48 | text 4.5 | pass |
| warning text on its own tint | `warning` #b45309 | surface + warning-bg #fffbeb | 4.84 | text 4.5 | pass |
| warning text without tint | `warning` #b45309 | panel #ffffff | 5.02 | text 4.5 | pass |
| warning text on its own tint | `warning` #b45309 | surface + surface-nested + warning-bg #fffbeb | 4.84 | text 4.5 | pass |
| warning text without tint | `warning` #b45309 | row (panel > row) #f8fafc | 4.80 | text 4.5 | pass |
| warning text on its own tint | `warning` #b45309 | surface-solid + warning-bg #fffbeb | 4.84 | text 4.5 | pass |
| warning text without tint | `warning` #b45309 | dialog #ffffff | 5.02 | text 4.5 | pass |
| danger text on its own tint | `danger` #be123c | surface + danger-bg #fff1f2 | 5.72 | text 4.5 | pass |
| danger text without tint | `danger` #be123c | panel #ffffff | 6.29 | text 4.5 | pass |
| danger text on its own tint | `danger` #be123c | surface + surface-nested + danger-bg #fff1f2 | 5.72 | text 4.5 | pass |
| danger text without tint | `danger` #be123c | row (panel > row) #f8fafc | 6.01 | text 4.5 | pass |
| danger text on its own tint | `danger` #be123c | surface-solid + danger-bg #fff1f2 | 5.72 | text 4.5 | pass |
| danger text without tint | `danger` #be123c | dialog #ffffff | 6.29 | text 4.5 | pass |
| Body text on success notice or flagged row | `text` #0f172a | bg + success-bg #ecfdf5 | 16.95 | text 4.5 | pass |
| Body text on success notice or flagged row | `text` #0f172a | surface + success-bg #ecfdf5 | 16.95 | text 4.5 | pass |
| Body text on success notice or flagged row | `text` #0f172a | surface + surface-nested + success-bg #ecfdf5 | 16.95 | text 4.5 | pass |
| Body text on success notice or flagged row | `text` #0f172a | surface-solid + success-bg #ecfdf5 | 16.95 | text 4.5 | pass |
| Body text on warning notice or flagged row | `text` #0f172a | bg + warning-bg #fffbeb | 17.22 | text 4.5 | pass |
| Body text on warning notice or flagged row | `text` #0f172a | surface + warning-bg #fffbeb | 17.22 | text 4.5 | pass |
| Body text on warning notice or flagged row | `text` #0f172a | surface + surface-nested + warning-bg #fffbeb | 17.22 | text 4.5 | pass |
| Body text on warning notice or flagged row | `text` #0f172a | surface-solid + warning-bg #fffbeb | 17.22 | text 4.5 | pass |
| Body text on danger notice or flagged row | `text` #0f172a | bg + danger-bg #fff1f2 | 16.25 | text 4.5 | pass |
| Body text on danger notice or flagged row | `text` #0f172a | surface + danger-bg #fff1f2 | 16.25 | text 4.5 | pass |
| Body text on danger notice or flagged row | `text` #0f172a | surface + surface-nested + danger-bg #fff1f2 | 16.25 | text 4.5 | pass |
| Body text on danger notice or flagged row | `text` #0f172a | surface-solid + danger-bg #fff1f2 | 16.25 | text 4.5 | pass |
| Body text on info notice or flagged row | `text` #0f172a | bg + info-bg #eff6ff | 16.40 | text 4.5 | pass |
| Body text on info notice or flagged row | `text` #0f172a | surface + info-bg #eff6ff | 16.40 | text 4.5 | pass |
| Body text on info notice or flagged row | `text` #0f172a | surface + surface-nested + info-bg #eff6ff | 16.40 | text 4.5 | pass |
| Body text on info notice or flagged row | `text` #0f172a | surface-solid + info-bg #eff6ff | 16.40 | text 4.5 | pass |
| Highlight (mark) | `mark-text` #0f172a | mark-bg #fde68a | 14.33 | text 4.5 | pass |
| Label on primary button, pressed button and skip link | `primary-text` #ffffff | primary #1d4ed8 | 6.70 | text 4.5 | pass |
| Label on primary button when hovered | `primary-text` #ffffff | primary-hover #1e3a8a | 10.36 | text 4.5 | pass |
| Control border (strong) | `border-strong` #64748b | page #f1f5f9 | 4.34 | UI 3 | pass |
| Control border (strong) | `border-strong` #64748b | panel #ffffff | 4.76 | UI 3 | pass |
| Control border (strong) | `border-strong` #64748b | row (panel > row) #f8fafc | 4.55 | UI 3 | pass |
| Control border (strong) | `border-strong` #64748b | dialog #ffffff | 4.76 | UI 3 | pass |
| Field border against its fill | `border-strong` #64748b | field in row #ffffff | 4.76 | UI 3 | pass |
| Field border against its fill | `border-strong` #64748b | dialog field #ffffff | 4.76 | UI 3 | pass |
| Secondary button border | `primary` #1d4ed8 | panel #ffffff | 6.70 | UI 3 | pass |
| Secondary button border | `primary` #1d4ed8 | row (panel > row) #f8fafc | 6.41 | UI 3 | pass |
| Invalid field border | `danger` #be123c | field in row #ffffff | 6.29 | UI 3 | pass |
| Semantic border or marker: success | `success` #047857 | row (panel > row) #f8fafc | 5.24 | UI 3 | pass |
| Semantic border or marker: success | `success` #047857 | dialog #ffffff | 5.48 | UI 3 | pass |
| Semantic border or marker: warning | `warning` #b45309 | row (panel > row) #f8fafc | 4.80 | UI 3 | pass |
| Semantic border or marker: warning | `warning` #b45309 | dialog #ffffff | 5.02 | UI 3 | pass |
| Semantic border or marker: danger | `danger` #be123c | row (panel > row) #f8fafc | 6.01 | UI 3 | pass |
| Semantic border or marker: danger | `danger` #be123c | dialog #ffffff | 6.29 | UI 3 | pass |
| Semantic border or marker: info | `info` #1e40af | row (panel > row) #f8fafc | 8.34 | UI 3 | pass |
| Semantic border or marker: info | `info` #1e40af | dialog #ffffff | 8.72 | UI 3 | pass |
| Accent (checkbox, spinner, strong change) | `accent` #1d4ed8 | row (panel > row) #f8fafc | 6.41 | UI 3 | pass |
| Brand mark (orange, decoration with no text) | `orange` #ea580c | header (start) #0b132b | 5.16 | UI 3 | pass |
| Emblem icon (white shield on the cyan end of its gradient) | `primary-text` #ffffff | cyan #0891b2 | 3.68 | UI 3 | pass |
| Header pill border | `cyan-bright` #22d3ee | header (end) #132247 | 8.62 | UI 3 | pass |
| Focus ring against the page | `focus` #1d4ed8 | page #f1f5f9 | 6.12 | UI 3 | pass |
| Focus ring against a panel | `focus` #1d4ed8 | panel #ffffff | 6.70 | UI 3 | pass |
| Focus ring against a row | `focus` #1d4ed8 | row (panel > row) #f8fafc | 6.41 | UI 3 | pass |
| Focus ring against a dialog | `focus` #1d4ed8 | dialog #ffffff | 6.70 | UI 3 | pass |
| Focus ring against its halo | `focus` #1d4ed8 | focus-halo #ffffff | 6.70 | UI 3 | pass |
| Subtle border (decorative) | `border` #dbe3ef | row (panel > row) #f8fafc | 1.24 | info | info |
| Subtle border (decorative) | `border` #dbe3ef | dialog #ffffff | 1.29 | info | info |

<!-- contrast:end -->

## Test plan: AC-W to layer

Every UI test name starts with the W-id or AC-W id it proves. UI tests live in `src/features/review/ui`: `chain.test.tsx` and `chainA11y.test.tsx` (the chain, AC-C), `results.test.tsx` (header, problems, quote, decisions, select several, test cases, coverage, performance), `questions.test.tsx` (answers, copy, review again, guards, assumptions, session), `problemWithoutQuestion.test.tsx` (CH-44, CH-45: the problem without a question in the Questions tab and the Problemas row), `tabs.test.tsx` (tab pattern), `export.test.tsx`, `input.test.tsx`, `outcomes.test.tsx`, `processing.test.tsx`, `demoMode.test.tsx`, `a11y.test.tsx`, `keyboard.test.tsx`. Shared helpers are in `src/test` (`renderApp`, `openTab`, `expandRow`, `answerQuestion`, `sequenceService`, `captureDownloads`).

| AC / W | Domain and application layer | UI layer |
| --- | --- | --- |
| AC-W1 submit locks, no duplicate | session reducer + controller tests | form lock |
| AC-W2 invalid input | input validation tests, controller never calls the service | inline errors in the form |
| AC-W3 blocked | `executeReview`, reducer | blocked screen (`outcomes.test.tsx`) |
| AC-W4 retryable failure, retry same input | reducer, controller | failed screen |
| AC-W5 non-conforming response | `executeReview`, fixtures contract test, controller | failed screen shows no results |
| AC-W6 source traceability | quote matcher, `buildQuoteContext` | `results.test.tsx`: expanded row highlights the quote in the excerpt and in the full submitted text; quote not found is said in words; text only |
| AC-W7 human review | review state, reducer | `results.test.tsx`: pending and proposal label at first; the progress line and only that row change |
| AC-W8 bulk with confirmation | review state (explicit selection) | `results.test.tsx`: mode off by default, confirmation with the count, only the selection changes, leaving clears it |
| AC-W9 export | export builders | `export.test.tsx` |
| AC-W10 no persistence + warning | architecture test (no storage APIs), `hasUnexportedWork` | `export.test.tsx`, `questions.test.tsx`: warning with unexported decisions and answers |
| AC-W11 cancel | reducer, controller | cancel button |
| AC-W12 keyboard | | `keyboard.test.tsx`: input to export, including answering a question |
| W-09 header | `resultSummary.test.ts`, `rounds.test.ts` | `results.test.tsx`: verdict, four counts, proposal label, technical details collapsed |
| W-10, W-12 rows and details | `resultSummary.test.ts` | `results.test.tsx`: order, row content, expansion, collapsed filters |
| W-11, AC-W13 one question, one place | `questions.test.ts`, `fixtures.test.ts` | `questions.test.tsx`: the question text appears once in the expanded problem and once in Preguntas; the problem shows the status and a jump link |
| W-13 coverage | `traceability.test.ts` | `results.test.tsx`: one table, "Sin prueba", header count, no separate gaps section |
| W-16 review actions | review state | `results.test.tsx`: one-click Aprobar and Rechazar, Deshacer, comment on demand and kept |
| W-17 bulk only in select mode | review state | `results.test.tsx` |
| W-18, W-22 | review state, `testCaseText.test.ts` | `results.test.tsx` (inside the expanded row) |
| W-20 export of questions | `export.test.ts` | `export.test.tsx` |
| W-31 status and limit | `questions.test.ts`, `reviewState.questions.test.ts` | `questions.test.tsx` |
| W-32, AC-W14 copy pending | `clarifications.test.ts` | `questions.test.tsx`: clipboard content, header action, fallback dialog, nothing pending |
| W-33, AC-W15 review again | `clarifications.test.ts`, `session.rounds.test.ts`, `sessionController.rounds.test.ts` | `questions.test.tsx`: preview, confirm, request reaching the service, round 2 label and counts, cancel and failure return to the previous result |
| W-34, AC-W16 guards | `clarifications.test.ts`, `session.rounds.test.ts` | `questions.test.tsx`: refusals in an alert, characters to remove, warning with "Exportar primero", nothing sent |
| W-35 rounds | `rounds.test.ts` | `questions.test.tsx` |
| W-36 assumptions | `reviewState.questions.test.ts`, `clarifications.test.ts` | `questions.test.tsx` |
| W-25 tabs | | `tabs.test.tsx`, `a11y.test.tsx` |
| AC-C4, AC-C5 blocked answer, verify failure | `session.chain.test.ts`, `sessionController.chain.test.ts` | `chain.test.tsx`: block screen and return; "No verificada" with the step 2 error and retry |
| AC-C6 cancel | `session.chain.test.ts` | `chain.test.tsx`: cancel in step 1 and 2 keeps the result and starts no later call |
| AC-C9 gate | `chainView.test.ts` | `chain.test.tsx`: no case, locked tab with checklist, no close action |
| AC-C10, AC-C12 closed story, the person closes | `closure.test.ts`, `session.chain.test.ts` | `chain.test.tsx`: nothing generated by itself; closed cases carry no label |
| CH-47, CH-48, CH-49, AC-C18, AC-C19 automatic generation, earlier answers | `clarifications.test.ts` (`countEarlierAnswers`), `chainView.test.ts` (preview, note), `export.test.ts` (closure `by`), `sessionController.autoCases.test.ts` (trigger once per result, cancel, failure, block, not ready, not testable, setting off) | `autoCases.test.tsx`: checkbox, announcement, note, no "0 respuestas", axe |
| AC-C11 provisional | `fixtureReviewService.test.ts`, `export.test.ts` | `chain.test.tsx`: label, "Depende de" link, export mark |
| CH-11..CH-19, CH-25..CH-29 | `chain.test.ts`, `chainView.test.ts` | `chain.test.tsx` (test names start with the CH id) |
| W-08 7-minute stop | controller test with the fake clock | |
| W-15, W-29 | `executeReview`, fixtures test | |
| M-06, AC-M6, AC-M7 selector, no list, not evaluated | `restModelCatalog.test.ts`, `models.test.ts`, `modelChoice.test.ts` | `modelChoice.test.tsx`: labels, hint, hidden with a null, failed or one-model list, axe; `restIntegration.test.tsx` |
| M-07, AC-M4, AC-M5 the choice reaches every step, changing later | `sessionController.model.test.ts` (review, round 2, improved story, improve, verify, cases, "Nueva revisión", retry) | `modelChoice.test.tsx`: input choice, next-steps select, earlier result keeps its model |
| M-08 model per stage | `export.test.ts` (`header.models`, Markdown lines) | `modelChoice.test.tsx`: details and export files |
| M-09 fake list in development | `fixtureReviewService.test.ts` (`meta.model` follows the request) | `modelChoice.test.tsx`, `productionGuard.test.tsx` |
| Security: text only, no HTML | architecture test, export escaping tests | `results.test.tsx` (submitted text) |

## Notes

- Character limits count UTF-16 `length`; the contract trims text, the form validates the untrimmed value against the limit and requires non-blank title, story and criteria.
- Blank criteria block submit (the user removes them); the contract rejects empty text.
- Imported request files (W-05) must declare synthetic data; criterion ids are renumbered by position.
- Quote matching does not normalize Unicode composition (NFC/NFD) or fold accents.

## Open questions (blocking)

None. Non-blocking items are listed in the requirements.
