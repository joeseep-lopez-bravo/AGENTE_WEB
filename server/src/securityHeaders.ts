import type { FastifyInstance } from "fastify";

/**
 * The page and the API share one origin, so nothing is allowed to talk to anything else:
 * scripts, styles and requests stay on 'self', and the page cannot be framed.
 */
export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "Content-Security-Policy":
    "default-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};

export function isApiPath(pathname: string): boolean {
  return pathname === "/api" || pathname.startsWith("/api/");
}

export function pathnameOf(url: string): string {
  const queryStart = url.indexOf("?");
  return queryStart === -1 ? url : url.slice(0, queryStart);
}

/** Adds the security headers to every response, and forbids caching API responses (they hold the user's story). */
export function registerSecurityHeaders(app: FastifyInstance): void {
  app.addHook("onSend", async (request, reply, payload) => {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      reply.header(name, value);
    }
    if (isApiPath(pathnameOf(request.url))) {
      reply.header("Cache-Control", "no-store");
    }
    return payload;
  });
}
