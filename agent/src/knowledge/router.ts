import type { TestTechnique } from "../contract/index.js";
import { ALWAYS_INCLUDED, type KnowledgeModule, type KnowledgeModuleId } from "./types.js";
import { KNOWLEDGE_MODULES } from "./modules/index.js";

/**
 * The knowledge router (K-04): which expert modules go into a prompt for a given story. It is a pure, deterministic
 * function of the story text and the purpose of the call: no model, no I/O, the same input always gives the same
 * modules, in the same order. It reads the words of the story (Spanish and English, accent-insensitive), not its meaning,
 * so it can be wrong in both directions; the cost of a false positive is some tokens, and of a false negative a module
 * the model did not see. The reasons are returned so a person can see why.
 */

export type KnowledgePurpose = "analysis" | "test_analysis" | "design";

/** The part of a review request the router reads. Extra fields are ignored. */
export interface RouterStory {
  readonly title?: string | undefined;
  readonly story?: string | undefined;
  readonly acceptanceCriteria?: ReadonlyArray<{ readonly id?: string | undefined; readonly text: string }> | undefined;
  readonly context?: string | undefined;
}

export interface RouteOptions {
  /** The modules to choose from. Defaults to the curated pack. Tests pass small ones. */
  readonly modules?: readonly KnowledgeModule[];
  /** Estimated tokens the chosen modules may add to one call. Default 6000 (K-04). */
  readonly budgetTokens?: number;
  readonly purpose: KnowledgePurpose;
  /** For `design`: the techniques of the coverage items to write cases for. Without them, the story signals decide. */
  readonly techniques?: readonly TestTechnique[];
}

export interface KnowledgeRoute {
  /** The chosen modules, in the order of the module list. */
  readonly modules: readonly KnowledgeModule[];
  /** Why each chosen module is there. */
  readonly reasons: ReadonlyArray<{ readonly id: KnowledgeModuleId; readonly reason: string }>;
  /** Estimated tokens of the chosen modules. */
  readonly tokens: number;
  /** Modules the story called for that the budget left out, least relevant first. */
  readonly dropped: readonly KnowledgeModuleId[];
  /** Modules the story called for that are not in the module list at all (the pack is still being written). */
  readonly missing: readonly KnowledgeModuleId[];
}

export const DEFAULT_KNOWLEDGE_BUDGET_TOKENS = 6000;

// ---------------------------------------------------------------------------------------------
// Reading the text
// ---------------------------------------------------------------------------------------------

/** Lowercase, without accents, with single spaces: the form every pattern below is written for. */
export function normalizeForRouting(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[“”«»]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[ \t\r\f\v]+/g, " ");
}

const UNITS =
  "%|por ciento|percent|porcentaje|caracteres?|characters?|chars?|digitos?|digits?|dias?|days?|semanas?|weeks?|horas?|hours?|minutos?|minutes?|segundos?|seconds?|ms|milisegundos|meses|months?|anos?|years?|usd|eur|euros?|dolares|dollars?|pesos|mb|kb|gb|kg|km|intentos|attempts|items|articulos|productos|unidades|units|asientos|seats|personas|people|veces|times|registros|records|filas|rows|resultados|results|paginas|pages";

const COMPARISON_STRONG = [
  "mayor que",
  "mayor o igual",
  "menor que",
  "menor o igual",
  "mayor a",
  "menor a",
  "al menos",
  "como minimo",
  "como maximo",
  "a lo sumo",
  "no mas de",
  "no menos de",
  "no menor",
  "no mayor",
  "superior a",
  "inferior a",
  "minimo",
  "maximo",
  "excede",
  "excedan",
  "supera",
  "superen",
  "limite",
  "tope",
  "umbral",
  "at least",
  "at most",
  "no more than",
  "no less than",
  "greater than",
  "less than",
  "more than",
  "fewer than",
  "minimum",
  "maximum",
  "exceeds",
  "exceed",
  "threshold",
  "limit",
] as const;

interface Hit {
  readonly label: string;
}

const textHits = (text: string, pattern: RegExp): Hit[] =>
  [...text.matchAll(pattern)].map((match) => ({ label: match[0].trim().slice(0, 40) }));

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const wordList = (words: readonly string[]) => new RegExp(`\\b(?:${words.map(escapeRegExp).join("|")})\\b`, "g");

