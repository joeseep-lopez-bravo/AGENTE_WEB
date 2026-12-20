import { ReviewRequestSchema } from "@contract";
import completedRich from "./responses/completed-rich.json";
import completedEs from "./responses/completed-es.json";
import completedUnknownExpected from "./responses/completed-unknown-expected.json";
import completedMinorOnly from "./responses/completed-minor-only.json";
import completedMajorNoQuestion from "./responses/completed-major-no-question.json";
import notTestable from "./responses/not-testable.json";
import blockedAuthorization from "./responses/blocked-authorization.json";
import failedRetryable from "./responses/failed-retryable.json";
import failedPermanent from "./responses/failed-permanent.json";
import invalidContract from "./responses/invalid-contract.json";
import completedSaucedemoBasic from "./responses/completed-saucedemo-basic.json";
import completedSaucedemoAdvanced from "./responses/completed-saucedemo-advanced.json";
import loginQuoteVariants from "./stories/login-quote-variants.json";
import recordedDiscountRules from "./stories/discount-rules.json";
import recordedLoginAmbiguous from "./stories/login-ambiguous.json";
import recordedNoCriteria from "./stories/no-criteria.json";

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
export const blockedAuthorizationResponse: unknown = blockedAuthorization;
export const failedRetryableResponse: unknown = failedRetryable;
export const failedPermanentResponse: unknown = failedPermanent;
export const invalidContractResponse: unknown = invalidContract;
export const completedSaucedemoBasicResponse: unknown = completedSaucedemoBasic;
export const completedSaucedemoAdvancedResponse: unknown = completedSaucedemoAdvanced;

export const loginQuoteVariantsRequest = /* @__PURE__ */ ReviewRequestSchema.parse(loginQuoteVariants);
/**
 * The three stories the recorded responses above were produced from (their quotes are in these texts). They used to
 * be the picker's examples; the picker now offers SauceDemo stories (`stories.ts`), so these are kept only as the
 * requests of the recorded scenarios and of the tests, never offered to a person.
 */
export const recordedDiscountRulesRequest = /* @__PURE__ */ ReviewRequestSchema.parse(recordedDiscountRules);
export const recordedLoginAmbiguousRequest = /* @__PURE__ */ ReviewRequestSchema.parse(recordedLoginAmbiguous);
export const recordedNoCriteriaRequest = /* @__PURE__ */ ReviewRequestSchema.parse(recordedNoCriteria);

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
  blockedAuthorization: blockedAuthorizationResponse,
  failedRetryable: failedRetryableResponse,
  failedPermanent: failedPermanentResponse,
  invalidContract: invalidContractResponse,
  completedSaucedemoBasic: completedSaucedemoBasicResponse,
  completedSaucedemoAdvanced: completedSaucedemoAdvancedResponse,
} as const;

/** Requests that match the hand-made scenarios. Not offered as examples. */
export const SCENARIO_REQUESTS = {
  loginQuoteVariants: loginQuoteVariantsRequest,
} as const;
