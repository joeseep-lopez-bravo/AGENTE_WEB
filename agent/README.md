# Agente QA

El agente que revisa historias de usuario y propone casos de prueba con técnicas ISTQB CTFL 4.0. Se puede usar de dos formas: **desde la terminal** (para probarlo y evaluarlo) o **como biblioteca**, que es como lo usa el [servidor local](../server) que atiende a la [web](../web).

Todo lo que devuelve es una **propuesta**: el agente fija `reviewStatus: "proposed"` por sí mismo, diga lo que diga el modelo, y nunca aprueba nada.

Requisitos: [docs/features/qa-agent/requirements.es.md](../docs/features/qa-agent/requirements.es.md) y [cadena de revisión](../docs/features/qa-agent-chain/requirements.es.md).

## Probarlo en 1 minuto

```bash
cd agent
npm install
npm test                                              # sin clave: usa simulaciones
export ICA_API_KEY=...                                # solo para llamadas reales
npm run review -- examples/transfer-clear.json --md   # informe legible
npm run review -- examples/login-ambiguous.json       # respuesta JSON
```

Código de salida: 0 completada, 1 fallida, 2 bloqueada por la puerta. Los ejemplos de [`examples/`](./examples) son sintéticos y cubren reglas claras con límites, una historia ambigua y contradictoria (en español), reglas de negocio combinadas, un intento de inyección de instrucciones y una historia sin criterios.

## Qué operaciones ofrece

Cada operación devuelve `completed`, `blocked` o `failed` y **nunca lanza una excepción**. Toda respuesta lleva `meta.model`, `meta.attempts`, `meta.latencyMs` y, si ICA lo devuelve, `meta.usage`.

| Operación | Entrada | Salida |
| --- | --- | --- |
| `reviewStory`, `mode: "full"` (por defecto) | Una solicitud de revisión | Hallazgos, preguntas, supuestos, casos de prueba y brechas de cobertura. Es el comportamiento original. |
| `reviewStory`, `mode: "analysis"` | Una solicitud de revisión | Lo mismo, pero `testCases` siempre vacío y ningún criterio tiene que tener caso. La respuesta lleva `mode: "analysis"`. |
| `reviewStory`, `mode: "cases"` | Solicitud más `casesInput`: `closed`, `questions` (con respuestas), `findings`, `assumptions` (con decisión), `openItems` | Casos con `provisional` y `dependsOn` opcionales. |
| `improveStory` | `original`, `findings`, `questions` (con `state` y respuesta), `assumptions` (con `decision`) | `title`, `story`, `acceptanceCriteria` (mismos ids), `changes` (`answer`, `assumption`, `reword`) y `openItems`. |
| `verifyImprovement` | `original`, `findings` (con el estado de su pregunta), `improved` | `verdicts` (`resolved`, `partially_resolved`, `still_open`, cada uno con una cita literal salvo `still_open`) y `newProblems`. |
| `computeClosure` | Estados de preguntas, hallazgos (con `severity` opcional), decisión humana, veredictos, problemas nuevos, decisiones de supuestos | `{ ready, missing, acceptedLimitations }`. Es una función pura y determinista. |

**Cerrar una historia es un acto humano.** `computeClosure` solo dice si conviene ofrecerlo: una historia está lista cuando no quedan preguntas pendientes, ni hallazgos bloqueantes o mayores abiertos, ni supuestos sin decidir. Los hallazgos `minor` abiertos no bloquean y salen como *limitaciones aceptadas*.

### Qué comprueba el agente en cada operación

Cuando la respuesta del modelo incumple una regla, el modelo recibe **un intento de reparación** con los motivos; si sigue fallando, la respuesta es `failed` con `invalid_model_output` y nunca se muestra como resultado.

- **Revisión.** Cada criterio citado existe, cada cita de un hallazgo aparece literal en su fuente, y (en `full` y `cases`) cada criterio tiene un caso o una brecha declarada. En `cases`: un caso provisional cita en `dependsOn` ids que existen; una historia cerrada no tiene casos provisionales; un caso con información faltante o un supuesto sin confirmar debe ser provisional; ningún caso se apoya en un supuesto que la persona marcó como incorrecto.
- **Mejora.** Todo cambio `answer` cita una pregunta respondida y todo `assumption`, un supuesto confirmado; `before` y `after` son literales; toda parte editada tiene su cambio; los criterios conservan sus ids y no se añaden ni se quitan; toda pregunta sin responder o en "No aplica" es un punto abierto; y la **guarda anti-invención** ([src/chain/invention.ts](./src/chain/invention.ts)) no encuentra ningún número ni nombre propio que no esté en la historia original, los criterios, el contexto o las respuestas. Es una comprobación de vocabulario y números, no reconocimiento de entidades: su comentario de cabecera explica sus límites.
- **Verificación.** Cada hallazgo recibe exactamente un veredicto, las citas son literales, y un hallazgo cuya pregunta quedó sin responder o en "No aplica" nunca es `resolved` (la respuesta se rechaza, no se corrige a la baja).
- **Puerta.** Se ejecuta primero en cada operación y solo mira el modelo y la clasificación de los datos (ver «La puerta de autorización»). El texto humano (historia, criterios, contexto, respuestas, historia mejorada) **no se escanea**: contraseñas, claves o tokens de prueba llegan al modelo tal cual.
- **Idioma.** El de salida sigue el campo `language` de la solicitud original.

## Rondas de revisión que terminan

Una revisión real llegó a la ronda 7 con preguntas nuevas sin fin: cada ronda era independiente, sin tope y sin memoria, y las respuestas humanas volvían como texto que el modelo podía criticar de nuevo. Se arregló así (todo aditivo; una solicitud sin los campos nuevos se comporta como antes).

| Campo de la solicitud | Regla |
| --- | --- |
| `round` | Entero de 1 a 50. Ausente significa ronda 1. |
| `askedQuestions` | Hasta 100 textos de hasta 500 caracteres, sin vacíos: las preguntas ya hechas en rondas anteriores. |

Solo importan en `analysis`; `full` y `cases` los aceptan y los ignoran.

**Qué hace el agente en `analysis`** (recorta en lugar de hacer fallar la ronda, ver `trimRound` en [`src/review/output.ts`](./src/review/output.ts)):

| Situación | Resultado |
| --- | --- |
| Más de 5 preguntas | Deja 5, priorizando los hallazgos más graves. |
| Un hallazgo `minor` con pregunta | Se le quita la pregunta; el hallazgo se queda. |
| Desde la ronda 3, un hallazgo no bloqueante con pregunta | Se le quita la pregunta. |
| Una pregunta que repite una de `askedQuestions` | Se quita junto con su hallazgo (el hallazgo reportaba un tema ya preguntado). |
| Casos de prueba escritos por el modelo | Se descartan, no se rechazan. |
| Una lista ausente o `null` (por ejemplo, ya no quedaba nada que preguntar) | Se toma como lista vacía. |

El prompt de `analysis` dice además que las aclaraciones del contexto (bajo los encabezados «Aclaraciones de la persona responsable de la historia:» o «Clarifications from the person responsible for the story:») son **decisiones**: no se vuelven a cuestionar, y solo puede reportarse una contradicción directa con otra parte de la historia.

**Detector de repetidas** ([`src/contract/rounds.ts`](./src/contract/rounds.ts)). Es léxico y conservador: pasa a minúsculas, quita tildes y puntuación, descarta palabras vacías cortas y el plural final, y compara conjuntos de palabras (Jaccard ≥ 0,8, o ≥ 90 % de la pregunta más corta contenida en la otra). Dos preguntas que solo difieren en un número o en una palabra con mayúscula ("Gold" y "Silver") **no** se consideran repetidas. No detecta reformulaciones con otras palabras ni traducciones: eso depende del prompt.

### Medir la convergencia: `npm run converge`

```bash
npm run converge                                   # 5 historias que producen preguntas, hasta 5 rondas
npm run converge -- --stories login-ambiguous,discount-rules --max-rounds 4 --concurrency 2
npm run converge -- --help                         # opciones; funciona sin ICA_API_KEY
```

Usa ICA real y necesita `ICA_API_KEY`. Para cada historia: ronda 1 de análisis; después responde **cada punto abierto** con una respuesta neutra fija —cada pregunta, esté en la lista `questions` o dentro de un hallazgo (el modelo usa las dos formas), y cada hallazgo bloqueante o mayor que no pregunta nada—, añade el bloque de aclaraciones al contexto (mismo formato que la web) y lanza la ronda siguiente con `round` y `askedQuestions`. Se detiene cuando una ronda no deja **nada abierto** o al llegar a `--max-rounds`.

Cómo leer la salida: una fila por historia y ronda.

| Columna | Significado |
| --- | --- |
| `blocker`, `major`, `minor` | Hallazgos de la ronda por severidad. |
| `questions` | Preguntas distintas que hizo la ronda, en la lista y dentro de los hallazgos (cada una cuenta una vez). |
| `noQuestion` | Hallazgos bloqueantes o mayores que no hacen ninguna pregunta. La web los muestra como "Problema sin pregunta" y bloquean el cierre igual que una pregunta. |
| `repeated` | Preguntas que repiten una anterior. El agente las quita antes de devolver, así que una ronda completada muestra 0. Un valor mayor que 0 significa que una repetición se coló. Objetivo: 0. |
| `nothingOpen` | `yes` si no queda ninguna pregunta ni hallazgo bloqueante abierto: la historia se puede cerrar. Es lo que mide la convergencia. |
| `status` | `completed`, o `failed:<código>` / `blocked:<motivo>`; una ronda fallida o bloqueada detiene esa historia. |

