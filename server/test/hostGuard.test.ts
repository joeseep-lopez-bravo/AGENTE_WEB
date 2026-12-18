import { describe, expect, it } from "vitest";
import {
  AllowedHostsError,
  checkUrl,
  checkUrlShape,
  createUrlGuard,
  describeAllowedHosts,
  isForbiddenAddress,
  parseAllowedHosts,
  type HostResolver,
} from "../src/browser/hostGuard.js";

const PUBLIC_IP = "93.184.216.34";
const resolverFor = (table: Record<string, string[]>): HostResolver => async (host) => {
  const addresses = table[host];
  if (addresses === undefined) throw new Error("ENOTFOUND");
  return addresses;
};

// List mode: the explicit hosts only (the behavior before open mode existed).
const defaults = parseAllowedHosts("www.saucedemo.com");
const withLocal = parseAllowedHosts("www.saucedemo.com, localhost:3000, 127.0.0.1, shop.example.test:8443");
const open = parseAllowedHosts(undefined);
const openWithLocal = parseAllowedHosts("*,localhost");

describe("parseAllowedHosts (X-24, revised)", () => {
  it("defaults to open mode: any public site, with no explicit entries", () => {
    expect(open).toEqual({ open: true, hosts: [] });
    expect(parseAllowedHosts("  ")).toEqual(open);
    expect(parseAllowedHosts("*")).toEqual(open);
  });

  it("a list without * is list mode, and * can be combined with explicit extras", () => {
    expect(defaults).toEqual({ open: false, hosts: [{ host: "www.saucedemo.com", port: undefined, isLocal: false }] });
    expect(openWithLocal).toEqual({ open: true, hosts: [{ host: "localhost", port: undefined, isLocal: true }] });
  });

  it("reads a comma list with ports, in lower case, and marks only localhost and 127.0.0.1 as local", () => {
    expect(withLocal.hosts.map((entry) => [entry.host, entry.port, entry.isLocal])).toEqual([
      ["www.saucedemo.com", undefined, false],
      ["localhost", 3000, true],
      ["127.0.0.1", undefined, true],
      ["shop.example.test", 8443, false],
    ]);
    expect(describeAllowedHosts(withLocal.hosts)).toEqual(["www.saucedemo.com", "localhost:3000", "127.0.0.1", "shop.example.test:8443"]);
    expect(parseAllowedHosts("WWW.Example.TEST").hosts[0]?.host).toBe("www.example.test");
  });

  it.each(["https://a.test", "a.test/path", "user@a.test", "a.test:0", "a.test:70000", "a b", "*.a.test", "-a.test"])(
    "refuses the entry %s without echoing it",
    (entry) => {
      let message = "";
      try {
        parseAllowedHosts(`ok.test, ${entry}`);
      } catch (error) {
        expect(error).toBeInstanceOf(AllowedHostsError);
        message = (error as Error).message;
      }
      expect(message).toContain("entry 2");
      expect(message).not.toContain(entry);
    },
  );

  it("refuses more than 20 entries", () => {
    const many = Array.from({ length: 21 }, (_, index) => `h${index}.test`).join(",");
    expect(() => parseAllowedHosts(many)).toThrow(AllowedHostsError);
  });
});

