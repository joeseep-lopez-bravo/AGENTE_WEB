import { ReviewRequestSchema, type ReviewRequest } from "@contract";
import saucedemoLoginExitoso from "./stories/saucedemo-login-exitoso.json";
import saucedemoErroresLogin from "./stories/saucedemo-errores-login.json";
import saucedemoLogoutAcceso from "./stories/saucedemo-logout-acceso.json";
import saucedemoCatalogoCarrito from "./stories/saucedemo-catalogo-carrito.json";
import saucedemoCheckoutDatos from "./stories/saucedemo-checkout-datos.json";
import saucedemoCompraCompleta from "./stories/saucedemo-compra-completa.json";

export interface ExampleStory {
  readonly id: string;
  /** Spanish label for the "cargar ejemplo" picker (W-04). It starts with the level: Básico, Intermedio or Avanzado. */
  readonly label: string;
  readonly request: ReviewRequest;
}

/**
 * Example stories for W-04: the public practice site https://www.saucedemo.com/, from a basic story to an advanced
 * one. Every behavior and every message text in them was observed on the live site. They fit within the W-02 limits
 * as they are, and are the only stories a person is offered.
 */
export const EXAMPLE_STORIES: readonly ExampleStory[] = [
  {
    id: "saucedemo-login-exitoso",
    label: "Básico - Inicio de sesión exitoso en SauceDemo",
    request: ReviewRequestSchema.parse(saucedemoLoginExitoso),
  },
  {
    id: "saucedemo-errores-login",
    label: "Básico - Errores de inicio de sesión en SauceDemo",
    request: ReviewRequestSchema.parse(saucedemoErroresLogin),
  },
  {
    id: "saucedemo-logout-acceso",
    label: "Intermedio - Cierre de sesión y acceso sin autenticar en SauceDemo",
    request: ReviewRequestSchema.parse(saucedemoLogoutAcceso),
  },
  {
    id: "saucedemo-catalogo-carrito",
    label: "Intermedio - Catálogo: ordenar productos y usar el carrito en SauceDemo",
    request: ReviewRequestSchema.parse(saucedemoCatalogoCarrito),
  },
  {
    id: "saucedemo-checkout-datos",
    label: "Avanzado - Validación de los datos de envío del checkout en SauceDemo",
    request: ReviewRequestSchema.parse(saucedemoCheckoutDatos),
  },
  {
    id: "saucedemo-compra-completa",
    label: "Avanzado - Compra completa con resumen de importes en SauceDemo",
    request: ReviewRequestSchema.parse(saucedemoCompraCompleta),
  },
];

export function getExampleStory(id: ExampleStory["id"]): ReviewRequest {
  const story = EXAMPLE_STORIES.find((item) => item.id === id);
  if (story === undefined) {
    throw new Error(`Unknown example story: ${id}`);
  }
  return story.request;
}