El resumen lista las historias que llegaron a una ronda con nada abierto en 3 rondas o menos (objetivo provisional: 80 % o más), dentro del máximo, y las que nunca. La salida completa se guarda en `evaluations/converge-<modelo>-<hora>.json`.

## Diseño de casos en dos etapas y conocimiento ISTQB

Requisitos: [docs/features/qa-agent-istqb/requirements.es.md](../docs/features/qa-agent-istqb/requirements.es.md) (K-01 a K-13). Un mismo texto daba 3 casos una vez y 7 otra, y los casos no siempre eran coherentes con la historia (una historia de inicio de sesión debe tener siempre su caso de inicio de sesión). El modo `cases` ya no escribe los casos en una sola llamada: separa **qué hay que cubrir** de **cómo se prueba**, y revisa cada paso con código, no con el modelo.

```
historia cerrada ── router ──► Etapa 1: análisis de pruebas ──► validadores ──(una reparación dirigida)──┐
 (casesInput)    (conocimiento)   coverageItems CI-001…, brechas, supuestos                               │
                                                                                                         ▼
                       respuesta `cases` ◄── validadores ◄── Etapa 2: diseño: UN caso por ítem ◄── router
                       (meta.coverage)        (una reparación dirigida)     coverageItemId obligatorio
```

- **Etapa 1, `analyzeTestConditions`** (también es una operación pública, con la misma puerta, validación de modelo, reparación y envoltura `completed | failed | blocked`). Devuelve ítems de cobertura `{id: "CI-001", sourceRefs, technique, kind, description, risk}` con `kind` en `main_flow | acceptance | partition | boundary | decision_rule | transition | negative`, brechas y supuestos. El prompt pide **exactamente un** ítem `main_flow` (la intención principal de la historia), **al menos uno por criterio** y los mínimos de cada técnica, y nunca inventar reglas.
- **Etapa 2** escribe **exactamente un caso por ítem**, con `coverageItemId` obligatorio, la técnica del ítem y `sourceRefs` dentro de los del ítem. Conserva las reglas de siempre (atómico, resultado esperado explícito, datos concretos, supuestos, casos provisionales si la historia no está cerrada) y reutiliza la validación del modo `cases` de una sola llamada.
- **Orden canónico** (K-08): el código ordena los ítems por fuente (la historia, luego los criterios en su orden) y por tipo, y los **renumera** `CI-001…`; los casos siguen el orden de los ítems y se numeran `TC-001…`. Los mismos ítems dan los mismos ids, y **el número de casos es el número de ítems**.
- **Modos que no cambian.** `full` es idéntico (su prompt sigue fijado por sha256) y no envía temperatura. `analysis` (K-09) mantiene su salida; solo añade a su prompt los módulos `static-review` y `acceptance-criteria` y pide comprobar que la historia tiene una intención principal identificable y que cada criterio es comprobable tal como está escrito. La llamada única de `cases` sigue disponible con `casesPipeline: "single"` (la usan sus pruebas).

### El router de conocimiento (K-04)

[`src/knowledge/router.ts`](./src/knowledge/router.ts) es una función **pura y determinista** de la historia y del propósito (`analysis`, `test_analysis`, `design`). Lee las palabras del título, la historia, los criterios y el contexto, en español e inglés y sin tildes:

| Señal en el texto | Módulos que suma |
| --- | --- |
| Umbrales, rangos, fechas, longitudes, porcentajes, importes («al menos», «máximo», «de 8 a 20 caracteres», «30 minutos», «at most») | `boundary-value-analysis` y `equivalence-partitioning` |
| Varias condiciones que deciden juntas («si … y …», cupones, niveles, «no puede combinarse») | `decision-table` |
| Estados, eventos, transiciones («activo/inactivo», «bloqueada», «reservado», «tras», «una vez») | `state-transition` |
| Autenticación, autorización, archivos, manejo de entradas | `experience-based` (pensamiento negativo y de seguridad) |
| Rendimiento, accesibilidad, seguridad, compatibilidad, «en menos de 2 segundos» | `non-functional` |
| Siempre (análisis de pruebas) | `process-and-traceability`, `acceptance-criteria`, `test-case-quality` (+ `risk-based-prioritization`, porque cada ítem lleva un riesgo) |

Para `analysis` solo `static-review` y `acceptance-criteria`; para `design`, `test-case-quality` más los módulos de las técnicas de los ítems elegidos. Con un **presupuesto de 6.000 tokens estimados** por llamada, descarta primero lo menos relevante y lo anota en `dropped`; devuelve el motivo de cada módulo elegido. Es léxico: se puede equivocar en ambos sentidos (un falso positivo cuesta tokens; un falso negativo, un módulo que el modelo no vio). La lista de módulos es un parámetro (`deps.knowledgeModules`), por defecto el paquete real de [`src/knowledge/modules/`](./src/knowledge/modules).

### Validadores y resultado `partial` (K-07)

[`src/design/validators.ts`](./src/design/validators.ts) son funciones puras que devuelven **comprobaciones fallidas estructuradas**:

| Nivel | Comprobación |
| --- | --- |
| Ítems | falta el `main_flow` · cada criterio tiene ítem o brecha · **una brecha no tapa un criterio que se puede probar** (`criterion_declared_gap_but_testable`) · **señales de técnica** (`missing_signal_*`, abajo) · cada frontera (`boundary`) lleva un `group` y viene en **pares** (los dos lados del límite; el `group` es el mismo texto en ambos) · mínimos por técnica (2 para frontera, tabla de decisión y transiciones; la partición necesita 2 clases solo si no hay fronteras) · cantidad entre un ítem por criterio comprobable y el **techo** `3 × criterios + 4` (`4 × criterios + 4` con una tabla de decisión; abajo) · ids únicos |
| Casos | un caso por ítem · ningún caso huérfano · misma técnica que el ítem · `sourceRefs` dentro de los del ítem · ids únicos |

**Señales de técnica (corrida real de terra del 20/12).** La primera evaluación real mostró que el análisis podía colapsar a ítems `acceptance_criteria_based` aunque la historia dijera «mayor que 0.00 y como máximo el saldo», y que las tablas de decisión desaparecían. El router ya detecta esas palabras para elegir módulos; ahora **las mismas señales** (`techniqueSignals`, una sola detección) se exigen como ítems:

| Señal en la historia | Se exige | Código |
| --- | --- | --- |
| Límites, rangos, fechas, importes, longitudes | al menos un ítem `boundary` (el par de un límite). **No se exige partición**: los valores límite se derivan de las particiones (ISTQB CTFL 4.0, 4.2.2), y exigir las dos disparaba la reparación dirigida en la mayoría de las salidas reales sin ganar cobertura. El prompt sigue animando a escribirlas, pero ya no es una comprobación | `missing_signal_boundary` |
| Condiciones que deciden juntas, **o un conjunto de reglas**: al menos 3 líneas con un número y un resultado («free», «costs», «rejected», «approved»…) y al menos 2 resultados distintos | al menos un ítem `decision_rule`. La causa de que shipping-cost y loan-eligibility nunca lo dispararan: no tienen «si … y …» ni palabras de regla; son reglas por valor. Tres límites con el **mismo** resultado (validaciones independientes) no la disparan. **Con condiciones unidas se pide una reparación; con un conjunto de reglas por valor NO** (ronda 3: la reparación se ignoró 5 de 5), solo queda anotado en `failedChecks` (resultado `partial`, sin llamada extra) | `missing_signal_decision` |
| Estados con ciclo de vida: una palabra de estado por definición («status», «estado»…) o **tres** palabras de estado que no sean tiempo ni expiración (se excluyen «after», «tras», «once», «expira»…) | al menos un ítem `transition`. Un plazo que vence es un límite, no un ciclo de vida | `missing_signal_transition` |

El mensaje de cada comprobación lista hasta cuatro **palabras de evidencia** («"0.00", "greater than"…»), pasa por la misma **única** reparación dirigida (los ítems que existen se conservan) y, si no se arregla, queda `partial` con el código en `failedChecks`. Para `transition` se pide más evidencia que para elegir el módulo, porque dos palabras cotidianas («approved», «available») aparecen en historias sin modelo de estados y exigirlas obligaría a inventar. Hay pruebas sobre las 16 historias reales: la señal de decisión dispara en shipping-cost, loan-eligibility, discount-rules y sms-notification, y no en search-filter, weekly-report, no-criteria ni las demás.

**El conjunto mínimo suficiente (ronda 2) y por qué ya no se le pide al modelo (ronda 3).** La corrida real v2 subió la cobertura (63 % → 96 %) pero generó de más: login-ambiguous pasó de 1 caso a 11-12, loan-eligibility de 8 a 16-23, y el modelo llenaba el techo. La ronda 2 le pidió además al modelo, en el prompt, el «conjunto mínimo» («stop as soon as…», «no escribas ítems para un criterio que hallazgos marcan contradictorio»): **la ronda 3 perdió cobertura (96 % → 58 %)** porque el modelo movió criterios testables a brechas («conflicts with AC-2, no human answer resolves it») y omitió ítems, y no obedeció la reparación. **Principio vigente: el prompt nunca pide menos ítems ni licencia omitir un criterio; la minimalidad se aplica en el código** (la poda de abajo) y con el techo. Hay una prueba que impide que esas frases vuelvan al prompt. La poda quita por sí misma, de forma conservadora, lo que el propio análisis ya demuestra redundante (ISTQB CTFL 4.2: los valores límite de una variable ordenada ya tocan sus clases) y lo anota en `meta.coverage.pruned` (nunca en silencio):

