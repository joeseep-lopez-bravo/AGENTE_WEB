import { act, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { App } from "./App";
import type { ReviewService } from "./features/review";
import { serviceOf } from "./test/services";

// In a production build `createDevFixtures` is null (see devFixtures.ts). This file runs the app as if it were.
vi.mock("./devFixtures", () => ({ createDevFixtures: null }));

describe("the app in a production build", () => {
  it("refuses to start without a review service instead of falling back to fixtures", () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(() => render(<App />)).toThrow(/ReviewService is required/);
    quiet.mockRestore();
  });

  it("starts with the REST service, shows no demonstration notice and offers no scenario selector", () => {
    const service: ReviewService = serviceOf(() => new Promise(() => undefined));
    render(<App service={service} showScenarioSelector={false} />);
    expect(screen.getByTestId("screen-input")).toBeInTheDocument();
    expect(screen.queryByTestId("demo-mode-notice")).not.toBeInTheDocument();
    expect(screen.queryByTestId("scenario-selector-panel")).not.toBeInTheDocument();
  });

  it("offers no model choice without a real catalog: the fake list of the fixtures does not exist there (M-09)", async () => {
    render(<App service={serviceOf(() => new Promise(() => undefined))} showScenarioSelector={false} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByTestId("input-model")).not.toBeInTheDocument();
  });
});
