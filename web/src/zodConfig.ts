import { z } from "zod";

// The server sends a strict Content-Security-Policy without 'unsafe-eval'. Zod probes `new Function` to
// compile faster validators; the probe is caught, but the browser still reports it as a CSP violation.
// Turning the compiled path off avoids the violation. The schemas are small, so validation stays instant.
// This module must be imported before any module that parses with the contract schemas.
z.config({ jitless: true });
