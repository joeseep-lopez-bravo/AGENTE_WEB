import type { ExampleStory } from "../features/review";
import { recordedDiscountRulesRequest, recordedLoginAmbiguousRequest, recordedNoCriteriaRequest } from "../fixtures/responses";

/**
 * The stories the recorded fixture responses were produced from. The product's picker offers the SauceDemo examples
 * now, but the simulated answers (and most tests) quote these texts, so the test harness injects them as the picker
 * list unless a test asks for the product's own list (`examples: EXAMPLE_STORIES`).
 */
export const RECORDED_EXAMPLES: readonly ExampleStory[] = [
  { id: "discount-rules", label: "Descuentos automáticos en el pago (reglas de negocio, en inglés)", request: recordedDiscountRulesRequest },
  { id: "login-ambiguous", label: "Inicio de sesión (ambigua y contradictoria, en español)", request: recordedLoginAmbiguousRequest },
  { id: "no-criteria", label: "Exportar transacciones (sin criterios de aceptación)", request: recordedNoCriteriaRequest },
];
