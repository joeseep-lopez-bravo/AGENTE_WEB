import { ReviewRequestSchema, type ReviewRequest } from "@contract";
import discountRules from "./stories/discount-rules.json";
import loginAmbiguous from "./stories/login-ambiguous.json";
import noCriteria from "./stories/no-criteria.json";

export interface ExampleStory {
  readonly id: "discount-rules" | "login-ambiguous" | "no-criteria";
  /** Spanish label for the "cargar ejemplo" picker (W-04). */
  readonly label: string;
  readonly request: ReviewRequest;
}

/** Example stories for W-04. They fit within the W-02 limits as they are. */
export const EXAMPLE_STORIES: readonly ExampleStory[] = [
  {
    id: "discount-rules",
    label: "Descuentos automáticos en el pago (reglas de negocio, en inglés)",
    request: ReviewRequestSchema.parse(discountRules),
  },
  {
    id: "login-ambiguous",
    label: "Inicio de sesión (ambigua y contradictoria, en español)",
    request: ReviewRequestSchema.parse(loginAmbiguous),
  },
  {
    id: "no-criteria",
    label: "Exportar transacciones (sin criterios de aceptación)",
    request: ReviewRequestSchema.parse(noCriteria),
  },
];

export function getExampleStory(id: ExampleStory["id"]): ReviewRequest {
  const story = EXAMPLE_STORIES.find((item) => item.id === id);
  if (story === undefined) {
    throw new Error(`Unknown example story: ${id}`);
  }
  return story.request;
}
