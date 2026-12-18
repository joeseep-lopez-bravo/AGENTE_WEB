import { isIP } from "node:net";

/**
 * Which sites a run may visit (X-24, X-25, X-26). Pure functions plus an injected DNS resolver, so every rule is
 * testable without a network. Messages are Spanish for the person using the interface and name only the host
 * reduced to safe characters, never a full URL (a URL can carry a query with test data).
 */

export const ALLOWED_HOSTS_VARIABLE = "QA_AGENT_EXEC_ALLOWED_HOSTS";
/** The default is open mode: any public https site the person types (X-24, revised). */
export const OPEN_MODE_TOKEN = "*";
export const DEFAULT_ALLOWED_HOSTS = OPEN_MODE_TOKEN;
const MAX_ALLOWED_HOSTS = 20;
const MAX_HOST_NAME_LENGTH = 80;

/** Hosts literally listed as one of these may be reached over http and at a loopback address (X-24, X-25). */
const LOCAL_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1"]);

export interface AllowedHost {
  readonly host: string;
  /** Present when the entry lists a port. Without it only the default port of the scheme is allowed. */
  readonly port: number | undefined;
  /** `localhost` or `127.0.0.1`: http is allowed and loopback addresses are not refused. */
  readonly isLocal: boolean;
}

/**
 * What the setting means. `open`: any public https site the person types (the `*` entry), with navigation pinned to
 * the typed site. `hosts`: the explicit entries: in list mode (no `*`) they are the only sites; in open mode they are
 * extras that may also be navigated to, and the only way to reach localhost, http or another port.
 */
export interface HostPolicy {
  readonly open: boolean;
  readonly hosts: readonly AllowedHost[];
}

/** Raised when the allowlist setting is invalid. Messages never echo the offending entry. */
export class AllowedHostsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AllowedHostsError";
  }
}

/**
 * `*` (open mode), `host` or `host:port`, comma separated, for example `*,localhost`. An empty or missing value
 * means `*`. A list with no `*` keeps the old behavior: only those hosts.
 */
export function parseAllowedHosts(raw: string | undefined): HostPolicy {
  const text = raw === undefined || raw.trim() === "" ? DEFAULT_ALLOWED_HOSTS : raw;
  const entries = [...new Set(text.split(",").map((entry) => entry.trim().toLowerCase()).filter((entry) => entry !== ""))];
  if (entries.length > MAX_ALLOWED_HOSTS) {
    throw new AllowedHostsError(`${ALLOWED_HOSTS_VARIABLE} can list at most ${MAX_ALLOWED_HOSTS} entries.`);
  }
  let open = false;
  const hosts: AllowedHost[] = [];
  entries.forEach((entry, index) => {
    if (entry === OPEN_MODE_TOKEN) {
      open = true;
      return;
    }
    const match = /^([a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?)(?::(\d{1,5}))?$/.exec(entry);
    const port = match?.[3] === undefined ? undefined : Number(match[3]);
    if (match === null || (port !== undefined && (port < 1 || port > 65_535))) {
      throw new AllowedHostsError(
        `${ALLOWED_HOSTS_VARIABLE} entry ${index + 1} is not valid: use *, a host name or IPv4 address, optionally followed by :port, with no scheme, path or credentials.`,
      );
    }
    const host = match[1] as string;
    hosts.push({ host, port, isLocal: LOCAL_HOSTS.has(host) });
  });
  return { open, hosts };
}

/** How the explicit entries are shown to a person: `host` or `host:port`. */
export const describeAllowedHosts = (allowed: readonly AllowedHost[]): string[] =>
  allowed.map((entry) => (entry.port === undefined ? entry.host : `${entry.host}:${entry.port}`));

/** One line for the operator's terminal: the mode and the explicit entries. */
export function describeHostPolicy(policy: HostPolicy): string {
  const listed = describeAllowedHosts(policy.hosts).join(", ");
  if (!policy.open) return `Web execution is restricted to: ${listed}.`;
  return `Web execution is in open mode: any public https site${listed === "" ? "" : `, plus ${listed}`}. Private and internal addresses are refused.`;
}

export type BlockReason =
  | "invalid_url"
  | "not_http"
  | "credentials"
  | "host_not_allowed"
  | "https_required"
  | "port_not_allowed"
  | "address_forbidden"
  | "unresolvable"
  | "navigation_pinned";

export type UrlVerdict =
  | { readonly ok: true; readonly url: URL; readonly entry: AllowedHost }
  | { readonly ok: false; readonly reason: BlockReason; readonly message: string };

/** Resolves a host name to every IP address it has. Injected: production uses the system resolver. */
export type HostResolver = (hostname: string) => Promise<readonly string[]>;

const safeHost = (host: string): string => host.replace(/[^\w.-]/g, "?").slice(0, MAX_HOST_NAME_LENGTH);

function blocked(reason: BlockReason, message: string): UrlVerdict {
  return { ok: false, reason, message };
}

export function notAllowedHostMessage(host: string, allowed: readonly AllowedHost[]): string {
  return `El sitio «${safeHost(host)}» no está permitido para ejecutar pruebas. Sitios permitidos: ${describeAllowedHosts(allowed).join(", ")}.`;
}

/** The host without a leading `www.`: `example.com` and `www.example.com` are the same site for navigation. */
const hostFamily = (host: string): string => host.replace(/^www\./, "");

/** Everything about a URL that needs no network: scheme, credentials, host, scheme-per-host and port. */
export function checkUrlShape(rawUrl: string, policy: HostPolicy): UrlVerdict {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return blocked("invalid_url", "La dirección no es una URL válida.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return blocked("not_http", "Solo se pueden visitar direcciones http o https.");
  }
  if (url.username !== "" || url.password !== "") {
    return blocked("credentials", "La dirección no puede incluir usuario ni contraseña.");
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  const listed = policy.hosts.find((candidate) => candidate.host === host);
  // In open mode a host that is not listed is still a public https site on port 443: the DNS check decides the rest.
  const entry: AllowedHost | undefined = listed ?? (policy.open ? { host, port: undefined, isLocal: false } : undefined);
  if (entry === undefined) return blocked("host_not_allowed", notAllowedHostMessage(host, policy.hosts));
  if (url.protocol === "http:" && !entry.isLocal) {
    return blocked("https_required", `El sitio «${safeHost(host)}» solo se puede visitar por https.`);
  }
  const effectivePort = url.port !== "" ? Number(url.port) : url.protocol === "https:" ? 443 : 80;
  const expectedPort = entry.port ?? (url.protocol === "https:" ? 443 : 80);
  if (effectivePort !== expectedPort) {
    return blocked("port_not_allowed", `El puerto de «${safeHost(host)}» no está permitido: solo se admite el 443.`);
  }
  return { ok: true, url, entry };
}

function parseIPv4(address: string): number[] | undefined {
  const parts = address.split(".");
  if (parts.length !== 4) return undefined;
  const octets = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : NaN));
  return octets.every((octet) => octet >= 0 && octet <= 255) ? octets : undefined;
}

