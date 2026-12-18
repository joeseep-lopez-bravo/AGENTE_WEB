import { targetMatcher, type CheckStep, type ExecutionStep, type TestCase } from "../contract/index.js";
import { isQuotedFrom, normalizeText } from "./text.js";

/**
 * Rules the runner applies to what the model proposes, before the browser is touched. The model proposes; these
 * rules and the driver decide (X-41, X-48). A refusal is a failed decision: the model is told why and a refused
 * proposal never counts toward a pass.
 */

/** The text of the case a check may quote: title, steps, expected result and test data (X-41), normalized. */
export function caseText(testCase: TestCase): string {
  return normalizeText([testCase.title, ...testCase.steps, testCase.expectedResult ?? "", ...testCase.testData].join(" "));
}

const TRIVIAL_URL_TOKENS: ReadonlySet<string> = new Set(["html", "htm", "php", "aspx", "www", "com", "index"]);

function urlTokens(url: string): string[] {
  let path = url;
  try {
    path = new URL(url, "https://placeholder.invalid").pathname;
  } catch {
    // A value that is not a URL is compared as text.
  }
  return normalizeText(path)
    .split(" ")
    .filter((token) => token.length >= 3 && !TRIVIAL_URL_TOKENS.has(token));
}

/**
 * Is the check quoted from `haystack` (normalized text of the case, or of its expected result)? The text of an
 * `expect_text`, the target of an `expect_visible` and a word of the path of an `expect_url` are compared without
 * accents or case, and singular and plural read alike.
 */
export function isCheckQuotedFrom(check: CheckStep, haystack: string): boolean {
  if (check.action === "expect_url") return urlTokens(check.url).some((token) => isQuotedFrom(token, haystack));
  const quoted = check.action === "expect_text" ? normalizeText(check.text) : normalizeText(targetMatcher(check.target).text);
  return isQuotedFrom(quoted, haystack);
}

/**
 * Why a check is not accepted, or undefined when it is (X-41). A check is accepted only if its text or target
 * appears in the case: the agent cannot invent an easy check such as "the page has a link".
 */
export function refuseUngroundedCheck(check: CheckStep, normalizedCase: string): string | undefined {
  if (isCheckQuotedFrom(check, normalizedCase)) return undefined;
  if (check.action === "expect_url") {
    return "The URL check was refused: its path is not named in the case. Propose a check that quotes the case title, steps, expected result or test data.";
  }
  return "The check was refused: its text is not in the case. Propose a check that quotes the case title, steps, expected result or test data.";
}

/** The normalized expected result of the case, or undefined when the case does not state one (X-52). */
export function expectedText(testCase: TestCase): string | undefined {
  const normalized = normalizeText(testCase.expectedResult ?? "");
  return normalized === "" ? undefined : normalized;
}

export const EXPECTED_RESULT_REFUSAL = (expected: string) =>
  `The checks were refused: none of them is quoted from the expected result of the case ("${expected.length > 160 ? `${expected.slice(0, 160)}...` : expected}"). At least one check must verify what the expected result says, not only the title or the steps.`;

/** Names of actions with irreversible or purchase effects (X-48), in English and Spanish, on normalized text. */
const RISKY_NAME =
  /\b(buy now|buy it now|place (your |the )?order|pay now|pay|pay with|confirm (payment|order|purchase)|complete (the |your )?(purchase|order)|delete (my |your |the )?account|close (my |your )?account|comprar ahora|realizar (el |tu )?pedido|finalizar (la )?compra|pagar ahora|pagar|confirmar (el )?(pago|pedido|compra)|eliminar (mi |tu |la )?cuenta|borrar (mi |tu |la )?cuenta|cerrar (mi |tu |la )?cuenta)\b/;

/**
 * Why a click is refused as risky, or undefined (X-48). Purchases, payments and account deletion are refused unless
 * the exact text of the target appears in the case: the person asked for it, the agent did not choose it.
 */
export function refuseRiskyAction(step: ExecutionStep, normalizedCase: string): string | undefined {
  if (step.action !== "click") return undefined;
  const name = normalizeText(targetMatcher(step.target).text);
  if (!RISKY_NAME.test(name)) return undefined;
  if (` ${normalizedCase} `.includes(` ${name} `)) return undefined;
  return `The click was refused: "${targetMatcher(step.target).text}" looks like a purchase, a payment or an irreversible action, and the case does not ask for it. Do not click it; reach the goal without it or answer cannot_continue.`;
}