const NUMBER_WITH_UNIT = new RegExp(`\\b\\d+(?:[.,]\\d+)?\\s?(?:${UNITS})(?![a-z])`, "g");
const CURRENCY = /[$€£]\s?\d+(?:[.,]\d+)?|\b\d+[.,]\d{2}\b/g;
const RANGE_WORDS = /\b(?:de|from)\s+\d+\s+(?:a|to|hasta)\s+\d+|\bentre\s+\d+\s+y\s+\d+|\bbetween\s+\d+\s+and\s+\d+/g;
const RANGE_DASH = /\b\d+\s?[-–]\s?\d+\b/g;
const DATE = /\b\d{1,4}[/-]\d{1,2}[/-]\d{1,4}\b/g;
/** "hasta", "up to" and "entre" are everyday words: they count only with a number close behind. */
const WEAK_LIMIT = /\b(?:hasta|up to|entre|between|dentro de|within)\s+(?:\w+\s+){0,2}\d+/g;
/** "in less than 2 seconds": a time limit on a response, which is a performance criterion more than a boundary. */
const RESPONSE_TIME = /\b(?:en menos de|dentro de|within|in less than|in under|less than|under)\s+\d+(?:[.,]\d+)?\s?(?:segundos?|seconds?|ms|milisegundos)\b/g;
const COMPARISON = wordList(COMPARISON_STRONG);

export interface Signals {
  /** Numeric thresholds, ranges, dates, lengths, percentages or amounts. */
  readonly boundary: readonly string[];
  /** Several conditions that together decide an outcome. */
  readonly decision: readonly string[];
  /** States, statuses, events and transitions. */
  readonly state: readonly string[];
  /** Authentication, authorization and input handling. */
  readonly securityOrInput: readonly string[];
  /** Quality characteristics other than functionality. */
  readonly nonFunctional: readonly string[];
}

const CONDITIONAL_WITH_CONJUNCTION =
  /\b(?:si|cuando|siempre que|en caso de|if|when|whenever|unless|a menos que|salvo)\b[^.;\n]*\b(?:y|o|and|or)\b/g;

const DECISION_WORDS = [
  "combinar",
  "combinarse",
  "combinado",
  "combinados",
  "combinacion",
  "combinaciones",
  "combined",
  "combine",
  "combining",
  "combination",
  "combinations",
  "cupon",
  "cupones",
  "coupon",
  "coupons",
  "descuento",
  "descuentos",
  "discount",
  "discounts",
  "tier",
  "tiers",
  "membresia",
  "membresias",
  "membership",
  "memberships",
  "miembro",
  "miembros",
  "member",
  "members",
  "nivel de",
  "segun",
  "depending on",
  "depends on",
  "dependiendo",
  "de lo contrario",
  "en caso contrario",
  "otherwise",
  "regla de negocio",
  "reglas de negocio",
  "business rule",
  "business rules",
  "recargo",
  "surcharge",
  "al mismo tiempo",
  "simultaneously",
  "a la vez",
  "tarifa",
  "fee",
  "fees",
  "impuesto",
  "tax",
  "taxes",
  "envio gratis",
  "free shipping",
] as const;

/** Words that name a state or an event. Three of them are enough on their own: they are about states by definition. */
const STATE_STRONG = ["estado", "estados", "status", "state", "states", "transicion", "transiciones", "transition", "transitions", "ciclo de vida", "lifecycle", "maquina de estados"] as const;
const STATE_WORDS = [
  "activo",
  "activa",
  "inactivo",
  "inactiva",
  "active",
  "inactive",
  "bloqueada",
  "bloqueado",
  "bloquea",
  "bloquear",
  "bloqueo",
  "locked",
  "lock",
  "unlock",
  "reservado",
  "reservada",
  "reservar",
  "reserva",
  "reserved",
  "reserve",
  "booked",
  "cancelado",
  "cancelada",
  "cancelled",
  "canceled",
  "suspendido",
  "suspendida",
  "suspended",
  "desactivar",
  "desactivada",
  "desactivado",
  "deactivate",
  "deactivated",
  "reactivar",
  "reactivate",
  "expira",
  "expirar",
  "expirada",
  "expired",
  "expires",
  "expire",
  "caduca",
  "caducar",
  "pendiente",
  "pending",
  "aprobado",
  "aprobada",
  "approved",
  "rechazado",
  "rechazada",
  "rejected",
  "confirmado",
  "confirmada",
  "confirmed",
  "enviado",
  "shipped",
  "entregado",
  "delivered",
  "disponible",
  "available",
  "ocupado",
  "occupied",
  "vendido",
  "sold",
  "tras",
  "una vez",
  "once",
  "after",
  "despues de",
] as const;

