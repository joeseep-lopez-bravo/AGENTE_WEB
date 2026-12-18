import type { ErrorCode } from "@hackaton/qa-agent";
import type { ContractResponse } from "./ports.js";

/**
 * One line per HTTP request. Bodies, query strings, story text and credentials are never part of it:
 * `reviewStatus` is only the outcome class of a review, improvement or verification (completed, blocked or
 * failed), and `errorCode` the code of a failure. Failure messages are not logged.
 */
export interface AccessLogEntry {
  readonly method: string;
  readonly path: string;
  readonly statusCode: number;
  readonly durationMs: number;
  readonly reviewStatus?: ContractResponse["status"];
  readonly errorCode?: ErrorCode;
}

export type AccessLogger = (entry: AccessLogEntry) => void;

export const consoleAccessLog: AccessLogger = (entry) => {
  console.log(JSON.stringify(entry));
};
