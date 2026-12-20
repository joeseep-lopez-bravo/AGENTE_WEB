import type { KnowledgeModule } from "../types.js";

export const RiskBasedPrioritization: KnowledgeModule = {
  id: "risk-based-prioritization",
  title: "Product risk, priority and depth of testing",
  appliesWhen: "Always useful to set `priority` and the technique rigor; decisive when the story touches money, personal data, access, legal terms or irreversible actions.",
  tokensEstimate: 445,
  content: [
    "PRODUCT RISK is a possible event harming product quality (wrong function, wrong calculation, poor usability, security flaw). Risk level = likelihood x impact; higher level means more testing effort and earlier execution.",
    "ASSESS from the story text only:",
    "- Impact: what the text says is lost or harmed on failure (money, personal data, access, legal consequence, blocking the main task). Name the sentence you used.",
    "- Likelihood: signs of complexity in the text (many rules, combined conditions, several states, external dependencies).",
    "- Never invent business impact, users, volumes or regulations. If impact is not derivable, use medium and record an assumption or question.",
    "RISK DRIVES:",
    "1. `priority`: high for the main-flow case, cases protecting money, data or access, and rejections of invalid input in those flows; medium for other criteria; low for cosmetic or unlikely edge items. Priority orders execution; every coverage item keeps its case.",
    "2. Depth: high risk justifies the more rigorous variant (3-value boundary analysis, all-transitions coverage, more decision-table columns); low risk uses the default minimum.",
    "3. Test type: add quality characteristics the risk touches (see non-functional) only when the text states them.",
    "STATE IT in `techniqueRationale` in a few words ('high: failed payment charges twice'); set `riskLevel` the same way when present.",
    "Practice (not from the syllabus): among equal priorities, run first the case closest to the story's primary intent. If time is short, drop low-priority items from the run, never claim them covered, and say what risk remains.",
    "MISTAKES TO AVOID:",
    "- Marking everything high; priority then says nothing.",
    "- Inventing impact the story never states.",
    "- Using priority to delete coverage items instead of ordering them.",
  ].join("\n"),
  sources: ["1.3", "5.1.5", "5.2.1", "5.2.2", "5.2.3", "5.2.4"],
};
