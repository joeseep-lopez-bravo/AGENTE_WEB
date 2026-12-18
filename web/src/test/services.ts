import { vi } from "vitest";
import type { ReviewRequest } from "@contract";
import type { ReviewService } from "../features/review";

/** A service whose `improve` and `verify` never settle, for tests that only exercise `review`. */
export function serviceOf(review: ReviewService["review"]): ReviewService {
  const never = () => new Promise<unknown>(() => undefined);
  return { review, improve: never, verify: never };
}

/** A service that answers with each body in turn (the last one repeats) and records every request it receives. */
export function sequenceService(...bodies: unknown[]) {
  const calls: ReviewRequest[] = [];
  const review = vi.fn<ReviewService["review"]>((request) => {
    calls.push(request);
    const body = bodies[Math.min(calls.length - 1, bodies.length - 1)];
    return Promise.resolve(structuredClone(body));
  });
  return { service: serviceOf(review), review, calls };
}

/** A service whose `review` answers every request with `body`, the way a `full` review does: test cases come with the first result. */
export function fullResponseService(body: unknown): ReviewService {
  return serviceOf(() => Promise.resolve(structuredClone(body)));
}
