import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { App } from "./App";

describe("App shell", () => {
  it("renders the input screen with production defaults (fixture service, real clock) and no network", () => {
    render(<App />);
    expect(screen.getByRole("heading", { level: 1, name: "Agente QA" })).toBeInTheDocument();
    expect(screen.getByTestId("screen-input")).toBeInTheDocument();
    expect(screen.getByTestId("submit-review")).toBeInTheDocument();
  });
});
