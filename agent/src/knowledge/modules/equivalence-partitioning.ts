import type { KnowledgeModule } from "../types.js";

export const EquivalencePartitioning: KnowledgeModule = {
  id: "equivalence-partitioning",
  title: "Equivalence partitioning",
  appliesWhen: "An input, output or parameter takes values that the rules treat in groups: ranges, lists of allowed values, formats, lengths, types, required or optional fields.",
  tokensEstimate: 424,
  content: [
    "IDEA. Split the values of a data element into equivalence partitions: all values of a partition are processed the same way, so one value per partition is enough.",
    "PARTITIONS. Valid ones hold values the story accepts; invalid ones hold values it rejects or leaves undefined. They must not overlap or be empty. They apply to inputs, outputs, configuration and time values.",
    "DERIVE from the story/ACs:",
    "1. List each data element the criteria mention.",
    "2. For each, write the valid partition(s) and the invalid ones the text implies (below range, above range, wrong type or format, empty).",
    "3. Each partition is one coverage item (kind: partition), cited to its AC.",
    "COVERAGE = partitions exercised by at least one case / total partitions identified (invalid ones included).",
    "MINIMUM CASES. One per partition: k partitions, k cases; with several elements, the sum of their partitions. Practice (not from the syllabus): keep other inputs at typical valid values and put only ONE invalid value per case, so a failure is attributable.",
    "Covering each partition once ignores combinations of partitions; when rules combine inputs, use decision-table.",
    "RECORD: technique `equivalence_partitioning`; techniqueRationale names the data element and partition ('invalid: age above the stated maximum'). Valid partition = positive; invalid = negative.",
    "If a limit between partitions is a stated number, add boundary-value-analysis; if the number is missing, ask, do not invent it.",
    "MISTAKES TO AVOID:",
    "- Skipping invalid partitions, or putting two invalid values in one case.",
    "- Several cases for one partition with different data (redundancy).",
    "- Inventing partitions (a maximum length, an allowed set) the input never states.",
  ].join("\n"),
  sources: ["4.1", "4.2.1"],
};