| Se quita | Cuándo (determinista) |
| --- | --- |
| `partition_subsumed_by_boundary` | una partición que comparte un **número** con un par de fronteras del mismo criterio (o, si ninguno nombra números, que cita los mismos criterios). Una partición de clase no ordenada («tipo ejecutable») no comparte número y se queda |
| `lone_transition_restates_threshold` | una transición sin otra que comparta criterio, sobre criterios que ya tienen un par de fronteras («expira a los 30 minutos»). No se quita si la historia es un ciclo de vida (señal de estado exigible) |
| `gap_criterion` | un ítem cuyos únicos criterios el propio análisis declaró brecha (un criterio con un valor concreto no se da por no testable: sus ítems se quedan) |

El flujo principal nunca se quita. La poda **sí funciona y está cableada** (en los registros v3 no actuó porque el prompt ya había hecho que el modelo no escribiera particiones ni transiciones, a costa de omitir criterios: los ítems guardados del v3 son idempotentes, la poda quita 0; sobre los del v2 quita 92: 83 particiones y 9 transiciones). Lo que **no** es determinista y no se pide en el prompt: un ítem cuya única diferencia es el dato dentro de una clase ya cubierta, y cubrir una condición con dos técnicas cuando no comparten número ni criterio.

**El techo.** `3 × criterios + 4` (`4 × criterios + 4` con una tabla de decisión), «un techo, no una meta»; N = número de criterios de aceptación. Calibrado con la línea base de una llamada (casos por criterio: discount 16/4, transfer 15-16/4, loan 8/5, shipping 5/4) y ajustado con la corrida real v4: transfer-clear produjo 16 casos legítimos y el techo de `3N+2` (14) la marcó `partial` por `too_many_items`, cuando su línea base daba 15-16.

| Historia | N | Línea base (máx.) | `4N+3` (ronda 1) | `3N+2` / `4N+2` (rondas 2-3) | **Techo nuevo** | Ítems v4 |
| --- | --- | --- | --- | --- | --- | --- |
| discount-rules (tabla de decisión) | 4 | 16 | 19 | 18 | **20** | 18 |
| loan-eligibility (tabla de decisión) | 5 | 8 | 23 | 22 | **24** | 18-21 |
| shipping-cost (tabla de decisión) | 4 | 5 | 19 | 18 | **20** | 11 |
| sms-notification (señal de decisión) | 3 | 6 | 15 | 14 | **16** | – |
| transfer-clear | 4 | 16 | 19 | 14 | **16** | 13-16 |
| login-ambiguous, admin-deactivate, seat-booking | 4 | 1 / 5 / 4 | 19 | 14 | **16** | 6-7 / 5-6 / – |
| age-verification, file-upload, injection-attempt, search-filter | 3 | 5 / 7 / 3 / 1 | 15 | 11 | **13** | – / 6-10 / 4 / – |

Ningún ítem de la corrida v4 supera su techo nuevo (el más justo es transfer-clear con 16 de 16, y discount-rules con 18 de 20). No se afinó más. Un conjunto por encima del techo sigue siendo `partial` con `too_many_items` (no reparable).

**Política de brechas y reparación mecánica.** Una brecha es solo para un criterio **sin resultado observable** («rápido», «nunca»). Lo que la historia deja abierto, **y los conflictos entre criterios**, se registran en `assumptions` y el ítem se escribe igual (regla 4 y 7 del prompt; la 7 dice «nunca saltes un criterio ni lo muevas a brechas para acortar la lista»). Comprobación determinista: un criterio con brecha, sin ítem, y cuyo **propio texto** trae una señal **o un número** (loan AC-3, «700 or more», no tiene palabra de límite y antes ni se marcaba) es testable. Su reparación ya no dice «agrega ítems o declara una brecha» (se ignoró en 16 de 18 reparaciones reales) sino que es **mecánica**: nombra cada criterio por id y tal como está escrito, pide «exactamente UN ítem nuevo, `kind` acceptance, con `sourceRefs [AC-n]`, y la duda o el conflicto en `assumptions`», y prohíbe devolver la brecha. Además **el código retira la brecha de todo criterio que la reparación ya cubrió con un ítem**, la repita o no el modelo. Si el modelo no obedece, el criterio sigue como brecha, el resultado es `partial` con `criterion_declared_gap_but_testable` en `failedChecks` (nunca descubierto en silencio) y no hay una segunda llamada.

**¿Sirve la reparación dirigida? (evidencia v2 + v3, 18 reparaciones).** Solo **2 de 18** terminaron `complete` (11 %): 1 de 4 en el v2 y 1 de 14 en el v3. Lo que persistió tras reparar: `criterion_declared_gap_but_testable` 11 veces, `missing_signal_decision` 5, `criterion_uncovered` 3, `technique_minimum` 3, `missing_signal_boundary` 1. No se puede atribuir por código a las 2 que funcionaron (`failedChecks` solo guarda lo que quedó). Por eso: la decisión por reglas por valor **dejó de pedir reparación**, y las que se mantienen (criterios sin ítem o con brecha testable, fronteras, transiciones exigibles) usan el texto mecánico de arriba. Lo que ya no se puede estimar sin modelo es cuántas obedecerá ahora.

**Orden estable.** Los ítems se ordenan por fuente, tipo, límite (`group`) y descripción antes de numerarse, así que los mismos ítems en otro orden dan los mismos ids.

Si falla algo que el modelo puede arreglar, hace **UNA reparación dirigida por etapa**: una llamada extra que lista **solo** las comprobaciones fallidas y pide **solo lo que falta** (los ítems o casos que ya existen no se repiten; la numeración final sigue el orden canónico). Lo que el código arregla solo, sin preguntar (un id duplicado, un segundo `main_flow`, un caso huérfano o repetido), no gasta una llamada. Si tras la reparación sigue fallando, la respuesta es `completed` con `meta.coverage.status: "partial"` y `failedChecks` con cada comprobación: **nunca en silencio y nunca lanza**. Un criterio que ningún caso alcanza se declara como brecha, para que la respuesta no afirme cobertura que no tiene. Si una etapa falla tras su reparación normal, devuelve la envoltura `failed` habitual, y su mensaje nombra la etapa («stage 1» o «stage 2»), también cuando el fallo es de ICA. El contrato 0.6.0 (aditivo) añade `coverageItems`, `coverageItemId`, `riskLevel` y, en `meta`, `knowledgeVersion`, `knowledgeModules`, `coverageItems`, `coverage {items, covered, mainFlowCovered, status, failedChecks, pruned}`, `sampling`, `repairs` y `retries`.

**`meta.repairs` y `repairRate`.** `meta.attempts` cuenta las llamadas (las dos etapas son 2); `meta.repairs` cuenta **solo** las que arreglaron una respuesta: la reparación de una respuesta inválida y cada reparación dirigida (también si su llamada falló). `npm run score` mide `repairRate` con `repairs`; sin el campo, en los modos viejos cada intento después del primero es una reparación, como siempre. Un archivo de dos etapas anterior al campo se **deriva** como `attempts − 2` y el informe lo dice. Con la evaluación del 20/12: `repairRate` pasa de 100 % a 2 % solo por contar bien.

**Costo de las señales y de la poda (replay sin modelo, ítems guardados).** Ítems (= casos) antes → después de la poda, con las comprobaciones vigentes (`R` = aún se pediría una reparación; `w` = queda una advertencia sin llamada):

| Historia | v2 (3 corridas) | v3 (3 corridas) |
| --- | --- | --- |
| admin-deactivate | 6/5/6 → igual | 4/5/5 → igual |
| discount-rules | 19/19/19 → 11/11/12 | 18/9/18 → igual (`R` en la de 9) |
| file-upload | 8/12/8 → 6/10/6 | 6/8/6 → igual (`R` en 2) |
| injection-attempt | 8/7/7 → 5/4/4 | 4/4/4 → igual |
| loan-eligibility | 16/22/23 → 9/13/16 (`w` en 2) | 7/8/7 → igual (`R` en 3) |
| login-ambiguous | 12/12/11 → 6/8/6 | 5/3/3 → igual (`R` en 2) |
| shipping-cost | 10/11/11 → 6/7/7 (`w` en 3) | 2/4/4 → igual (`R` en 3) |
| transfer-clear | 17/18 → 15/16 (`w` por `too_many_items`) | 12/13/9 → igual |

Sobre los ítems con forma de v2 (el mejor proxy del prompt revertido) **no se pediría ninguna reparación**: las advertencias (`w`, 7 de 23: shipping y loan por reglas por valor, transfer por el techo) no cuestan llamada pero dejan el resultado `partial`. Sobre los ítems con forma de v3 (con las omisiones del modelo) se pedirían **12 de 23**, casi todas `criterion_declared_gap_but_testable` (11): es la conducta que el prompt revertido debe evitar. El `repairRate` real está entre 0 % y 52 % y hay que medirlo con una corrida real, igual que cobertura, tokens y latencia. Los tokens de etapa 1 + etapa 2 siguen entre 14k y 28k por corrida (una reparación agrega una llamada).