const AUTH_WORDS = [
  "login",
  "log in",
  "logout",
  "sign in",
  "signin",
  "iniciar sesion",
  "inicio de sesion",
  "cerrar sesion",
  "sesion",
  "session",
  "contrasena",
  "password",
  "clave",
  "autenticacion",
  "autenticar",
  "authentication",
  "authenticate",
  "token",
  "credencial",
  "credenciales",
  "credential",
  "credentials",
  "otp",
  "2fa",
  "captcha",
  "permiso",
  "permisos",
  "permission",
  "permissions",
  "autorizacion",
  "autorizado",
  "authorization",
  "authorized",
  "rol",
  "roles",
  "role",
  "administrador",
  "admin",
  "privilegio",
  "privilegios",
  "acceso",
  "access",
] as const;

const UPLOAD_WORDS = ["subir", "upload", "uploads", "cargar archivo", "adjuntar", "attach", "attachment", "adjunto", "archivo", "archivos", "file", "files", "importar", "import", "exportar", "csv", "pdf", "imagen", "image"] as const;

const INPUT_WORDS = [
  "campo",
  "campos",
  "field",
  "fields",
  "formulario",
  "form",
  "entrada",
  "input",
  "validar",
  "validacion",
  "validate",
  "validation",
  "texto libre",
  "free text",
  "buscar",
  "busqueda",
  "search",
  "filtrar",
  "filtro",
  "filtros",
  "filter",
  "filters",
  "email",
  "correo",
  "telefono",
  "phone",
  "caracteres especiales",
  "special characters",
  "inyeccion",
  "injection",
  "sql",
  "xss",
  "formato",
  "format",
] as const;

const NON_FUNCTIONAL_WORDS = [
  "rendimiento",
  "performance",
  "latencia",
  "latency",
  "tiempo de respuesta",
  "response time",
  "rapido",
  "rapida",
  "rapidamente",
  "fast",
  "quickly",
  "lento",
  "lenta",
  "slow",
  "usabilidad",
  "usability",
  "accesibilidad",
  "accessibility",
  "wcag",
  "seguridad",
  "security",
  "seguro",
  "segura",
  "secure",
  "cifrado",
  "encrypted",
  "encryption",
  "compatibilidad",
  "compatible",
  "compatibility",
  "navegador",
  "navegadores",
  "browser",
  "browsers",
  "responsive",
  "movil",
  "mobile",
  "escalabilidad",
  "scalability",
  "disponibilidad",
  "availability",
  "uptime",
  "fiabilidad",
  "reliability",
  "concurrentes",
  "concurrent",
  "concurrency",
  "usuarios simultaneos",
  "mantenibilidad",
  "maintainability",
  "portabilidad",
  "portability",
  "idioma",
  "idiomas",
  "internacionalizacion",
  "localization",
] as const;

const distinctWords = (text: string, words: readonly string[]): string[] => {
  const pattern = wordList(words);
  return [...new Set([...text.matchAll(pattern)].map((match) => match[0]))];
};

/**
 * Words that name what a rule gives as its outcome ("rejected", "free", "costs", "approved"): a line that has a number AND
 * one of them states a rule of the form "this value -> this outcome". Three such lines with two different outcomes are a
 * rule set, which is a decision table even when no sentence joins conditions with "and" (shipping cost, loan eligibility).
 */
const OUTCOME_WORDS = [
  "rejected", "approved", "accepted", "refused", "denied", "allowed", "blocked", "review", "free", "cost", "costs", "charge", "charged", "discount", "fee", "penalty", "applies", "applied",
  "rechazado", "rechazada", "aprobado", "aprobada", "aceptado", "aceptada", "denegado", "denegada", "permitido", "permitida", "bloqueado", "bloqueada", "revision", "gratis", "cuesta", "cobra", "descuento", "aplica",
] as const;
const MIN_RULE_LINES = 3;
const MIN_DISTINCT_OUTCOMES = 2;

