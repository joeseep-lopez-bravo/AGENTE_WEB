import type { IcaMessage } from "../ica/index.js";

/**
 * Builds the system and user messages of a chain operation. The input travels as JSON between tags, as data.
 * Escaping "<" keeps human text from spoofing the closing tag of the data block.
 */
export function buildDataMessages(options: {
  system: string;
  instruction: string;
  tag: string;
  input: unknown;
  runTag: string | undefined;
}): IcaMessage[] {
  const data = JSON.stringify(options.input, null, 2).replaceAll("<", "\\u003c");
  // ICA caches identical requests; evaluations add a tag so repeated runs are real, independent calls.
  const run =
    options.runTag === undefined ? "" : `\nEvaluation run tag: ${options.runTag}. It has no meaning for the task.`;
  return [
    { role: "system", content: options.system },
    {
      role: "user",
      content: `${options.instruction}\n<${options.tag}>\n${data}\n</${options.tag}>${run}`,
    },
  ];
}