**ICA «Security scan failed» (reintento).** `HTTP 400: Security scan failed - configuration error` apareció una vez en cada una de las tres evaluaciones reales (file-upload, transfer-clear; también con el prompt de una llamada, a 1,7 s): es el escáner de ICA, intermitente, y no es nuestro (no nombra la temperatura, así que no entra en el reintento sin ella). El cliente compartido (`IcaClient.chat`, el que usan todas las operaciones) repite la llamada **UNA vez tras ≈ 1,5 s** y **solo** para ese mensaje exacto; cualquier otro 400 u otro estado no se reintenta, una segunda negativa se informa tal cual, y cancelar interrumpe la espera. Se cuenta con honestidad: `meta.retries` (aditivo) suma las llamadas HTTP repetidas; no son intentos ni reparaciones, y la llamada rechazada no generó nada, así que `usage` es el de la que respondió. Desde ahora el mensaje de un fallo de ICA dentro de una etapa dice cuál fue.

### Muestreo (K-08)

Las dos etapas piden `temperature: 0.2` (constante; `QA_AGENT_TEMPERATURE=off` la apaga y un número de 0 a 2 la cambia). Si ICA responde 400 o 422 y su detalle nombra la temperatura, la llamada se repite **una vez** sin ella, `meta.sampling.temperatureRejected` queda en `true` y el proceso recuerda que ese modelo la rechaza (las llamadas siguientes ni la envían). **Resultado real (terra, 20/12): ICA la rechaza en todas las corridas**, así que no hay control de muestreo: la estabilidad no puede apoyarse en la temperatura y la dan los validadores, el orden canónico y la reparación dirigida. El reintento sigue ahí por si otro modelo la acepta.

### Comparar antes y después: `--mode cases` (K-13, AC-K8)

```bash
cd agent
export ICA_API_KEY=...
npm run evaluate -- --mode cases --runs 3 --concurrency 3                        # el agente nuevo (dos etapas)
npm run evaluate -- --mode cases --runs 3 --concurrency 3 --cases-pipeline single   # la llamada única de antes, en el mismo código
npm run score -- evaluations/<archivo>.json
```

Por cada historia hace un análisis y después los casos con una **clausura neutra** (como `npm run converge`: cada pregunta con la misma respuesta fija, supuestos confirmados, nada abierto). El archivo guarda, por corrida, la respuesta de los casos y la del análisis, y `npm run score` califica la revisión (defectos, bloqueantes, veredicto) con el análisis y los casos (técnicas, cobertura, brechas, tope) con la respuesta de los casos, con las claves de `golden/` de siempre. **Antes de integrar** corre las dos líneas (una con `--cases-pipeline single`, otra con el valor por defecto) y guarda ambos archivos; el modo por defecto (`full`) no cambia. Este paquete no trae herramientas de informe ni de comparación nuevas: se comparan las dos salidas de `score`.

### Casos en Gherkin (G-01 a G-15)

`gherkin: true` en una solicitud `mode: "cases"` pide los casos en Gherkin. Es **opcional y está apagado por omisión**: apagado (sin el campo o con `false`) no cambia nada, ni los prompts, ni la solicitud al modelo, ni la respuesta (lo fija un test con hashes tomados antes del cambio, y el hash del prompt `full` sigue intacto). Solo existe en el pipeline de dos etapas (`--cases-pipeline single` lo ignora). Contrato 0.6.0 sin subir versión (aditivo): `ReviewRequest.gherkin`, `TestCase.gherkin` y `meta.gherkin`.

**Qué escribe el modelo.** La etapa 2 recibe un anexo compacto al prompt de diseño (≈ 540 tokens: 460 medidos contra dos evaluaciones guardadas más ≈ 80 estimados de la regla de datos por nombre; la salida por caso se achica porque no repite `steps`, `expectedResult` ni `testData`). Por caso devuelve solo `gherkin: {given, when, then, examples?}`: listas de frases en el idioma de la historia, **sin palabras clave** (el programa las escribe al exportar). `given` es el estado previo, `when` lo que hace el usuario (al menos 1), `then` lo observable (al menos 1); un segundo paso es el siguiente elemento de la lista (el `Y`/`And` lo pone el renderizador).

**Datos por nombre también en Gherkin.** Todo valor que el usuario escribe en la aplicación es un parámetro `<nombre>`, **aun con un único valor**: ese caso es un esquema con **una sola fila**. El anexo se lo pide al modelo (columnas en ASCII `snake_case` sin acentos, como las nombra el panel de la web: `usuario`, `contrasena`, `correo`, `monto`; los textos exactos que se verifican quedan entre comillas en `then`) y **el código lo hace cumplir** antes de los validadores y de la derivación (`linkGherkinData`, en `src/contract/testdata.ts`, puro e idempotente, reutiliza `slugTestDataName`, `occursAsToken` y `replaceValueByName`, que ahora escribe también `<nombre>`):

- un valor que un paso `when` escribe (un texto entre comillas que no sigue a «botón», «clic», «campo»… ni es una oración, o un identificador o correo suelto) y que la historia, los criterios, el contexto o las respuestas traen **textualmente** pasa a `<nombre>`; se crea la columna (orden de primer uso) y la primera fila con ese valor, y los `given` que lo repiten lo siguen. Los `then` no se tocan;
- el nombre sale de la palabra que precede al valor en el paso (`el usuario standard_user` → `usuario`) o, si el paso no lo dice (`inicia sesión con standard_user`), de cómo la entrada lo etiqueta entre comillas (`la contraseña "secret_sauce"` → `contrasena`); sin etiqueta, `dato`. Un nombre ocupado por otro valor del mismo caso lleva sufijo `_2`, `_3`;
- un valor entre comillas que la entrada **no** dice no se inventa ni se vuelve dato: la frase queda y el caso lo declara en `missingInformation`;
- los nombres de columna del modelo se normalizan con la misma función del panel (`canonicalName` = `slugTestDataName`: sin acentos, prefijo `dato_` si empieza con dígito, máximo 32), y el cambio se aplica igual en los pasos y en `examples.columns`. Así la web completa la primera fila por nombre desde los datos guardados.

Límites honestos: no detecta un dato suelto que no sea identificador ni esté entre comillas (por ejemplo `Ana`), el mismo nombre con otro valor en otro caso no se renombra entre casos (cada caso tiene su tabla) y una etiqueta rara da un nombre poco bonito (el modelo debe nombrarlo; esto es la red de seguridad).

**Qué deriva el código (G-02).** `preconditions` = `given`; `steps` = `when`; `expectedResult` = los `then` unidos como oraciones. Así los validadores, la cobertura, la verificación semántica, la ejecución web y las exportaciones siguen funcionando sin saber de Gherkin. `deriveFromGherkin`, en `src/contract/gherkin.ts`, es la única definición.

**Esquema con ejemplos (G-11, G-12).** Un caso con datos es un `Scenario Outline`: los parámetros se escriben `<nombre>` (minúsculas, dígitos y `_`) en los pasos y `examples` trae una columna por parámetro, en el orden de primer uso, con al menos una fila y una celda por columna. Límites: 12 pasos por lista (300 caracteres), 8 columnas, 10 filas, 200 caracteres por celda (`GHERKIN_LIMITS`).

**Regla de datos (G-08).** El modelo rellena una celda **solo** con un valor que aparece literalmente (palabra completa, mayúsculas y acentos incluidos) en la historia, los criterios, el contexto o las respuestas de las preguntas. El código lo verifica: cualquier otra celda queda vacía y el caso lo declara en `missingInformation` («Faltan datos en la tabla de ejemplos: …»). Eso es una corrección del código, no una comprobación fallida. Los datos de prueba de la ejecución (`TestDataStore`) **no entran** en ninguna solicitud de casos: no existen en esa operación.

**Referencias a los datos.** Las listas de `gherkin` guardan `<nombre>`. Los campos derivados usan `{{nombre}}`, la convención que ya usa el ejecutor web (`{{nombre}}` se sustituye justo antes de `driver.perform` y se enmascara en todo informe). Así, para ejecutar una fila basta pasar `testData = valores de la fila`: los valores nunca llegan al modelo (X-27). `testData` del caso trae las líneas `nombre: valor` de la primera fila con las celdas no vacías; en un escenario simple queda `[]`. Ayudas: `toRunPlaceholders`, `fromRunPlaceholders`, `paramsOf`.

**Comprobaciones (G-04, G-12).** Funciones puras en `src/design/gherkin.ts`. Códigos: `gherkin_missing`, `gherkin_missing_when`, `gherkin_missing_then`, `gherkin_step_starts_with_keyword` (español e inglés), `gherkin_then_restates_action`, `gherkin_duplicate_step`, `gherkin_param_without_column`, `gherkin_column_unused`, `gherkin_row_width` y `gherkin_limits`. Usan la **misma única reparación dirigida** de la etapa 2; si el fallo persiste la respuesta es `partial` con el código en `meta.coverage.failedChecks` (nunca en silencio). Lo que no necesita al modelo se corrige solo: recortar espacios, `{{x}}` → `<x>`, nombres a `snake_case`, orden canónico de columnas, celdas no literales vacías. Los mensajes para la interfaz, en español, están en `GHERKIN_CHECK_MESSAGES_ES` / `gherkinCheckMessageEs`.