/** The evidence of a rule set in the text, as one item, or none. Reads line by line: each criterion is a line. */
function ruleSetEvidence(text: string): string[] {
  const pattern = wordList(OUTCOME_WORDS);
  const outcomes = new Set<string>();
  let lines = 0;
  for (const line of text.split("\n")) {
    if (!/\d/.test(line)) continue;
    const found = [...line.matchAll(pattern)].map((match) => match[0].replace(/s$/, ""));
    if (found.length === 0) continue;
    lines += 1;
    for (const word of found) outcomes.add(word);
  }
  return lines >= MIN_RULE_LINES && outcomes.size >= MIN_DISTINCT_OUTCOMES ? [`rule set: ${lines} lines with a number and an outcome (${[...outcomes].slice(0, 4).join(", ")})`] : [];
}

/** The words of the story that point to a technique or a concern. Pure: the text in, the evidence out. */
export function detectSignals(rawText: string): Signals {
  const text = normalizeForRouting(rawText);

  const boundary = [
    ...textHits(text, NUMBER_WITH_UNIT),
    ...textHits(text, CURRENCY),
    ...textHits(text, RANGE_WORDS),
    ...textHits(text, RANGE_DASH),
    ...textHits(text, DATE),
    ...textHits(text, WEAK_LIMIT),
    // A limit word with no number around still names a threshold the criteria may leave open: it counts as evidence.
    ...textHits(text, COMPARISON),
  ].map((hit) => hit.label);

  const conditionals = textHits(text, CONDITIONAL_WITH_CONJUNCTION).map((hit) => `conditions joined: "${hit.label}"`);
  const decisionWords = distinctWords(text, DECISION_WORDS);
  const decision = [...conditionals, ...decisionWords.map((word) => `rule word: ${word}`), ...ruleSetEvidence(text)];

  const strongState = distinctWords(text, STATE_STRONG);
  const stateWords = distinctWords(text, STATE_WORDS);
  const state = [...strongState.map((word) => `state word: ${word}`), ...stateWords.map((word) => `state word: ${word}`)];

  const securityOrInput = [
    ...distinctWords(text, AUTH_WORDS).map((word) => `authentication or authorization: ${word}`),
    ...distinctWords(text, UPLOAD_WORDS).map((word) => `files: ${word}`),
    ...distinctWords(text, INPUT_WORDS).map((word) => `input handling: ${word}`),
  ];

  const nonFunctional = [
    ...distinctWords(text, NON_FUNCTIONAL_WORDS).map((word) => `quality word: ${word}`),
    ...textHits(text, RESPONSE_TIME).map((hit) => `response time: ${hit.label}`),
  ];

  return { boundary, decision, state, securityOrInput, nonFunctional };
}

/** The text of a story as one block: title, story, each criterion and the context. */
export function storyText(story: RouterStory): string {
  return [story.title ?? "", story.story ?? "", ...(story.acceptanceCriteria ?? []).map((criterion) => criterion.text), story.context ?? ""].join("\n");
}

// ---------------------------------------------------------------------------------------------
// The signals that call for a technique
// ---------------------------------------------------------------------------------------------

/**
 * The three signals that ask for a test design technique, each with the rule that decides when the evidence is enough.
 * The router uses them to choose modules and the stage 1 validators use the SAME predicates to require the items the
 * technique produces, so the detection exists once.
 */
export const hasBoundarySignal = (signals: Signals): boolean => signals.boundary.length > 0;

export const hasDecisionSignal = (signals: Signals): boolean => {
  const conditionals = signals.decision.filter((item) => item.startsWith("conditions joined"));
  const ruleWords = signals.decision.filter((item) => item.startsWith("rule word"));
  const ruleSets = signals.decision.filter((item) => item.startsWith("rule set"));
  return conditionals.length > 0 || ruleWords.length >= 2 || ruleSets.length > 0;
};

export const hasStateSignal = (signals: Signals): boolean => {
  const strongState = signals.state.filter((item) => STATE_STRONG.some((word) => item === `state word: ${word}`));
  return strongState.length > 0 || signals.state.length >= 2;
};

export type TechniqueSignalKind = "boundary" | "decision" | "state";

export interface TechniqueSignal {
  readonly kind: TechniqueSignalKind;
  /** The words of the text that raised the signal, as the router reads them (normalized, without accents). */
  readonly evidence: readonly string[];
}

/**
 * Words that are about WHEN something happens or that a deadline passes, not about a lifecycle: "after", "once" and the
 * expiry family. A story whose only states are these has a threshold (30 minutes of inactivity, a link valid 24 hours),
 * which the boundary items already test; requiring transition items for it only restates the threshold.
 */
const NOT_A_LIFECYCLE = new Set(["tras", "una vez", "once", "after", "despues de", "expira", "expirar", "expirada", "expired", "expires", "expire", "caduca", "caducar"]);