function isForbiddenIPv4(octets: readonly number[]): boolean {
  const [a = 0, b = 0, c = 0] = octets;
  return (
    a === 0 || // "this network"
    a === 10 ||
    (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
    a === 127 ||
    (a === 169 && b === 254) || // link-local, including the cloud metadata address 169.254.169.254
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224 // multicast, reserved and broadcast
  );
}

/** The eight 16-bit groups of an IPv6 address, or undefined if it is not valid. */
function parseIPv6(address: string): number[] | undefined {
  let text = address.toLowerCase().replace(/^\[|\]$/g, "");
  const zone = text.indexOf("%");
  if (zone !== -1) text = text.slice(0, zone);
  const embedded = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(text)?.[1];
  if (embedded !== undefined) {
    const octets = parseIPv4(embedded);
    if (octets === undefined) return undefined;
    const [a = 0, b = 0, c = 0, d = 0] = octets;
    text = `${text.slice(0, -embedded.length)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return undefined;
  const toGroups = (part: string) => (part === "" ? [] : part.split(":"));
  const head = toGroups(halves[0] ?? "");
  const tail = halves.length === 2 ? toGroups(halves[1] ?? "") : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? head.length !== 8 : missing < 1) return undefined;
  const groups = [...head, ...Array.from({ length: halves.length === 2 ? missing : 0 }, () => "0"), ...tail];
  if (groups.length !== 8 || !groups.every((group) => /^[0-9a-f]{1,4}$/.test(group))) return undefined;
  return groups.map((group) => parseInt(group, 16));
}

function isForbiddenIPv6(groups: readonly number[]): boolean {
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = groups;
  const firstFiveZero = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0;
  if (firstFiveZero && g5 === 0 && g6 === 0 && (g7 === 0 || g7 === 1)) return true; // :: and ::1
  const embeddedV4 = [g6 >> 8, g6 & 0xff, g7 >> 8, g7 & 0xff];
  // IPv4-mapped (::ffff:a.b.c.d), IPv4-compatible (::a.b.c.d) and NAT64 (64:ff9b::a.b.c.d) carry an IPv4 address.
  if (firstFiveZero && (g5 === 0xffff || g5 === 0)) return isForbiddenIPv4(embeddedV4);
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return isForbiddenIPv4(embeddedV4);
  return (
    (g0 & 0xfe00) === 0xfc00 || // unique local fc00::/7 (includes the AWS metadata address fd00:ec2::254)
    (g0 & 0xffc0) === 0xfe80 || // link-local fe80::/10
    (g0 & 0xff00) === 0xff00 || // multicast
    (g0 === 0x2001 && g1 === 0x0db8) // documentation
  );
}

/** Loopback, private, link-local, metadata, multicast and reserved addresses. An unparsable address counts as forbidden. */
export function isForbiddenAddress(address: string): boolean {
  const family = isIP(address.replace(/^\[|\]$/g, "").split("%")[0] ?? "");
  if (family === 4) {
    const octets = parseIPv4(address);
    return octets === undefined || isForbiddenIPv4(octets);
  }
  const groups = parseIPv6(address);
  return groups === undefined || isForbiddenIPv6(groups);
}

/** The full check of one URL: shape first, then every address its host resolves to (X-25). */
export async function checkUrl(rawUrl: string, policy: HostPolicy, resolver: HostResolver): Promise<UrlVerdict> {
  const shape = checkUrlShape(rawUrl, policy);
  if (!shape.ok) return shape;
  const host = shape.url.hostname.replace(/^\[|\]$/g, "");

  let addresses: readonly string[];
  if (isIP(host) !== 0) {
    addresses = [host];
  } else {
    try {
      addresses = await resolver(host);
    } catch {
      return blocked("unresolvable", `No se pudo resolver el sitio «${safeHost(host)}».`);
    }
    if (addresses.length === 0) return blocked("unresolvable", `No se pudo resolver el sitio «${safeHost(host)}».`);
  }
  // A host the operator listed as localhost is the one deliberate way to reach a loopback address.
  if (!shape.entry.isLocal && addresses.some(isForbiddenAddress)) {
    return blocked(
      "address_forbidden",
      `El sitio «${safeHost(host)}» apunta a una dirección interna o privada, que no está permitida.`,
    );
  }
  return shape;
}

/**
 * The checks the browser asks for, one run at a time. Each host is resolved once per run, so a page cannot make the
 * browser call a name that was never checked: in open mode that is every host the page touches, not only the typed
 * one. A verdict about the address is remembered; the shape is not, because it depends on the full URL.
 *
 * - `check`: any request (subresources included): the shape and the addresses of its host.
 * - `checkNavigation` and `checkShape`: the main frame. In open mode it must also stay on the typed site (with or
 *   without `www.`) or on a host the operator listed; anything else is `navigation_pinned` (X-26, revised).
 */
export function createUrlGuard(policy: HostPolicy, resolver: HostResolver, options: { readonly pinnedUrl?: string } = {}) {
  const addressVerdicts = new Map<string, Promise<UrlVerdict>>();
  let pinnedHost: string | undefined;
  if (options.pinnedUrl !== undefined) {
    try {
      pinnedHost = new URL(options.pinnedUrl).hostname.toLowerCase();
    } catch {
      pinnedHost = undefined;
    }
  }

  const pinned = (verdict: UrlVerdict): UrlVerdict => {
    if (!verdict.ok || !policy.open || pinnedHost === undefined) return verdict;
    const host = verdict.url.hostname.toLowerCase();
    if (hostFamily(host) === hostFamily(pinnedHost) || policy.hosts.some((entry) => entry.host === host)) return verdict;
    return blocked(
      "navigation_pinned",
      `Se bloqueó la navegación a «${safeHost(host)}»: solo se navega dentro de «${safeHost(pinnedHost)}». Si necesita permitir ese sitio, agréguelo a ${ALLOWED_HOSTS_VARIABLE} en el servidor.`,
    );
  };

  async function check(rawUrl: string): Promise<UrlVerdict> {
    const shape = checkUrlShape(rawUrl, policy);
    if (!shape.ok) return shape;
    const key = shape.url.hostname;
    let pending = addressVerdicts.get(key);
    if (pending === undefined) {
      pending = checkUrl(shape.url.origin, policy, resolver);
      addressVerdicts.set(key, pending);
    }
    const addressVerdict = await pending;
    return addressVerdict.ok ? shape : addressVerdict;
  }

  return {
    policy,
    /** Synchronous, for the page the main frame ended on: it must not wait on the network. */
    checkShape: (rawUrl: string): UrlVerdict => pinned(checkUrlShape(rawUrl, policy)),
    check,
    async checkNavigation(rawUrl: string): Promise<UrlVerdict> {
      return pinned(await check(rawUrl));
    },
  };
}

export type UrlGuard = ReturnType<typeof createUrlGuard>;