describe("checkUrlShape", () => {
  it.each([
    ["an allowed https URL", "https://www.saucedemo.com/inventory.html?x=1#top", true],
    ["a host with a different case", "https://WWW.SAUCEDEMO.COM/", true],
    ["a trailing dot on the host", "https://www.saucedemo.com./", true],
    ["an explicit default port", "https://www.saucedemo.com:443/", true],
    ["an allowlist entry with its port", "https://shop.example.test:8443/", true],
    ["http for a local entry with its port", "http://localhost:3000/app", true],
    ["https for a local entry with its port", "https://localhost:3000/", true],
    ["http for the 127.0.0.1 entry", "http://127.0.0.1/", true],
  ])("accepts %s", (_name, url, ok) => {
    expect(checkUrlShape(url, withLocal).ok).toBe(ok);
  });

  it.each([
    ["host_not_allowed", "a host that is not listed", "https://evil.example/"],
    ["host_not_allowed", "a look-alike host", "https://www.saucedemo.com.evil.example/"],
    ["host_not_allowed", "a subdomain of an allowed host", "https://api.www.saucedemo.com/"],
    ["host_not_allowed", "an IP literal that is not listed", "https://93.184.216.34/"],
    ["port_not_allowed", "a decimal IP that normalizes to 127.0.0.1, on a port that is not listed for it", "http://2130706433:3000/"],
    ["https_required", "http for a public host", "http://www.saucedemo.com/"],
    ["https_required", "http for a host with a port but not local", "http://shop.example.test:8443/"],
    ["port_not_allowed", "a port that is not 443", "https://www.saucedemo.com:8443/"],
    ["port_not_allowed", "another port than the one listed", "https://shop.example.test:9000/"],
    ["port_not_allowed", "a local entry on an unlisted port", "http://localhost:4000/"],
    ["credentials", "a user in the URL", "https://user@www.saucedemo.com/"],
    ["credentials", "a user and password in the URL", "https://user:pw@www.saucedemo.com/"],
    ["not_http", "a file URL", "file:///etc/passwd"],
    ["not_http", "a data URL", "data:text/html,<script>alert(1)</script>"],
    ["not_http", "a javascript URL", "javascript:alert(1)"],
    ["not_http", "a websocket URL", "wss://www.saucedemo.com/"],
    ["invalid_url", "something that is not a URL", "not a url"],
  ])("refuses (%s) %s", (reason, _name, url) => {
    const verdict = checkUrlShape(url, withLocal);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.reason).toBe(reason);
  });

  it("explains in Spanish, naming the allowed sites and nothing else from the URL", () => {
    const verdict = checkUrlShape("https://evil.example/path?token=SECRET-1", defaults);
    expect(verdict.ok).toBe(false);
    if (verdict.ok) return;
    expect(verdict.message).toBe("El sitio «evil.example» no está permitido para ejecutar pruebas. Sitios permitidos: www.saucedemo.com.");
    expect(verdict.message).not.toContain("SECRET-1");
  });
});

describe("isForbiddenAddress (X-25)", () => {
  it.each([
    "127.0.0.1", "127.8.9.10", "10.0.0.1", "10.255.255.255", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254",
    "169.254.0.1", "0.0.0.0", "100.64.0.1", "224.0.0.1", "255.255.255.255", "::1", "::", "fc00::1", "fd00:ec2::254", "fe80::1",
    "febf::1", "ff02::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:10.1.2.3", "::ffff:169.254.169.254", "::127.0.0.1",
    "64:ff9b::7f00:1", "[::1]", "fe80::1%eth0", "not-an-ip", "1.2.3",
  ])("refuses %s", (address) => {
    expect(isForbiddenAddress(address)).toBe(true);
  });

  it.each(["93.184.216.34", "8.8.8.8", "172.15.0.1", "172.32.0.1", "11.0.0.1", "192.169.0.1", "2606:2800:220:1:248:1893:25c8:1946", "::ffff:8.8.8.8", "2001:4860:4860::8888"])(
    "accepts the public address %s",
    (address) => {
      expect(isForbiddenAddress(address)).toBe(false);
    },
  );
});

