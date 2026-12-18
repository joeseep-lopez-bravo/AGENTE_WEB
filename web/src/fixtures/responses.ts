import { ReviewRequestSchema } from "@contract";
import completedRich from "./responses/completed-rich.json";
import completedEs from "./responses/completed-es.json";
import completedUnknownExpected from "./responses/completed-unknown-expected.json";
import completedMinorOnly from "./responses/completed-minor-only.json";
import completedMajorNoQuestion from "./responses/completed-major-no-question.json";
import notTestable from "./responses/not-testable.json";
import blockedCredentials from "./responses/blocked-credentials.json";
import blockedAuthorization from "./responses/blocked-authorization.json";
import failedRetryable from "./responses/failed-retryable.json";
import failedPermanent from "./responses/failed-permanent.json";
import invalidContract from "./responses/invalid-contract.json";
import credentialsInStory from "./stories/credentials-in-story.json";
import loginQuoteVariants from "./stories/login-quote-variants.json";

// Developer-only data for the scenario selector and the tests. Nothing in the product imports this
// module (the example stories live in `stories.ts`), so a production bundle does not contain it.

// Each fixture is also exported as a plain binding. A property read such as `RESPONSE_FIXTURES.x` could
// run a getter, so a bundler must keep it; a plain identifier is side-effect free, which lets the
// production bundle drop the scenario registry and every response below when nothing uses them.
export const completedRichResponse: unknown = completedRich;
export const completedEsResponse: unknown = completedEs;
export const completedUnknownExpectedResponse: unknown = completedUnknownExpected;
export const completedMinorOnlyResponse: unknown = completedMinorOnly;
export const completedMajorNoQuestionResponse: unknown = completedMajorNoQuestion;
export const notTestableResponse: unknown = notTestable;
export const blockedCredentialsResponse: unknown = blockedCredentials;
export const blockedAuthorizationResponse: unknown = blockedAuthorization;
export const failedRetryableResponse: unknown = failedRetryable;
export const failedPermanentResponse: unknown = failedPermanent;
export const invalidContractResponse: unknown = invalidContract;

export const credentialsInStoryRequest = /* @__PURE__ */ ReviewRequestSchema.parse(credentialsInStory);
export const loginQuoteVariantsRequest = /* @__PURE__ */ ReviewRequestSchema.parse(loginQuoteVariants);

/**
 * Synthetic data only. Responses are the raw (unvalidated) bodies a service would
 * return, so they are typed `unknown` and must go through the contract schema.
 * Rich, es and not-testable come from recorded agent evaluations; the rest are
 * hand-written to match the contract (or, for `invalidContract`, to violate it).
 */
export const RESPONSE_FIXTURES = {
  completedRich: completedRichResponse,
  completedEs: completedEsResponse,
  completedUnknownExpected: completedUnknownExpectedResponse,
  completedMinorOnly: completedMinorOnlyResponse,
  completedMajorNoQuestion: completedMajorNoQuestionResponse,
  notTestable: notTestableResponse,
  blockedCredentials: blockedCredentialsResponse,
  blockedAuthorization: blockedAuthorizationResponse,
  failedRetryable: failedRetryableResponse,
  failedPermanent: failedPermanentResponse,
  invalidContract: invalidContractResponse,
} as const;

/** Requests that match the hand-made scenarios. Not offered as examples. */
export const SCENARIO_REQUESTS = {
  credentialsInStory: credentialsInStoryRequest,
  loginQuoteVariants: loginQuoteVariantsRequest,
} as const;
