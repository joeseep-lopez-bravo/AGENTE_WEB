/**
 * The one place where request body limits are set.
 *
 * The three operation routes (review, improve, verify) carry findings, answers and, in `cases` mode, the whole
 * closed story, so they accept up to 256 KB. Every other route (health, static files, unknown paths) keeps the
 * smaller default: it takes no body worth reading.
 */
export const OPERATION_BODY_LIMIT_BYTES = 256 * 1024;
export const DEFAULT_BODY_LIMIT_BYTES = 64 * 1024;

export const OPERATION_BODY_LIMIT_LABEL = `${OPERATION_BODY_LIMIT_BYTES / 1024} KB`;