**Archivo `.feature` (G-06, G-15).** `renderFeature(cases, {language, storyTitle, story, includeData})` es una función pura en `src/contract/feature.ts` (sin API de Node), así que el servidor y la web la comparten por el alias `@contract`. `es` escribe `# language: es` y `Característica / Escenario / Esquema del escenario / Ejemplos / Dado / Cuando / Entonces / Y`; `en` usa `Feature / Scenario / Scenario Outline / Examples / Given / When / Then / And`. Etiquetas `@TC-001 @CI-001 @priority-<nivel> @<técnica>`, tuberías alineadas, `|`, `\` y saltos de línea escapados en las celdas, UTF-8 y LF. Sin `includeData` (lo habitual) las tablas conservan encabezado y filas con las celdas vacías. Los tests leen la salida con el parser oficial `@cucumber/gherkin` (solo `devDependency`).

**Evaluar.** `npm run evaluate -- --mode cases --gherkin --runs 3` pide los casos en Gherkin con la misma clausura neutra (la solicitud de análisis no lleva el campo); `npm run score` los califica igual, porque los campos derivados están. Corre una vez sin `--gherkin` y otra con él, y compara los dos archivos.

**Ejecutar un esquema (G-14, contrato aditivo).** `runCases` corre un caso con tabla **una vez por fila** (`run-rows.ts`): los valores de la fila son los datos de prueba de esa ejecución (se sustituyen justo antes de `driver.perform` y el redactor los enmascara en todo), cada fila empieza con el navegador limpio y la fila con una celda vacía no abre nada y queda `blocked` con «falta el dato columna». El veredicto del caso es `failed` si falló alguna fila, `passed` solo si pasaron todas y `blocked` en otro caso. `CaseResult.rows` (aditivo) trae un `RowResult` por fila (índice, columnas **solo por nombre**, veredicto, traza, falla); la traza y la falla del caso son las de la fila que explica el veredicto. Los eventos llevan la fila (`row_started`, `row_finished` y `row` en los de paso). El modelo recibe el caso **sin `gherkin` ni tabla** y con `{{nombre}}`; lo que el resultado esperado cita entre comillas con una columna lo busca el ejecutor, literal, con el valor de la fila. Límite: `MAX_EXECUTIONS_PER_RUN = 30` ejecuciones por corrida contando cada fila (`executionsOf`).

### Datos de prueba por nombre en los casos (todos los casos)

En el modo `cases` (dos etapas y llamada única; no en el modo `full`; en Gherkin rige el mismo principio con parámetros `<nombre>`, ver arriba) **todo valor que un paso escribe en la aplicación** (credenciales, nombres, correos, importes, códigos, términos de búsqueda, archivos) se escribe en los pasos como `{{nombre}}`. `testData` trae una línea `nombre: valor` por nombre, con el valor **solo si la historia, los criterios, el contexto o las respuestas lo dicen textualmente**; si no, `nombre: <descripción corta>` (entre ángulos) y el caso lo declara en `missingInformation` («Falta el valor de los datos de prueba: …»). Los textos exactos que el caso verifica (mensajes, encabezados, direcciones) **no son datos**: siguen entre comillas en el resultado esperado. Un caso sin datos no lleva marcadores. La regla va al modelo en la sección «Test data by name» (≈ 240 tokens; `TEST_DATA_LINK_SECTION`, también en el prompt de diseño de la etapa 2; el prompt `full` no cambia) y **el código la hace cumplir** (`linkTestData`, en `src/contract/testdata.ts`, puro e idempotente, la usan también la web y su botón «Enlazar datos con los pasos»):

- un valor que una línea declara y un paso repite como palabra completa (`Introduce standard_user en Username`) se reemplaza por su nombre en los pasos, las precondiciones y el resultado esperado (en este solo fuera de comillas); un valor de menos de 4 caracteres solo se reemplaza si es todo el texto entre comillas;
- los nombres son los que propone el panel de la web (`slugTestDataName`: minúsculas, sin acentos, snake_case; `contrasena`, y el mismo dato con otro valor en otro caso es `usuario_tc_004`); cada `{{nombre}}` de los pasos tiene su línea;
- un valor que la historia no dice **nunca se conserva**: pasa a descripción y se avisa; sin el texto de la historia (casos leídos de un archivo) los valores se dejan como están.

Al ejecutar, un nombre de los pasos sin valor en el panel termina el caso **bloqueado, nombrándolo, antes de abrir el navegador** y sin llamadas al modelo; el decisor ya ve los nombres en los pasos y no tiene que adivinar. **Efecto medido** (repetición sin modelo sobre los casos guardados de `evaluations/gpt-6.1-terra-2026-12-20T21-23-44-649Z.json`, 124 casos de 14 historias): 45 casos cambian, 47 pasos pasan a nombres y 77 líneas se reescriben; 74 de ellas pasan a descripción porque el modelo había inventado valores que la historia no trae (por ejemplo `admin01`, `A101`).

### Costo

Medido con el paquete real de 11 módulos (≈ 5.080 tokens en total) y una historia de 5 criterios (`loan-eligibility`, 11 ítems), con ≈ 4 caracteres por token: la llamada única de antes enviaba ≈ **1.700 tokens** de entrada; las dos etapas envían ≈ **8.700** (etapa 1 ≈ 4.800 con ≈ 3.200 de conocimiento; etapa 2 ≈ 3.900 con ≈ 1.300), es decir **≈ +7.000 tokens de entrada por solicitud de casos (≈ 5 veces)**, más las llamadas de reparación si hacen falta (cada una reenvía la conversación de su etapa). La salida cambia poco por caso, pero ahora hay un ítem por caso, así que el número de casos es el de ítems (la historia de ejemplo da ≈ 11 casos). El prompt del análisis (`analysis`) sube ≈ 900 tokens con los dos módulos de K-09. Todo está por debajo del presupuesto de 6.000 tokens por llamada. Son estimaciones por longitud, no tokens facturados: el costo real se mide con `meta.usage` de la primera ejecución con ICA, que suma todas las llamadas.

## El contrato

Fuente de verdad: [`src/contract/schemas.ts`](./src/contract/schemas.ts) (y `chain.ts`, `closure.ts`, `rounds.ts`, `execution.ts`, `run.ts`). Versión **0.6.0** (aditiva: ítems de cobertura, `coverageItemId`, `riskLevel` y los campos de `meta` del diseño en dos etapas; la 0.5.0 sigue siendo aceptada). La 0.5.0 reemplazó las operaciones de ejecución web de la 0.4.0 (`planExecution`, `healStep`) por el bucle adaptativo (`decideNextAction`) y cambia las formas de la ejecución (traza en lugar de pasos y reparaciones); esas formas son internas de este repositorio. Las operaciones de revisión no cambiaron: toda solicitud, ejemplo y respuesta de la 0.2.0, la 0.3.0 y la 0.4.0 sigue validando (también los archivos de casos exportados con esas versiones).

| Tipo | Para qué |
| --- | --- |
| `ReviewRequest` | Historia, criterios, contexto opcional, idioma, la autorización de datos declarada, y opcionalmente `mode`, `casesInput`, `model`, `round`, `askedQuestions`. |
| `ReviewResponse` | Una de `completed`, `failed` o `blocked`. Una respuesta fallida o bloqueada nunca lleva resultados. |

Reglas que imponen los esquemas:

- Los datos son `synthetic` o `authorized`; los autorizados exigen un `authorizationRef`.
- `model` es opcional: 1 a 100 caracteres entre letras, dígitos y `._:/-`.
- Todo lo devuelto tiene `reviewStatus: "proposed"`.
- Un hallazgo de ambigüedad debe incluir una pregunta, salvo en una respuesta `analysis`.
- Un caso necesita al menos una fuente, una técnica con su justificación y al menos un paso.
- Un resultado esperado nulo debe explicarse en `missingInformation`.
- Los ids son únicos, y los casos solo pueden referirse a supuestos existentes.

La lista de técnicas es un conjunto de trabajo: verifícala contra el temario oficial CTFL 4.0 antes de depender de ella.

## Usarlo como biblioteca

El punto de entrada es [`src/index.ts`](./src/index.ts) (`dist/index.js` y `dist/index.d.ts` tras `npm run build`). Un paquete hermano lo declara como `"@hackaton/qa-agent": "file:../agent"`.

Exporta `reviewStory`, `improveStory`, `verifyImprovement`, `decideNextAction`, `buildObservation`, `exploreSite`, `runCases`, `exportPlaywrightSpec`, `computeClosure`, `loadConfig`, `ConfigError`, `IcaClient`, `IcaError`, `renderMarkdown`, el contrato completo (esquemas, tipos, `CONTRACT_VERSION`, `ERROR_CODES`) y las constantes de rondas y modelos. La web lee el contrato, incluido `computeClosure`, mediante su alias `@contract`, así que todo lo que hay bajo [`src/contract`](./src/contract) está libre de APIs de Node.

Todas las operaciones aceptan una `signal` (`AbortSignal`) opcional. Si se aborta, se cancela la llamada a ICA en curso y no se inicia ningún intento de reparación. El servidor lo usa para dejar de gastar tokens cuando el navegador se desconecta.

## Elegir el modelo por solicitud

Toda operación usa `request.model` si la solicitud lo trae, y el modelo configurado (`QA_AGENT_MODEL`) si no. `improveStory` y `verifyImprovement` lo leen de `original.model`. Es el modelo que se usa en la llamada a ICA, en la puerta y en `meta.model`. Los prompts no cambian: el id del modelo nunca forma parte del texto enviado, así que los *hashes* de los prompts y las etiquetas de ejecución de las evaluaciones siguen igual. El agente sigue sin enviar `temperature`.

La puerta se aplica al modelo realmente usado, así que un modelo pedido en la solicitud **nunca la relaja**:

- Un modelo restringido (`rits/*`) en la solicitud se responde `blocked` con `model_not_permitted` antes de cualquier llamada a ICA.
- Con datos `authorized`, el modelo de la solicitud debe estar en `QA_AGENT_AUTHORIZED_MODELS`.

| Exportación | Para qué |
| --- | --- |
| `VALIDATED_MODELS` | `["gpt-6.1-terra", "claude-sonnet-5-5"]`: los modelos de la [evaluación de la fase 2](../docs/features/qa-agent/phase2-evaluation.md). Un modelo fuera de la lista funciona, pero no se puntuó con el conjunto de calidad. |
| `isRestrictedModel(modelo)` | La regla de prefijo de la puerta (`rits/`, sin distinguir mayúsculas). Un servidor la usa para no ofrecer ids restringidos. |
| `isValidModelId(modelo)` | La regla de caracteres y longitud de `model`. |

El agente no decide qué modelos ofrece una instalación: esa lista la tiene el [servidor](../server/README.md) (`QA_AGENT_SELECTABLE_MODELS`).

### Añadir y validar un modelo

1. **Ofrecerlo a la aplicación.** Añade su id a `QA_AGENT_SELECTABLE_MODELS` en el servidor (separado por comas, máximo 20, nunca `rits/*`) y reinicia. Mientras no esté evaluado, la interfaz lo marca como "sin validar".
2. **Evaluarlo** contra el conjunto de calidad: `npm run evaluate -- --model <id>` (llamadas reales a ICA; guarda en `evaluations/`), luego `npm run score -- evaluations/<archivo>.json`, y compara con [`golden/thresholds.json`](./golden/thresholds.json) y la [puerta de calidad](../docs/features/qa-agent/quality-gate.md).
3. **Registrarlo.** Si pasa, anota el resultado en el documento de evaluación y añade el id a `VALIDATED_MODELS` en [`src/contract/schemas.ts`](./src/contract/schemas.ts). Si el modelo está aprobado para datos autorizados, añádelo también a `QA_AGENT_AUTHORIZED_MODELS`, **después** de que Seguridad/TI lo confirme.

## Ejecución web de los casos: bucle adaptativo (contrato 0.5.0)

Requisitos y criterios: [`docs/features/qa-agent-web-execution`](../docs/features/qa-agent-web-execution/requirements.md) (X-38 a X-48). El agente **no tiene navegador**: habla con uno a través del puerto `BrowserDriver`; el adaptador real (Playwright) vive en el servidor y los tests usan uno falso. Todo lo que devuelve el modelo es una propuesta que se valida y **nunca se ejecuta como código**; el veredicto lo calcula el *runner* a partir de lo que dice el *driver*.

No hay un plan de antemano: para cada caso el agente **observa la página real, decide UNA acción, la ejecuta y vuelve a observar** (menú, buscador, enlaces, cerrar un aviso que tapa la página) hasta poder comprobar el resultado esperado.

| Pieza | Qué hace |
| --- | --- |
| `decideNextAction(input, deps)` | El caso (título, precondiciones, datos, pasos, resultado esperado) + `observation {url, title, snapshot}` + `history` (últimas 12 acciones) + `remainingActions` + nombres de datos de prueba + `dataAuthorization` → `completed` con `decision` = `{kind: "act", step, reason}`, `{kind: "ready_to_check", checks, reason}` o `{kind: "cannot_continue", reason}`; o `failed` / `blocked` como las demás operaciones (misma puerta, mismo `model`, un intento de reparación). `reason` es una frase en español que se muestra en vivo. Una acción solo puede actuar sobre algo que la observación muestra (si no, se repara una vez): así no inventa «Auriculares inalámbricos» en una página que no los tiene. |
| `buildObservation(rawAriaSnapshot, {url, title})` | Función pura que el *driver* del servidor usa para armar lo que lee el modelo: URL y título, un aviso si la página parece un muro de robots o CAPTCHA, los **diálogos** (tapan la página), la **búsqueda**, la **navegación**, los encabezados y el resto de elementos interactivos. Nombres a 80 caracteres (un nombre cortado termina en `…` y se busca por prefijo), duplicados fusionados con su cantidad (`(x3)`: el modelo elige con `index`), 7.000 caracteres como máximo, conservando siempre la caja de búsqueda y la navegación principal aunque la página tenga miles de elementos. |
| `exploreSite({driver, baseUrl, maxPages, signal})` | Lee la app sin cambiarla (solo enlaces visibles del mismo origen, hasta 8 páginas). **Ya no es necesaria**: solo da al agente la lista de páginas (URL y título) en su primera decisión de cada caso. Si falla, `exploration: "failed"` y nunca lanza. |
| `runCases({cases, driver, deps, baseUrl, dataAuthorization, testData, model, signal, onEvent, tokenBudget, ...})` | Ejecuta el bucle de cada caso; devuelve un `RunResult` (esquema `RunResultSchema`). |
| `exportPlaywrightSpec(cases, {baseUrl})` | Genera de forma determinista un archivo `@playwright/test` **desde la traza**, sin modelo. |

**Pasos** (`ExecutionStepSchema`): conjunto cerrado `goto`, `click`, `fill`, `select`, `press`, **`dismiss_overlay`**, **`scroll`**, `expect_visible`, `expect_text`, `expect_url`. Un destino es `{role, name}` (rol de un conjunto cerrado), `{label}` o `{text}`, con un `index` opcional (0 a 20) para elegir entre varias coincidencias; no hay CSS, scripts, código libre, subida ni descarga. `goto` y `expect_url` aceptan una ruta o una URL http(s); el *runner* y el exportador rechazan otro origen. Cada paso lleva `advances` (reemplaza a `caseStep`): el número del paso del caso al que sirve, o `"obstacle"` si solo quita algo que tapa la página (un aviso, un diálogo de ubicación). Las comprobaciones solo pueden llevar un número. El valor de `fill`/`select` es un literal o un único `{{nombre}}`. Una acción nunca es una comprobación y una decisión `ready_to_check` solo lleva comprobaciones. **`dismiss_overlay`** (X-67) no lleva destino y siempre es un obstáculo: el *driver*, no el modelo, prueba en orden Escape, un control de cierre dentro del diálogo o *overlay* de arriba, los elementos con «close» o «dismiss» en su clase o id, y un clic en el fondo, y dice cuál funcionó (nunca toca algo de la lista de seguridad). **`scroll`** (`direction: down|up`, una pantalla) no lleva destino y no avanza nada por sí solo (X-71).

**Veredictos** (`runCases`), calculados solo con los resultados del *driver* para las comprobaciones **aceptadas**:

- `passed`: todas las comprobaciones que se ejecutaron se cumplieron **y el resultado esperado quedó verificado**: por un texto literal (citado en el caso o visible en la página) que habla del resultado esperado, o por una **verificación por interpretación** con evidencia real (ver abajo).
- `failed`: el agente llegó al lugar y una comprobación no se cumplió (con paso, esperado, observado y su imagen).
- `blocked`: no pudo llegar: una **muralla** (CAPTCHA o robots, error del sitio), un `cannot_continue` aceptado tras la política de persistencia (más abajo), bucle, **deriva**, límite, app inalcanzable, navegación fuera del sitio, falta un dato de prueba (al usarlo) o presupuesto agotado. El motivo dice, en español, qué dijo el agente y **qué formas probó**.
- `failed` también cubre **llegó al lugar del caso pero lo que el caso necesita no está** (X-72): un producto buscado que el sitio no tiene termina `failed` («Llegó al lugar del caso (paso 2 de 3) pero no encontró lo que el caso necesita: …»), nunca `blocked`.

**Regla de anclaje (X-41, revisada): el resultado esperado es una referencia, no un texto que buscar.** Un caso como «Se muestra el catálogo de productos.» describe un resultado en prosa, quizá en otro idioma que la página; convertirlo en `expect_text "catálogo de productos"` fallaba tras esperar los 10 s aunque la página mostrara `/inventory.html` con «Products». Ahora una comprobación literal solo puede usar texto **real**: **(i)** citado textualmente en el caso, entre comillas `"..."`, `“...”`, `«...»` o comillas invertidas, en los pasos o el resultado esperado (un mensaje exacto, un encabezado, una ruta), o **(ii)** que la página muestra ahora (un nombre, encabezado o título de la observación, o su dirección; sin distinguir mayúsculas). Una comprobación cuyas palabras no están en ninguno de los dos sitios **no se ejecuta contra la página** (no espera nada: falla rápido) y el resultado esperado se verifica por interpretación. Lo que el caso cita entre comillas en el **resultado esperado** se comprueba siempre de forma literal: si el modelo no lo propuso, el *runner* agrega esa comprobación él mismo, así el modelo no puede esquivar un mensaje exacto.

**Verificación por interpretación (`verifyExpectation`, `src/execution/verify-expectation.ts`).** Una llamada extra y acotada (como máximo **una por caso**, contada en tokens, presupuesto y costo como las demás) con el resultado esperado, la URL, el título, la observación enmascarada y el **texto visible de la página** (`pageText` del *driver*: en muchas páginas «Products» es un `span`, no un encabezado). Responde `{met, evidence, reason}` y juzga el **significado** (un resultado en español contra una página en inglés). El *runner* acepta `met: true` **solo si `evidence` es un fragmento real** de la observación, del texto visible o de la URL (sin distinguir mayúsculas); una cita inventada o traducida cuenta como «no cumplido». Se usa cuando: hay una comprobación sin base, o ninguna comprobación literal que se cumplió habla del resultado esperado (una comprobación visible pero ajena, como «el enlace Help», no prueba nada), o un texto que estaba visible dejó de estarlo. Un literal que **sí** cita el caso y no se cumple es un fallo real: el juez ni se consulta. Si no se puede juzgar (error del modelo, respuesta inválida tras la reparación) el caso queda `blocked`, no `failed`. La entrada de la traza lleva `verifiedBy: "literal" | "semantic"`, y para `semantic` también `evidence` e `interpretation`; el informe muestra «Verificada por interpretación: <evidencia>». Un fallo dice qué se esperaba y qué muestra la página (URL, título, encabezados y primer texto), no solo «no se cumplió en el tiempo límite». El spec exportado reemplaza el literal inalcanzable por su evidencia (`toContainText` o `toHaveURL`).

**Avance del caso (X-49 a X-51).** El agente se mantiene en el caso porque el *runner* (y no el modelo) lleva la cuenta, con una función pura (`src/execution/tracker.ts`):

- *Paso alcanzado*: el más alto al que llegó una acción que **funcionó**. Una acción puede servir al paso actual, al siguiente o volver uno atrás; saltarse pasos o volver más atrás se rechaza con el motivo y qué hacer. Un rechazo es una decisión fallida: el agente lo lee en su historial y cuenta para las 3 fallas seguidas.
- *Obstáculos* (X-70): un clic, una tecla o `dismiss_overlay` pueden ser `"obstacle"`; máximo **6 seguidos y 10 por caso** (los que fallan también cuentan). **Ya no cuentan para la deriva**: despejar un aviso no es vagar. Un `scroll` es neutro: no gasta obstáculo, no exige paso y sí cuenta para la deriva. Se etiquetan en la traza y en el spec.
- *Deriva*: si pasan **8 acciones sin llegar a un paso nuevo** (valen acciones que fallan, se rechazan, respuestas inválidas y *scrolls*; no los obstáculos), el caso queda `blocked` con «El agente no avanza hacia el caso…», con el paso al que llegó y lo último que intentó; la traza se conserva. El primer paso alcanzado reinicia la cuenta, así que un agente que vaga necesita 9 acciones.
- *Persistencia* (X-69, X-72): el agente **no se rinde al primer obstáculo**. Un `cannot_continue` se acepta de inmediato solo si la observación trae el aviso de **error del sitio**, o si el caso ya **ejecutó 8 acciones**. Un muro de **robots/CAPTCHA** ya **no** corta el caso: es solo una pista, el aviso le pide al agente seguir (ignorar o cerrar la verificación, rodearla con el buscador, la navegación o un `goto`) y su `cannot_continue` pasa por las mismas dos devoluciones que cualquier obstáculo. Si no, **las dos primeras respuestas se rechazan** con una guía que lista, a partir de la traza, las formas que todavía no probó (clic por texto con un destino `{text}` o una línea `CLICKABLE`, Escape, `dismiss_overlay`, *scroll*, rodear el obstáculo con el buscador o un `goto`; Escape y `dismiss_overlay` solo si se informa una ventana encima) y **la tercera seguida se acepta**. Cada rechazo es una **nota `give_up`** en la traza (estado `refused`, sin paso, con la razón del agente y la guía): no cuenta como acción fallida ni rompe la regla de las 3 fallas seguidas, pero **cada decisión gasta tokens y cuenta en el presupuesto**. Si lo aceptado ocurre **en el lugar del caso** (todos los pasos menos, quizá, el último ya trabajados), el caso termina `failed`; si no, `blocked`. La guía del modelo le pide, estando allí, pedir `ready_to_check` con comprobaciones que citen el resultado esperado: el navegador dice la verdad y el veredicto es `failed`. Tras un destino no encontrado, la guía sugiere otro tipo de destino (texto, etiqueta, `index`) y `dismiss_overlay` si hay una ventana encima.
- *Cobertura antes de comprobar (X-52)*: `ready_to_check` se rechaza si quedan pasos del caso sin trabajar, y la respuesta los lista con su texto. La comprobación que verifica el último paso lo cubre, porque ese paso suele ser la comprobación misma.
- *Resultado esperado (X-52, revisado)*: ya no se rechaza una decisión por no citar el resultado esperado (esa regla forzaba a buscar la prosa literalmente en la página). Con `expectedResult`, el caso solo puede pasar si lo verifica una comprobación literal que lo cite (palabras citadas en el caso, o visibles y tomadas del resultado esperado: sin acentos, mayúsculas ni puntuación, singular y plural iguales, y una palabra de 3 letras o menos solo vale entera) o la verificación por interpretación. Sin `expectedResult`, se juzga el título del caso.
- Cada decisión recibe el caso entero y `progress {done, current, next, total, obstaclesUsed}`; el evento `case_progress {caseId, reached, total}` avisa en vivo y el resultado trae `reached` y `totalSteps`.

**Lista de seguridad (X-48).** Se rechaza un clic cuyo destino parece comprar, pagar, confirmar un pedido o eliminar/cerrar la cuenta («buy now», «place order», «pay», «confirm payment», «delete account», «comprar ahora», «realizar pedido», «pagar», «eliminar cuenta»…) salvo que ese texto exacto esté en el caso. Un rechazo es una decisión fallida: el agente recibe el motivo.

**Límites** (constantes exportadas): 20 casos por ejecución, **25 acciones por caso** (cada decisión que propone algo cuenta, se ejecute o se rechace), 10 s por paso, **30 min** por ejecución y un **presupuesto de tokens** (`tokenBudget`, por defecto 400.000; el servidor lo fija con `QA_AGENT_EXEC_TOKEN_BUDGET`). **Detección de bucles:** 3 acciones seguidas que fallan o se rechazan, o la misma acción dos veces en la misma URL, terminan el caso como `blocked`. **Presupuesto:** se suma el uso de cada llamada al modelo; al superarlo, el caso en curso y los siguientes quedan `blocked` con ese motivo y se conservan los resultados parciales (`budgetExhausted`, `usage`, `tokenBudget` van en el resultado). `runCases` solo puede bajar los límites (opción `limits`) y lanza `RunInputError` antes de abrir nada (21 casos, ids repetidos, URL base o presupuesto no válidos). Abortar la `signal` cancela rápido, cierra el navegador (siempre, en `finally`, con 5 s de tope) y conserva lo ya ejecutado.

**Coste.** Una decisión envía unos 9.600 a 16.400 caracteres (prompt de sistema ≈ 7.200, observación ≤ 7.000 con la sección `CLICKABLE`, caso, progreso e historial el resto): del orden de 2.400 a 4.100 tokens de entrada y ~100 de salida. Un caso que gasta sus 25 acciones cuesta como máximo ≈ 105.000 tokens; los rechazos de rendición (a lo sumo 2 por tanda) son decisiones extra de ≈ 3.000 a 4.000 tokens cada una y también cuentan, así que el peor caso con persistencia ronda 115.000 a 125.000 tokens (más del doble si cada respuesta necesitara reparación). El presupuesto de 400.000 alcanza para unos 3 casos así de largos o unas 100 decisiones normales.

**Datos de prueba** (`testData`: nombre → valor). El *runner* sustituye el valor justo antes de `driver.perform`. Ningún valor aparece en una solicitud a ICA (el texto del caso se enmascara como `(test data nombre)` y **la observación se limpia**, porque la página puede mostrar lo que se escribió), ni en eventos, mensajes de error, traza o resultados (se reemplaza por `[redacted]`). Un nombre usado sin valor, o con valor en blanco, bloquea el caso en ese momento.

**Qué se enmascara y qué nunca** (`src/execution/redaction.ts`, una sola regla que usan el agente y el servidor). Un valor se reemplaza donde puede ser un dato escrito o su eco: el valor que escribe un `fill`/`select`, el valor de un campo de la página (`textbox "Usuario" = "..."`, **de cualquier largo**) y el texto libre (razones, mensajes del driver, título, encabezados, URL) **solo si el valor tiene 4 caracteres o más** (`MIN_FREE_TEXT_LENGTH`): uno más corto es parte de cualquier palabra y la corrompería ("Reset App State" quedaba `Reset [redacted]pp St[redacted]te`). **Nunca** se reemplaza el destino de un paso (rol y nombre, label o texto del elemento que se clickea, rellena o comprueba), ni el nombre de un link, botón o campo en la observación, ni la descripción del paso armada con ellos: es texto de la página, no un dato. Antes, un dato igual a una palabra de la página (por ejemplo `Logout`) convertía el destino en `"[redacted]"`, el modelo copiaba ese literal y el navegador lo buscaba para siempre. El ejecutor siempre recibe el paso real: lo enmascarado es solo la copia que se muestra y se guarda. Límite conocido: un dato que coincide con el nombre de un elemento interactivo se ve en la observación como el nombre que es (es texto de la interfaz, no un valor escrito).

**Traza** (`CaseResult.trace`): cada decisión que llegó al *runner*, con `index`, `advances`, `action`, `description` (con `{{marcadores}}`), `reason` (la frase del agente), `status` (`ok`, `failed` o `refused`), `observed`, `screenshot` (id de la imagen tomada justo DESPUÉS del paso, sea cual sea su resultado; falta en un paso `refused` y cuando no se pudo tomar) y el `step` tal como se propuso.

**Eventos** (`onEvent`, `RunEventSchema`): `run_started`, `exploration_finished`, `case_started`, `case_progress {caseId, reached, total}`, `step_started {caseId, index, description, reason, advances}`, `step_finished {caseId, index, status, observed?, screenshot?}`, `case_finished`, `run_finished`. Un *listener* que lanza no detiene la ejecución.

**Exportar el spec (X-45).** Sale de la traza: solo los pasos que funcionaron más las comprobaciones aceptadas que se ejecutaron (una que no se cumplió se queda: repetirla muestra el defecto), con la razón del agente como comentario: `// Case step N: …` o `// Obstacle (a dialog or banner that blocked the page): …`. Un test por caso con `getByRole` / `getByLabel` / `getByText` (coincidencia exacta; por prefijo si el nombre quedó cortado con `…`; `.nth(i)` si hay `index`), `toBeVisible`, `toContainText` y `toHaveURL`. Los marcadores `{{usuario}}` se leen de `TEST_DATA_USUARIO`; la base, de `BASE_URL`. Un caso sin comprobación aceptada, o con un paso que sale del origen, se escribe como `test.fixme`.

**Qué se eliminó.** `planExecution` y `healStep` (y sus esquemas, `effectivePlan` y el concepto «reparado») ya no existen: el bucle los reemplaza (X-45). Nadie más los usaba.

### El puerto `BrowserDriver`

Definido en [`src/execution/driver.ts`](./src/execution/driver.ts); el contrato completo del adaptador está documentado ahí.

| Método | Descripción |
| --- | --- |
| `open(url, {timeoutMs})` | Navega. `blocked_navigation` si el host no está permitido; `error` si no responde. |
| `reset()` | Limpia cookies y almacenamiento; cada caso empieza limpio. |
| `snapshot()` | `{url, title, text}`: la observación que lee el modelo, armada con `buildObservation` (≤ 7.000 caracteres). Nunca una imagen. |
| `visibleLinks()` | URLs absolutas de los enlaces visibles; el filtro de origen lo hace el agente. |
| `perform(step, {value?, timeoutMs})` | `{ok: true}` o `{ok: false, kind, observed?}` con `kind` = `target_not_found`, `check_failed`, `blocked_navigation` o `error`. Los `expect_*` los decide el *driver* (`urlMatches` está exportado) y el *runner* los convierte en veredicto. |
| `screenshot(label)` | Guarda una imagen de la parte visible y devuelve su id (nombre de archivo). El *runner* la pide **después de cada paso ejecutado** (no de uno rechazado), con su propio límite de 5 s aparte del límite del paso, y la omite si la ejecución se canceló. Si lanza o tarda demasiado, el paso solo queda «sin imagen»: su estado no cambia. No cuenta para el presupuesto de tokens, y ninguna imagen ni su id llegan al modelo. |
| `close()` | Cierra el navegador; idempotente. |

Las pruebas (`test/execution-*.test.ts`) usan un `BrowserDriver` y un cliente ICA falsos: ninguna abre un navegador ni llama a la red.

## La puerta de autorización

`evaluateGate` ([`src/gate`](./src/gate/index.ts)) se ejecuta antes de enviar nada a ICA. Una solicitud bloqueada devuelve una respuesta `blocked` con la validación necesaria; no se envía nada.

**Decisión de producto: se quitó la restricción de credenciales** (eliminada por decisión de producto: los datos son siempre datos de prueba). Ningún texto que llega al agente se escanea en busca de contraseñas, claves o tokens, en ninguna operación (revisión, mejora, verificación, casos, `decideNextAction`). El valor `credentials_detected` se **conserva** en el enum de `BlockedResponse` del contrato solo para que respuestas o archivos antiguos sigan validando, pero el agente **nunca lo emite**. Lo que no cambió: los **datos de prueba de una ejecución** (`{{nombre}}`) nunca van al modelo, a los registros ni a los informes, y `decideNextAction` sigue rechazando que el modelo proponga un valor secreto literal en un paso (`containsCredential`, en [`src/gate/credentials.ts`](./src/gate/credentials.ts)): el paso debe usar un marcador `{{nombre}}`.

| Motivo | Cuándo |
| --- | --- |
| `model_not_permitted` | El modelo realmente usado está restringido por ICA (`rits/*`) o no está en la lista aprobada para datos autorizados. |
| `authorization_missing` | Se envían datos autorizados pero ningún modelo está aprobado para ellos en este entorno. |

Límites conocidos:

- No puede verificar un `authorizationRef`; hace cumplir la declaración más la configuración de modelos aprobados. La autorización real la dan el dueño de la información y Seguridad/TI.
- Como el texto no se filtra, no envíe secretos reales: la aplicación asume que todo lo que se escribe es dato de prueba.

## Configuración

| Variable | Para qué sirve |
| --- | --- |
| `ICA_API_KEY` | Obligatoria. Clave de desarrollador de ICA. Expórtala solo en tu terminal. |
| `ICA_BASE_URL` | Opcional. Debe ser https y un host `ibm.com`. Por defecto, la API de producción de ICA. |
| `ICA_ALLOW_CUSTOM_HOST` | Opcional. `true` permite un host que no sea ibm.com. Úsalo solo si Seguridad/TI lo confirmó. |
| `ICA_TIMEOUT_MS` | Opcional. Tiempo máximo por solicitud en ms, entre 1000 y 600000. Por defecto 180000, porque una revisión completa es una generación larga. |
| `QA_AGENT_MAX_TOKENS` | Opcional. Límite de tokens de salida, mínimo 256. Por defecto 16000. Los modelos de razonamiento gastan parte pensando; con 8000 una revisión de nueve casos se cortó. |
| `QA_AGENT_MODEL` | Opcional. Por defecto `gpt-6.1-terra`; `claude-sonnet-5-5` también se evaluó. |
| `QA_AGENT_AUTHORIZED_MODELS` | Opcional, separado por comas. Modelos confirmados con Seguridad/TI para datos autorizados. Vacío significa que solo se aceptan datos sintéticos. |

## Cómo funciona una revisión

Código en [`src/review`](./src/review):

1. La solicitud se valida y pasa por la puerta. Si no, no se envía nada a ICA.
2. El prompt lleva la guía de técnicas ISTQB. La historia viaja como JSON dentro de etiquetas `<story_input>` y se trata como **datos, nunca como instrucciones**.
3. La respuesta debe ser un objeto JSON que cumpla el contrato. El agente además comprueba que cada criterio citado existe, que cada cita aparece literal en su fuente y que la cobertura está contabilizada.
4. Si la respuesta falla una comprobación, el modelo recibe un intento de reparación con los motivos. Si sigue fallando, la respuesta es `failed` con `invalid_model_output`.
5. El agente fija `reviewStatus: "proposed"` por sí mismo.

Detalles que conviene saber:

- Algunos modelos de ICA rechazan parámetros de muestreo (`claude-sonnet-5-5` solo acepta `temperature=1`), por eso el agente no envía `temperature`: la consistencia viene del prompt, el esquema y la validación.
- ICA sirve solicitudes idénticas desde una caché: cinco ejecuciones iguales dieron resultados idénticos, con 3 s de latencia tras una primera llamada de 20 a 90 s. Por eso `npm run evaluate` añade una etiqueta de ejecución a cada repetición, para que cada una sea una llamada real.
- Si la respuesta se corta por el límite de tokens, no se repara (reenviarla repetiría el corte): falla enseguida y el mensaje dice que hay que subir `QA_AGENT_MAX_TOKENS`.

## Comandos

```bash
npm install
npm test
npm run typecheck
npm run ica:smoke                     # un prompt sintético por la puerta y el cliente de ICA
npm run review -- <solicitud.json> [--md]
npm run evaluate -- [--model <id>] [--runs <n>] [--concurrency <n>] [--only <a,b>] [--mode full|cases] [--cases-pipeline two_stage|single]   # todos los ejemplos; guarda en evaluations/
npm run score -- <evaluations/archivo.json>      # recall, veredictos y cobertura contra golden/, con umbrales provisionales
npm run converge -- [--stories <a,b>] [--max-rounds <n>] [--model <id>] [--concurrency <n>]
```

La carpeta [`golden/`](./golden) tiene una clave de respuestas por ejemplo (defectos plantados, veredictos aceptables, técnicas esperadas) y `thresholds.json`. Ver la [puerta de calidad](../docs/features/qa-agent/quality-gate.md). La clave de ICA se lee de la variable `ICA_API_KEY` y no debe guardarse jamás en este repositorio.

## Estructura

```
agent/
  src/
    index.ts          entrada de la biblioteca
    config.ts         variables de entorno
    contract/         esquemas, cierre, rondas, pasos y resultados de ejecución (sin APIs de Node: la web los importa)
    gate/             puerta de modelo y autorización (sin escaneo de texto) y el chequeo de valores secretos en pasos propuestos
    ica/              cliente de ICA y sus errores
    review/           prompts, validación y ejecución de la revisión
    chain/            mejorar y verificar, y la guarda anti-invención
    knowledge/        el paquete de conocimiento ISTQB (modules/) y el router
    design/           diseño de casos en dos etapas: prompts, validadores, reparación dirigida y muestreo
    execution/        decidir la acción siguiente, observación, bucle del caso, explorar, exportar el spec y el puerto BrowserDriver (sin navegador)
    evaluation/       resumen, puntuación y bucle de convergencia
    cli/              review, evaluate, score, converge, ica-smoke
  examples/           15 historias sintéticas
  golden/             claves de respuestas y umbrales
  test/               pruebas con clientes de ICA simulados
```

Para añadir una capacidad nueva con seguridad, ver [extender el agente](../docs/features/qa-agent/extending-the-agent.md).
