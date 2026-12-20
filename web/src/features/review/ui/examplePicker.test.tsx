import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { EXAMPLE_STORIES } from "../../../fixtures";
import { openInputOptions, renderApp, runToCases } from "../../../test/renderApp";

/**
 * The product's own picker: the SauceDemo examples, from basic to advanced. (The other tests inject the stories the
 * recorded fixtures quote; these ones use the real list.)
 */
describe("W-04: the SauceDemo example picker", () => {
  it("lists the six examples in order, each label starting with its level", async () => {
    const { user } = renderApp({ examples: EXAMPLE_STORIES });
    await openInputOptions(user);
    const buttons = EXAMPLE_STORIES.map((example) => screen.getByTestId(`load-example-${example.id}`));
    expect(buttons.map((button) => button.textContent)).toEqual([
      "Básico - Inicio de sesión exitoso en SauceDemo",
      "Básico - Errores de inicio de sesión en SauceDemo",
      "Intermedio - Cierre de sesión y acceso sin autenticar en SauceDemo",
      "Intermedio - Catálogo: ordenar productos y usar el carrito en SauceDemo",
      "Avanzado - Validación de los datos de envío del checkout en SauceDemo",
      "Avanzado - Compra completa con resumen de importes en SauceDemo",
    ]);
    expect(within(screen.getByTestId("review-form")).queryByTestId("load-example-discount-rules")).not.toBeInTheDocument();
  });

  it.each(EXAMPLE_STORIES.map((example) => [example.id, example] as const))(
    "%s: clicking it fills the title, the story, every criterion and the context",
    async (_id, example) => {
      const { user } = renderApp({ examples: EXAMPLE_STORIES });
      await openInputOptions(user);
      await user.click(screen.getByTestId(`load-example-${example.id}`));
      expect(screen.getByTestId("input-title")).toHaveValue(example.request.title);
      expect(screen.getByTestId("input-story")).toHaveValue(example.request.story);
      expect(screen.getByTestId("input-context")).toHaveValue(example.request.context ?? "");
      example.request.acceptanceCriteria.forEach((criterion, index) => {
        expect(screen.getByTestId(`criterion-${index + 1}-text`)).toHaveValue(criterion.text);
      });
      expect(screen.queryByTestId(`criterion-${example.request.acceptanceCriteria.length + 1}-text`)).not.toBeInTheDocument();
    },
  );

  it("dev mode still works: the advanced example with its simulated scenario ends in 10 cases", async () => {
    const harness = renderApp({ examples: EXAMPLE_STORIES, scenario: "completed-saucedemo-advanced" });
    await runToCases(harness, "saucedemo-compra-completa");
    expect(screen.getByTestId("test-case-tc-010")).toBeInTheDocument();
    expect(screen.queryByTestId("test-case-tc-011")).not.toBeInTheDocument();
    expect(screen.getByTestId("test-case-tc-008")).toHaveTextContent("Finish muestra la confirmación del pedido");
  });

  it("dev mode still works: the basic example with its simulated scenario ends in 4 cases", async () => {
    const harness = renderApp({ examples: EXAMPLE_STORIES, scenario: "completed-saucedemo-basic" });
    await runToCases(harness, "saucedemo-login-exitoso");
    expect(screen.getByTestId("test-case-tc-004")).toBeInTheDocument();
    expect(screen.queryByTestId("test-case-tc-005")).not.toBeInTheDocument();
  });
});
