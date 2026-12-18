import { afterEach, describe, expect, it, vi } from "vitest";
import { MODELS_ENDPOINT, createRestModelCatalog } from "./restModelCatalog";

const CATALOG = {
  default: "model-a",
  models: [
    { id: "model-a", label: "Model A", validated: true },
    { id: "model-b", label: "Model B", validated: false },
  ],
};

function respond(body: unknown, init: ResponseInit = { status: 200 }) {
  return vi.fn<typeof fetch>(() => Promise.resolve(new Response(JSON.stringify(body), init)));
}

const signal = () => new AbortController().signal;

afterEach(() => {
  vi.restoreAllMocks();
});

describe("REST model catalog (M-06)", () => {
  it("reads GET /api/models from the same origin, with no cookies and no HTTP cache", async () => {
    const fetchSpy = respond(CATALOG);
    const catalog = await createRestModelCatalog({ fetch: fetchSpy }).loadModels(signal());

    expect(catalog).toEqual(CATALOG);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0]!;
    expect(url).toBe(MODELS_ENDPOINT);
    expect(MODELS_ENDPOINT).toBe("/api/models");
    expect(init).toMatchObject({ method: "GET", credentials: "omit", cache: "no-store" });
    expect(init?.body).toBeUndefined();
  });

  it("keeps the order the server gave: the default first", async () => {
    const catalog = await createRestModelCatalog({ fetch: respond(CATALOG) }).loadModels(signal());
    expect(catalog?.models.map((model) => model.id)).toEqual(["model-a", "model-b"]);
    expect(catalog?.models[0]?.id).toBe(catalog?.default);
  });

  it("gives null when the network fails", async () => {
    const failing = vi.fn<typeof fetch>(() => Promise.reject(new TypeError("Failed to fetch")));
    expect(await createRestModelCatalog({ fetch: failing }).loadModels(signal())).toBeNull();
  });

  it("gives null when the request is aborted", async () => {
    const controller = new AbortController();
    const aborting = vi.fn<typeof fetch>(() => Promise.reject(new DOMException("aborted", "AbortError")));
    controller.abort();
    expect(await createRestModelCatalog({ fetch: aborting }).loadModels(controller.signal)).toBeNull();
  });

  it("gives null for a status other than 200, even with a valid body", async () => {
    expect(await createRestModelCatalog({ fetch: respond(CATALOG, { status: 500 }) }).loadModels(signal())).toBeNull();
    expect(await createRestModelCatalog({ fetch: respond(CATALOG, { status: 204 }) }).loadModels(signal())).toBeNull();
  });

  it("gives null when the body is not JSON", async () => {
    const html = vi.fn<typeof fetch>(() => Promise.resolve(new Response("<html>bad gateway</html>", { status: 200 })));
    expect(await createRestModelCatalog({ fetch: html }).loadModels(signal())).toBeNull();
  });

  it.each<[string, unknown]>([
    ["not an object", ["model-a"]],
    ["no default", { models: CATALOG.models }],
    ["no models", { default: "model-a" }],
    ["an empty list", { default: "model-a", models: [] }],
    ["an unknown key", { ...CATALOG, extra: true }],
    ["an unknown key in a model", { default: "model-a", models: [{ ...CATALOG.models[0], extra: 1 }] }],
    ["validated as text", { default: "model-a", models: [{ id: "model-a", label: "A", validated: "yes" }] }],
    ["a missing label", { default: "model-a", models: [{ id: "model-a", validated: true }] }],
    ["an id with spaces or markup", { default: "a b", models: [{ id: "a b", label: "A", validated: true }] }],
    ["a default that the list does not have", { default: "model-z", models: CATALOG.models }],
    ["a repeated id", { default: "model-a", models: [CATALOG.models[0], CATALOG.models[0]] }],
  ])("gives null for a body with %s", async (_name, body) => {
    expect(await createRestModelCatalog({ fetch: respond(body) }).loadModels(signal())).toBeNull();
  });
});
