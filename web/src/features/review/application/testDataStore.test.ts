import { describe, expect, it, vi } from "vitest";
import { createTestDataStore } from "./testDataStore";

describe("the session's test data store (X-82)", () => {
  it("starts empty, replaces the list, copies what it is given and clears", () => {
    const store = createTestDataStore();
    expect(store.getState()).toEqual([]);
    const entries = [{ name: "a", value: "1" }];
    store.set(entries);
    expect(store.getState()).toEqual(entries);
    expect(store.getState()).not.toBe(entries);
    store.clear();
    expect(store.getState()).toEqual([]);
  });

  it("notifies only when the list really changes, and stops after unsubscribing", () => {
    const store = createTestDataStore();
    const listener = vi.fn();
    const stop = store.subscribe(listener);
    store.set([{ name: "a", value: "1" }]);
    store.set([{ name: "a", value: "1" }]);
    expect(listener).toHaveBeenCalledTimes(1);
    store.set([{ name: "a", value: "2" }]);
    store.clear();
    store.clear();
    expect(listener).toHaveBeenCalledTimes(3);
    stop();
    store.set([{ name: "b", value: "1" }]);
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it("keeps a stable reference while nothing changes, so a subscribed view does not re-render", () => {
    const store = createTestDataStore();
    const first = store.getState();
    store.clear();
    expect(store.getState()).toBe(first);
    store.set([{ name: "a", value: "1" }]);
    const second = store.getState();
    store.set([{ name: "a", value: "1" }]);
    expect(store.getState()).toBe(second);
  });
});