/**
 * State evidence strong enough to REQUIRE transition items. The router chooses the state module with two state words, but
 * two everyday words ("approved", "available") are common in stories that have no state model, and requiring items for
 * them would force the analysis to invent. A required state signal needs a word that is about states by definition
 * ("status", "estado", "lifecycle") or three different state words that are not just time or expiry words.
 */
export const hasRequiredStateSignal = (signals: Signals): boolean => {
  const strongState = signals.state.filter((item) => STATE_STRONG.some((word) => item === `state word: ${word}`));
  const lifecycleWords = signals.state.filter((item) => !NOT_A_LIFECYCLE.has(item.replace("state word: ", "")));
  return strongState.length > 0 || lifecycleWords.length >= 3;
};

/**
 * The signals of a text for which the test analysis must produce items of the technique (stage 1 validators). Boundary and
 * decision use the router's own predicates; state asks for more evidence (see `hasRequiredStateSignal`). Pure; empty when
 * there are none.
 */
export function techniqueSignals(rawText: string): TechniqueSignal[] {
  const signals = detectSignals(rawText);
  return [
    ...(hasBoundarySignal(signals) ? [{ kind: "boundary" as const, evidence: signals.boundary }] : []),
    ...(hasDecisionSignal(signals) ? [{ kind: "decision" as const, evidence: signals.decision }] : []),
    ...(hasRequiredStateSignal(signals) ? [{ kind: "state" as const, evidence: signals.state }] : []),
  ];
}

// ---------------------------------------------------------------------------------------------
// Choosing the modules
// ---------------------------------------------------------------------------------------------

interface Candidate {
  readonly id: KnowledgeModuleId;
  /** Higher stays first when the budget is short. */
  readonly relevance: number;
  readonly reason: string;
}

const sample = (items: readonly string[], count = 3) => items.slice(0, count).join("; ");

/** Which module a technique of a coverage item needs. `acceptance_criteria_based` needs the always-on acceptance module. */
const TECHNIQUE_MODULE: Record<TestTechnique, KnowledgeModuleId> = {
  equivalence_partitioning: "equivalence-partitioning",
  boundary_value_analysis: "boundary-value-analysis",
  decision_table: "decision-table",
  state_transition: "state-transition",
  acceptance_criteria_based: "acceptance-criteria",
  error_guessing: "experience-based",
  checklist_based: "experience-based",
  exploratory: "experience-based",
};

/** The modules that the signals of a story ask for, with a relevance that grows with the amount of evidence. */
function signalCandidates(signals: Signals): Candidate[] {
  const candidates: Candidate[] = [];
  const evidence = (count: number) => Math.min(count, 10);

  if (hasBoundarySignal(signals)) {
    const reason = `numeric limits, ranges or amounts in the story (${sample(signals.boundary)})`;
    candidates.push({ id: "boundary-value-analysis", relevance: 80 + evidence(signals.boundary.length), reason });
    candidates.push({ id: "equivalence-partitioning", relevance: 78 + evidence(signals.boundary.length), reason });
  }
  if (hasDecisionSignal(signals)) {
    const conditionals = signals.decision.filter((item) => item.startsWith("conditions joined"));
    const ruleWords = signals.decision.filter((item) => item.startsWith("rule word"));
    candidates.push({
      id: "decision-table",
      relevance: 79 + evidence(conditionals.length * 2 + ruleWords.length),
      reason: `several conditions decide the outcome together (${sample(signals.decision)})`,
    });
  }
  if (hasStateSignal(signals)) {
    candidates.push({
      id: "state-transition",
      relevance: 77 + evidence(signals.state.length),
      reason: `states, statuses or events in the story (${sample(signals.state)})`,
    });
  }
  const strongSecurity = signals.securityOrInput.filter((item) => !item.startsWith("input handling"));
  const inputWords = signals.securityOrInput.filter((item) => item.startsWith("input handling"));
  if (strongSecurity.length > 0 || inputWords.length >= 2) {
    candidates.push({
      id: "experience-based",
      relevance: 55 + evidence(signals.securityOrInput.length),
      reason: `authentication, authorization or input handling: negative and security-oriented thinking (${sample(signals.securityOrInput)})`,
    });
  }
  if (signals.nonFunctional.length > 0) {
    candidates.push({
      id: "non-functional",
      relevance: 50 + evidence(signals.nonFunctional.length),
      reason: `non-functional words in the story (${sample(signals.nonFunctional)})`,
    });
  }
  return candidates;
}