describe("checkUrl: DNS answer (X-25)", () => {
  it("accepts a host whose every address is public", async () => {
    const verdict = await checkUrl("https://www.saucedemo.com/", defaults, resolverFor({ "www.saucedemo.com": [PUBLIC_IP, "2606:2800:220:1:248:1893:25c8:1946"] }));
    expect(verdict.ok).toBe(true);
  });

  it.each([
    ["loopback", ["127.0.0.1"]],
    ["private 10/8", ["10.1.2.3"]],
    ["private 172.16/12", ["172.20.0.5"]],
    ["private 192.168/16", ["192.168.0.10"]],
    ["link-local and metadata", ["169.254.169.254"]],
    ["IPv6 loopback", ["::1"]],
    ["IPv6 unique local", ["fd12:3456::1"]],
    ["IPv6 link-local", ["fe80::1"]],
    ["IPv4-mapped IPv6 loopback", ["::ffff:127.0.0.1"]],
    ["one private address among public ones (DNS rebinding style)", [PUBLIC_IP, "10.0.0.7"]],
  ])("refuses a name that resolves to %s", async (_name, addresses) => {
    const verdict = await checkUrl("https://www.saucedemo.com/", defaults, resolverFor({ "www.saucedemo.com": addresses }));
    expect(verdict).toMatchObject({ ok: false, reason: "address_forbidden" });
  });

  it("refuses a name that does not resolve, or resolves to nothing", async () => {
    expect(await checkUrl("https://www.saucedemo.com/", defaults, resolverFor({}))).toMatchObject({ ok: false, reason: "unresolvable" });
    expect(await checkUrl("https://www.saucedemo.com/", defaults, resolverFor({ "www.saucedemo.com": [] }))).toMatchObject({ ok: false, reason: "unresolvable" });
  });

  it("lets an entry listed as localhost reach loopback, and nothing else", async () => {
    const resolver = resolverFor({ localhost: ["127.0.0.1", "::1"], "www.saucedemo.com": ["127.0.0.1"] });
    expect((await checkUrl("http://localhost:3000/", withLocal, resolver)).ok).toBe(true);
    expect((await checkUrl("http://127.0.0.1/", withLocal, resolver)).ok).toBe(true);
    expect(await checkUrl("https://www.saucedemo.com/", withLocal, resolver)).toMatchObject({ ok: false, reason: "address_forbidden" });
  });

  it("an IP literal that is listed is still checked, unless it is the local one", async () => {
    const listed = parseAllowedHosts("10.1.2.3, 93.184.216.34");
    const never: HostResolver = async () => {
      throw new Error("the resolver must not be used for an IP literal");
    };
    expect(await checkUrl("https://10.1.2.3/", listed, never)).toMatchObject({ ok: false, reason: "address_forbidden" });
    expect((await checkUrl("https://93.184.216.34/", listed, never)).ok).toBe(true);
  });
});

describe("createUrlGuard: what the browser requests (X-26)", () => {
  it("blocks a request to a host that is not allowed, a redirect target included, and resolves each host once", async () => {
    let lookups = 0;
    const guard = createUrlGuard(defaults, async () => {
      lookups += 1;
      return [PUBLIC_IP];
    });
    expect((await guard.check("https://www.saucedemo.com/a")).ok).toBe(true);
    expect((await guard.check("https://www.saucedemo.com/b?x=1")).ok).toBe(true);
    expect(await guard.check("https://evil.example/redirected-here")).toMatchObject({ ok: false, reason: "host_not_allowed" });
    expect(await guard.check("http://www.saucedemo.com/downgrade")).toMatchObject({ ok: false, reason: "https_required" });
    expect(lookups).toBe(1);
  });

  it("refuses an allowed name that later resolves to a private address", async () => {
    const guard = createUrlGuard(defaults, async () => ["10.0.0.9"]);
    expect(await guard.check("https://www.saucedemo.com/")).toMatchObject({ ok: false, reason: "address_forbidden" });
  });

  it("list mode does not pin navigation: every listed host may be navigated to", async () => {
    const guard = createUrlGuard(parseAllowedHosts("a.test, b.test"), async () => [PUBLIC_IP], { pinnedUrl: "https://a.test/" });
    expect((await guard.checkNavigation("https://b.test/")).ok).toBe(true);
  });
});

