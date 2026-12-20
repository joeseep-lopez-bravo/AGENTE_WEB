import type { KnowledgeModule } from "../types.js";

export const BoundaryValueAnalysis: KnowledgeModule = {
  id: "boundary-value-analysis",
  title: "Boundary value analysis (2-value and 3-value)",
  appliesWhen: "A numeric, date, time, length, count or other ordered limit is stated: minimum, maximum, up to, at least, between, within N days.",
  tokensEstimate: 443,
  content: [
    "IDEA. Exercise the edges of ordered partitions: implementations often misplace or omit limits by one position. Applies only to ordered partitions.",
    "BOUNDARY VALUES are the minimum and maximum of a partition. A closed range [a, b] has two; a one-sided limit has one.",
    "2-VALUE (default): per boundary value, two items: the boundary value and its nearest neighbor in the adjacent partition. Closed range: a-1, a, b, b+1.",
    "3-VALUE (higher rigor or risk): per boundary value, the value and both neighbors. Closed range: a-1, a, a+1, b-1, b, b+1. It catches defects 2-value misses ('x <= 10' coded as 'x = 10'). Use it only when risk is high (see risk-based-prioritization) or the criteria demand rigor.",
    "DERIVE from the story/ACs:",
    "1. Find every numeric or ordered limit; state whether the limit value itself is valid, exactly as written ('up to 10' includes 10, 'under 10' does not).",
    "2. Write the boundary values and neighbors; each is one coverage item (kind: boundary), cited to its AC.",
    "3. Take the step between neighbors from the data type (1 unit, 1 cent, 1 day); if unknown, ask.",
    "COVERAGE = boundary values (2-value), or boundary values plus neighbors (3-value), exercised / total identified.",
    "MINIMUM CASES. 2-value: 4 per closed range, 2 per one-sided limit. 3-value: 6 and 3. Total = sum over all limits. Boundaries come in pairs across the edge; never emit one side only.",
    "RECORD: technique `boundary_value_analysis`; type `boundary`; techniqueRationale names the limit and the side ('upper limit 10, first invalid value 11').",
    "MISTAKES TO AVOID:",
    "- Testing the valid edge but not its neighbor in the invalid partition.",
    "- Guessing whether a limit is inclusive; ask when unclear.",
    "- Using mid-range values as 'boundaries', or repeating a boundary another limit already covers.",
  ].join("\n"),
  sources: ["4.2.1", "4.2.2"],
};