const always = (id: KnowledgeModuleId, relevance: number): Candidate => ({ id, relevance, reason: "always included" });

function candidatesFor(story: RouterStory, options: RouteOptions): Candidate[] {
  switch (options.purpose) {
    case "analysis":
      // K-09: the static review module and the acceptance criteria module, never the techniques.
      return [
        { id: "static-review", relevance: 100, reason: "the review of the story as a test basis" },
        { id: "acceptance-criteria", relevance: 95, reason: "always included" },
      ];
    case "test_analysis": {
      const [process, criteria, quality] = ALWAYS_INCLUDED;
      return [
        always(process!, 100),
        always(criteria!, 95),
        always(quality!, 60),
        { id: "risk-based-prioritization", relevance: 65, reason: "every coverage item carries a risk" },
        ...signalCandidates(detectSignals(storyText(story))),
      ];
    }
    case "design": {
      const wanted = options.techniques;
      const fromItems: Candidate[] =
        wanted === undefined
          ? signalCandidates(detectSignals(storyText(story))).filter((candidate) => candidate.id !== "non-functional")
          : [...new Set(wanted.map((technique) => TECHNIQUE_MODULE[technique]))]
              .filter((id) => id !== "acceptance-criteria")
              .map((id) => ({ id, relevance: 85, reason: `the coverage items use ${wanted.filter((technique) => TECHNIQUE_MODULE[technique] === id).join(", ")}` }));
      return [{ id: "test-case-quality", relevance: 95, reason: "how to write each test case" }, ...fromItems];
    }
  }
}

/**
 * Chooses the knowledge modules for one call (K-04). Candidates come from the purpose and the story signals; a module
 * the pack does not have is reported in `missing` and skipped; when the chosen modules exceed the budget, the least
 * relevant ones are dropped first (and listed in `dropped`) until the rest fits. Ties break by the order of the module list.
 */
export function routeKnowledge(story: RouterStory, options: RouteOptions): KnowledgeRoute {
  const available = options.modules ?? KNOWLEDGE_MODULES;
  const budget = options.budgetTokens ?? DEFAULT_KNOWLEDGE_BUDGET_TOKENS;
  const byId = new Map(available.map((module, index) => [module.id, { module, index }] as const));

  // One entry per module: when two rules ask for it, the stronger relevance wins and the reasons are kept together.
  const merged = new Map<KnowledgeModuleId, Candidate>();
  for (const candidate of candidatesFor(story, options)) {
    const existing = merged.get(candidate.id);
    if (existing === undefined) merged.set(candidate.id, candidate);
    else if (existing.reason !== candidate.reason) {
      merged.set(candidate.id, { ...existing, relevance: Math.max(existing.relevance, candidate.relevance), reason: `${existing.reason}; ${candidate.reason}` });
    }
  }

  const missing: KnowledgeModuleId[] = [];
  const present = [...merged.values()].flatMap((candidate) => {
    const entry = byId.get(candidate.id);
    if (entry === undefined) {
      missing.push(candidate.id);
      return [];
    }
    return [{ ...candidate, module: entry.module, index: entry.index }];
  });

  // Most relevant first; keep the longest prefix that fits the budget. Everything after it is dropped, least relevant last.
  const ranked = [...present].sort((a, b) => b.relevance - a.relevance || a.index - b.index);
  const kept: typeof ranked = [];
  const dropped: KnowledgeModuleId[] = [];
  let tokens = 0;
  for (const candidate of ranked) {
    if (dropped.length === 0 && tokens + candidate.module.tokensEstimate <= budget) {
      kept.push(candidate);
      tokens += candidate.module.tokensEstimate;
    } else {
      dropped.push(candidate.id);
    }
  }
  // Reported least relevant first, as the budget would drop them.
  dropped.reverse();

  const inListOrder = [...kept].sort((a, b) => a.index - b.index);
  return {
    modules: inListOrder.map((candidate) => candidate.module),
    reasons: inListOrder.map((candidate) => ({ id: candidate.id, reason: candidate.reason })),
    tokens,
    dropped,
    missing,
  };
}

/** The modules of a route as the block that goes into a system prompt. Empty when the route chose nothing. */
export function renderKnowledge(modules: readonly KnowledgeModule[]): string {
  if (modules.length === 0) return "";
  return modules.map((module) => `### ${module.title}\n${module.content.trim()}`).join("\n\n");
}