describe("open mode (X-24, X-25, X-26 revised)", () => {
  const publicResolver = resolverFor({ "example.com": [PUBLIC_IP], "www.example.com": [PUBLIC_IP], "cdn.example.net": [PUBLIC_IP], "internal.example.net": ["10.0.0.7"], localhost: ["127.0.0.1", "::1"] });

  it.each([
    ["any public https host", "https://example.com/path?q=1", true],
    ["a www host", "https://www.example.com/", true],
    ["an explicit default port", "https://example.com:443/", true],
    ["a public IP literal (the addresses are checked next)", "https://93.184.216.34/", true],
    ["http", "http://example.com/", false],
    ["credentials in the URL", "https://user:pw@example.com/", false],
    ["a port that is not 443", "https://example.com:8443/", false],
    ["a scheme that is not http(s)", "ftp://example.com/", false],
    ["a data URL", "data:text/html,x", false],
    ["text that is not a URL", "example", false],
  ])("shape: %s", (_name, url, ok) => {
    expect(checkUrlShape(url, open).ok).toBe(ok);
  });

  it("names the reason for each refusal without echoing the credentials", () => {
    const reason = (url: string) => {
      const verdict = checkUrlShape(url, open);
      return verdict.ok ? "ok" : verdict.reason;
    };
    expect(reason("http://example.com/")).toBe("https_required");
    expect(reason("https://user:SECRET-PW@example.com/")).toBe("credentials");
    expect(reason("https://example.com:8443/")).toBe("port_not_allowed");
    const verdict = checkUrlShape("https://user:SECRET-PW@example.com/", open);
    expect(verdict.ok ? "" : verdict.message).not.toContain("SECRET-PW");
  });

  it("accepts a public site and refuses internal addresses after DNS, IP literals and IPv4-mapped IPv6 included", async () => {
    expect((await checkUrl("https://example.com/", open, publicResolver)).ok).toBe(true);
    for (const url of ["https://internal.example.net/", "https://127.0.0.1/", "https://10.1.2.3/", "https://169.254.169.254/latest/meta-data", "https://[::1]/", "https://[::ffff:7f00:1]/", "https://[fd00:ec2::254]/"]) {
      expect(await checkUrl(url, open, publicResolver), url).toMatchObject({ ok: false, reason: "address_forbidden" });
    }
    expect(await checkUrl("https://unknown.example.org/", open, publicResolver)).toMatchObject({ ok: false, reason: "unresolvable" });
  });

  it("* alone never allows localhost, http or a private address; *,localhost allows only the explicit local entry", async () => {
    expect(await checkUrl("https://localhost/", open, publicResolver)).toMatchObject({ ok: false, reason: "address_forbidden" });
    expect(await checkUrl("http://localhost/", open, publicResolver)).toMatchObject({ ok: false, reason: "https_required" });
    expect(await checkUrl("http://127.0.0.1:3000/", open, publicResolver)).toMatchObject({ ok: false });

    expect((await checkUrl("http://localhost/", openWithLocal, publicResolver)).ok).toBe(true);
    expect((await checkUrl("https://example.com/", openWithLocal, publicResolver)).ok).toBe(true);
    // The extra does not open the door to other loopback names or private addresses.
    expect(await checkUrl("https://internal.example.net/", openWithLocal, publicResolver)).toMatchObject({ ok: false, reason: "address_forbidden" });
    expect(await checkUrl("http://127.0.0.1/", openWithLocal, publicResolver)).toMatchObject({ ok: false });
  });

  it("per request: another public host (a CDN) loads, a host that resolves to a private address does not, each host is resolved once", async () => {
    let lookups = 0;
    const counting: HostResolver = async (host) => {
      lookups += 1;
      return publicResolver(host);
    };
    const guard = createUrlGuard(open, counting, { pinnedUrl: "https://example.com/" });
    expect((await guard.check("https://cdn.example.net/app.js")).ok).toBe(true);
    expect((await guard.check("https://cdn.example.net/font.woff")).ok).toBe(true);
    expect(await guard.check("https://internal.example.net/api")).toMatchObject({ ok: false, reason: "address_forbidden" });
    expect(await guard.check("http://cdn.example.net/insecure.js")).toMatchObject({ ok: false, reason: "https_required" });
    expect(lookups).toBe(2);
  });

  it("the main frame stays on the typed site, with or without www, and a listed extra may be navigated to", async () => {
    const guard = createUrlGuard(parseAllowedHosts("*,shop.example.net"), resolverFor({ "example.com": [PUBLIC_IP], "www.example.com": [PUBLIC_IP], "other.org": [PUBLIC_IP], "shop.example.net": [PUBLIC_IP] }), {
      pinnedUrl: "https://example.com/start",
    });
    expect((await guard.checkNavigation("https://example.com/next")).ok).toBe(true);
    expect((await guard.checkNavigation("https://www.example.com/next")).ok).toBe(true);
    expect((await guard.checkNavigation("https://shop.example.net/")).ok).toBe(true);

    const refused = await guard.checkNavigation("https://other.org/landing?token=SECRET");
    expect(refused).toMatchObject({ ok: false, reason: "navigation_pinned" });
    const message = refused.ok ? "" : refused.message;
    expect(message).toContain("«other.org»");
    expect(message).toContain("«example.com»");
    expect(message).toContain("QA_AGENT_EXEC_ALLOWED_HOSTS");
    expect(message).not.toContain("SECRET");

    const typedWithWww = createUrlGuard(open, publicResolver, { pinnedUrl: "https://www.example.com/" });
    expect((await typedWithWww.checkNavigation("https://example.com/")).ok).toBe(true);
    expect(typedWithWww.checkShape("https://example.com/x").ok).toBe(true);
    expect(typedWithWww.checkShape("https://cdn.example.net/").ok).toBe(false);
  });
});
