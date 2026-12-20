import {
  CONTRACT_VERSION,
  VerificationSchema,
  VerifyExpectationCompletedSchema,
  type ResponseMeta,
  type VerifyExpectationCompleted,
} from "../contract/index.js";
import { dropNulls, extractJson } from "../review/output.js";
import type { Parsed } from "../chain/runner.js";

const OUTPUT_KEYS = ["met", "evidence", "reason"] as const;
const MAX_REPORTED_ERRORS = 6;

/**
 * Turns the model reply into a verification. The reply is data: only its shape is checked here. Whether the evidence
 * is a real piece of the page is decided by the runner, after the call: a quote that is not on the page makes the
 * answer count as "not met" (the model cannot make a case pass by inventing text).
 */
export function parseVerificationOutput(content: string, meta: ResponseMeta): Parsed<VerifyExpectationCompleted> {
  const raw = extractJson(content);
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, errors: ["The reply is not a single valid JSON object."] };
  }
  const output = dropNulls(raw) as Record<string, unknown>;
  const unexpected = Object.keys(output).filter((key) => !(OUTPUT_KEYS as readonly string[]).includes(key));
  if (unexpected.length > 0) {
    return { ok: false, errors: [`Unexpected keys: ${unexpected.join(", ")}. Use only met, evidence and reason.`] };
  }
  const withDefaults = { evidence: "", ...output };
  const verification = VerificationSchema.safeParse(withDefaults);
  if (!verification.success) {
    const errors = verification.error.issues
      .slice(0, MAX_REPORTED_ERRORS)
      .map((issue) => `${issue.path.map(String).join(".") || "(root)"}: ${issue.message}`);
    return { ok: false, errors };
  }
  if (verification.data.met && verification.data.evidence.trim() === "") {
    return { ok: false, errors: ["evidence: when met is true, copy exactly one short piece of the observation that shows it."] };
  }
  const completed = VerifyExpectationCompletedSchema.safeParse({
    status: "completed",
    contractVersion: CONTRACT_VERSION,
    reviewStatus: "proposed",
    verification: verification.data,
    meta,
  });
  return completed.success
    ? { ok: true, value: completed.data }
    : { ok: false, errors: completed.error.issues.slice(0, MAX_REPORTED_ERRORS).map((issue) => issue.message) };
}
