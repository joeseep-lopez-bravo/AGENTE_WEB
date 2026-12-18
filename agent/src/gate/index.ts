import type { DataAuthorization, ReviewRequest, ReviewResponse } from "../contract/index.js";
import { CONTRACT_VERSION } from "../contract/index.js";
import { findCredentialFields, findCredentialFieldsIn, type TextField } from "./credentials.js";

export type BlockedResponse = Extract<ReviewResponse, { status: "blocked" }>;

export type GateResult =
  | { allowed: true; model: string }
  | { allowed: false; response: BlockedResponse };

export interface GatePolicy {
  /** Models confirmed with Security/IT as approved for authorized (non-synthetic) data. */
  authorizedModels: readonly string[];
}

// ICA marks these models as exploratory or not approved for client, confidential or NDA data.
const RESTRICTED_MODEL_PREFIXES = ["rits/"];

/** True for a model the gate always refuses. Servers use it to keep such ids out of any list they offer. */
export function isRestrictedModel(model: string): boolean {
  const normalized = model.toLowerCase();
  return RESTRICTED_MODEL_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

function blocked(reason: BlockedResponse["reason"], requiredValidation: string[]): GateResult {
  return {
    allowed: false,
    response: { status: "blocked", contractVersion: CONTRACT_VERSION, reason, requiredValidation },
  };
}

/**
 * Decides whether a request may be sent to ICA. Nothing leaves the agent unless this returns allowed.
 * `extraFields` carries the human text of the chain operations (answers, comments, the improved story),
 * scanned with the same credential patterns as the request itself.
 */
export function evaluateGate(
  request: ReviewRequest,
  model: string,
  policy: GatePolicy,
  extraFields: readonly TextField[] = [],
): GateResult {
  const credentialFields = [...findCredentialFields(request), ...findCredentialFieldsIn(extraFields)];
  return decide(credentialFields, request.dataAuthorization, model, policy);
}

/**
 * The same decision for the execution operations, which carry no story: the human text of the case (and the
 * data authorization of the story it comes from) takes the place of the request fields.
 */
export function evaluateExecutionGate(
  input: { dataAuthorization: DataAuthorization; fields: readonly TextField[] },
  model: string,
  policy: GatePolicy,
): GateResult {
  return decide(findCredentialFieldsIn(input.fields), input.dataAuthorization, model, policy);
}

function decide(
  credentialFields: readonly string[],
  dataAuthorization: DataAuthorization,
  model: string,
  policy: GatePolicy,
): GateResult {
  if (credentialFields.length > 0) {
    return blocked("credentials_detected", [
      `Possible credentials were found in: ${credentialFields.join(", ")}. Remove them and resubmit.`,
    ]);
  }

  if (isRestrictedModel(model)) {
    return blocked("model_not_permitted", [
      `Model ${model} is restricted by ICA (exploratory use only or not approved for client data). Choose another model.`,
    ]);
  }

  if (dataAuthorization.classification === "authorized") {
    if (policy.authorizedModels.length === 0) {
      return blocked("authorization_missing", [
        "No model is approved for authorized data in this environment. Confirm with Security/IT and the information owner, then configure QA_AGENT_AUTHORIZED_MODELS.",
      ]);
    }
    if (!policy.authorizedModels.includes(model)) {
      return blocked("model_not_permitted", [
        `Model ${model} is not approved for authorized data. Confirm with Security/IT or use an approved model.`,
      ]);
    }
  }

  return { allowed: true, model };
}
