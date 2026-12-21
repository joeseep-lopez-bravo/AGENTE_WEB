# Servidor local

Servidor HTTP pequeño (Fastify) que une la interfaz y el agente. Es **el único sitio que conoce la clave de ICA**: el navegador nunca habla con ICA, solo con este servidor.

Lo que hace, en orden, con cada solicitud:

1. Comprueba que viene de la propia página (Host, origen, tipo de contenido, tamaño).
2. Valida el cuerpo contra el contrato del agente.
3. Comprueba que el modelo pedido está en la lista permitida.
4. Toma un hueco del límite de concurrencia y llama al agente.
5. Valida la respuesta antes de enviarla y sustituye los mensajes de los fallos externos por textos fijos en español.
6. Sirve además la interfaz ya compilada (`web/dist`).

```
navegador  -->  servidor (127.0.0.1:8787)  -->  agente (biblioteca)  -->  IBM ICA
```

No hay login, base de datos ni almacenamiento: no se guarda nada.

## Arrancar

Desde la raíz del repositorio (lo recomendado, porque compila las tres piezas en el orden correcto):

```bash
export ICA_API_KEY=...
npm start
```

Dentro de `server/`:

| Comando | Qué hace |
| --- | --- |
| `npm run build` | Compila a `dist/`. Necesita el build del agente hecho antes (el servidor lo usa por enlace simbólico a `agent/dist`). |
| `npm start` | `node dist/main.js`. |
| `npm test` | Pruebas con agentes simulados: nada llama a ICA. |
| `npm run typecheck` | `tsc --noEmit` estricto. |
| `npm run smoke` | Envía a un servidor en marcha el ejemplo `authorization-gate` (datos autorizados sin modelo aprobado) y espera `blocked`. No gasta tokens. La puerta ya no escanea credenciales (decisión de producto: son datos de prueba), así que ese ejemplo es el que sirve de comprobación. |
| `npm run smoke:run` | Una ejecución web real contra el sitio de práctica, sin ICA (ver más abajo), más la observación de Wikipedia y Amazon. Necesita red y Chromium. |
| `npm run smoke:observe [url...]` | Abre páginas reales y muestra lo que leería el modelo (tamaño, búsqueda, navegación). Sin modelo. |

Si falta `ICA_API_KEY`, o una variable tiene un valor no válido, el servidor **no arranca** y dice cuál es el problema, sin imprimir nunca su valor.

## Rutas

Las tres rutas de operación comparten una sola implementación, así que todas las reglas de abajo valen para las tres.

| Ruta | Cuerpo | Respuesta | Función del agente |
| --- | --- | --- | --- |
| `POST /api/review` | `ReviewRequest` (con `mode`, `casesInput`, `model`, `round`, `askedQuestions` opcionales) | `ReviewResponse` | `reviewStory` |
| `POST /api/improve` | `ImproveRequest` | `ImproveResponse` | `improveStory` |
| `POST /api/verify` | `VerifyRequest` | `VerifyResponse` | `verifyImprovement` |
| `GET /api/models` | sin cuerpo | `{ default, models: [{ id, label, validated }] }` | lista de modelos permitidos |
| `GET /api/health` | sin cuerpo | `{ status, model, contractVersion }` | nada sensible |
| `GET /api/runs/config` | sin cuerpo | `{ allowedHosts, openMode, defaultHeaded, limits }` | modo, extras permitidos y límites, para la interfaz |
| `POST /api/runs` | `{ baseUrl, cases, testData?, model?, headed?, explore?, dataAuthorization }` | **202** `{ runId, status: "running" }` | `runCases` en segundo plano |
| `GET /api/runs/:id` | sin cuerpo | `{ runId, status, startedAt, finishedAt?, durationMs, model, headed, progress, result?, error? }` | estado y avance, sin datos de prueba |
| `DELETE /api/runs/:id` | sin cuerpo | igual que `GET`, ya cancelada (hasta 5 s esperando el cierre del navegador) | aborta la ejecución |
| `GET /api/runs/:id/evidence/:file` | sin cuerpo | `image/jpeg` | imagen tomada después de un paso ejecutado (X-54) |
| `GET /` y estáticos | | la web compilada | |

### Ejecución web de los casos

`POST /api/runs` valida, en este orden y antes de abrir nada: el cuerpo (400), el modelo (400), el sitio (reglas del modo y respuesta DNS, 400) y el hueco único (409 si ya hay una ejecución). Solo entonces responde 202 y arranca el navegador en segundo plano. Una ejecución sigue aunque el navegador de la interfaz se desconecte; se detiene con `DELETE` o al apagar el servidor.

**Qué sitios se pueden probar** (`QA_AGENT_EXEC_ALLOWED_HOSTS`, X-24 a X-26 revisados):

| Valor | Modo | Qué permite |
| --- | --- | --- |
| ausente, vacío o `*` (por defecto) | abierto | Cualquier sitio **público** que la persona escriba, solo por https y puerto 443. `*` solo **nunca** permite localhost, http ni direcciones privadas. |
| `www.saucedemo.com,otro.com` | lista | Solo esos hosts (como antes). |
| `*,localhost` | abierto con extras | Abierto, más los hosts listados de forma explícita; `localhost` y `127.0.0.1` solo llegan a loopback si se listan, y son los únicos que admiten http. |

En modo abierto: la URL escrita y **todo host que la página pida** (subrecursos y redirecciones) se resuelven una vez por ejecución y se aborta la petición si alguna dirección no es pública; las **navegaciones del marco principal** quedan fijadas al host escrito (con o sin `www.`) y a los hosts listados: una redirección o un enlace a otro host se aborta, el caso queda `blocked` y el mensaje nombra el host y dice que se puede permitir en `QA_AGENT_EXEC_ALLOWED_HOSTS`. Los subrecursos de otros hosts públicos (CDN, tipografías, analítica) siguen cargando. Los 400 nombran el motivo en español (no es https, dirección interna o privada, usuario y contraseña en la URL, puerto) sin repetir credenciales; en modo lista el 400 nombra los sitios permitidos.

- `cases`: de 1 a 20 `TestCase` del contrato del agente. `testData`: hasta 30 `{ name, value }` con `name` `^[a-z][a-z0-9_]{0,31}$` y `value` de hasta 200 caracteres; el agente los usa como `{{name}}`. `dataAuthorization`: la misma convención que `/api/review` (`synthetic`, o `authorized` con `authorizationRef`). `headed` es `true` por omisión (navegador visible); `explore` es `true` por omisión (lee primero la app, solo para decirle al agente qué páginas existen: no es necesario).
- `progress` (X-46): `{ totalCases, exploration: "pending"|"ok"|"failed"|"skipped", pagesExplored, cases: [{ caseId, title, status: "pending"|"running"|"passed"|"failed"|"blocked", reached, totalSteps, steps: [{ index, description, reason, action?, advances, status: "running"|"ok"|"failed"|"refused", durationMs?, observed?, screenshot? }], result? }] }`. Los pasos **se agregan a medida que el agente los decide** (`step_started` los crea `running`, con su `reason` en español, su `advances` y su `action`; `step_finished` les pone el estado, lo observado y **el id de la imagen tomada después del paso** (`screenshot`; falta en un paso rechazado, que nunca se ejecutó, y en uno cuya imagen no se pudo tomar: ese paso conserva su resultado) y al terminar el caso se reemplazan por la traza completa. `advances` (X-49) es el número del paso del caso al que sirve la acción, o `"obstacle"` si solo quita un aviso o diálogo. `reached` es el paso más alto al que llegó una acción (lo avisa el evento `case_progress`) y `totalSteps` los pasos del caso; un caso que termina en `blocked` por deriva (8 acciones sin llegar a un paso nuevo, X-51) trae ese motivo en `result.cases[].reason`. `refused` es una propuesta que el *runner* no ejecutó (una comprobación que no está en el caso, un clic de compra, un paso fuera de orden, una repetición). **`action`** (X-67 a X-71) es el nombre de la acción (`click`, `dismiss_overlay`, `scroll`...) o `give_up`: una **nota** `refused` sin imagen que dice que el agente quiso rendirse y se le pidió probar otra vía (`observed` trae la guía). Cambió respecto de la 0.4.0: ya no hay `caseStep`, `pending`, `passed`, `repaired` ni `skipped`, ni el estado de caso `planning`.
- `status`: `running`, `completed`, `cancelled`, `timed_out` o `failed` (el navegador no pudo arrancar o error interno: `error` lo explica en español). `result` es el `RunResult` del agente, también tras cancelar (los casos terminados y el que estaba en curso, `blocked`), con `trace` por caso, `usage`, `tokenBudget` y `budgetExhausted`.
- Un id desconocido, o que no sean 32 caracteres hexadecimales, da 404. Se guardan las últimas 5 ejecuciones terminadas; la más antigua se borra, con su carpeta.
- Las respuestas de error usan la forma de siempre (`failed`, `input_invalid`). 409: `retryable: true`.
- `GET /api/runs/config` devuelve `{ allowedHosts: [], openMode: true, defaultHeaded: true, limits: { maxCases: 20, maxActionsPerCase: 25, stepTimeoutMs: 10000, runTimeoutMs: 1800000, maxTestData: 30, tokenBudget: 400000 } }`. En modo abierto `allowedHosts` solo trae los extras explícitos (puede ir vacío); en modo lista, los sitios permitidos y `openMode: false`.
- Evidencia (X-54 a X-56): **cada paso ejecutado** (acción, obstáculo o comprobación; haya funcionado o fallado) deja una imagen tomada justo después, solo de la **parte visible de la ventana** (1280 x 800 sin ventana; con el navegador visible, el tamaño de la ventana maximizada), en la carpeta de la ejecución. Es **JPEG de calidad 70**, no PNG: medido en el sitio de práctica pesa 93 KB contra 257 KB en la página de productos (la de inicio de sesión, 25 contra 29 KB) y en Wikipedia 142 KB contra 310 KB, con el texto legible; con hasta 500 imágenes por ejecución y 5 ejecuciones en memoria eso es lo que evita cientos de MB en disco (peor caso de ~75 MB por ejecución contra ~155 MB). El nombre del archivo debe cumplir `^[A-Za-z0-9][A-Za-z0-9_-]{0,80}\.jpg$` (un `.png` ya no se sirve), y la ruta resuelta debe quedar dentro de la carpeta de la ejecución (un enlace simbólico no se sigue). Cualquier otra cosa es 404. Se sirve como `image/jpeg` con `Cache-Control: no-store` y `X-Content-Type-Options: nosniff`. Si tomar la imagen falla, el paso no cambia. La carpeta de la ejecución que sale de las 5 que se conservan se borra, y todas se borran al apagar el servidor. Las imágenes pueden mostrar valores de datos de prueba (un usuario escrito en un campo): no se ocultan, y nunca van al modelo.

**Lo que ve el modelo (X-43).** `snapshot()` del adaptador devuelve la *observación* que arma la función pura `buildObservation` del agente a partir de `page.locator("body").ariaSnapshot()`: URL y título, los **diálogos** que tapan la página, la **búsqueda**, la **navegación**, los encabezados y el resto de elementos interactivos, con nombres a 80 caracteres (los cortados terminan en `…` y se resuelven por prefijo), duplicados fusionados (`(xN)`: el agente elige con `index`, `.nth(index)`) y 7.000 caracteres como máximo. **Además** `snapshot()` trae `pageText`: el texto visible del cuerpo (`innerText`, sin repetidos, 1.500 caracteres), que **no** va a la decisión (no cambia la observación) sino solo a la verificación por interpretación del resultado esperado, porque en muchas páginas un título como «Products» es un `span` y no aparece entre los elementos (ver «Verificación por interpretación» en el README del agente). Si el texto o el título parecen un muro de robots o CAPTCHA («captcha», «not a robot», «unusual traffic», «Just a moment»…) la observación lo avisa en una línea y el agente puede responder `cannot_continue`. Detección simple por frases, solo una pista. Tras navegar o pulsar se espera (hasta 4 s) a que la página termine de cargar, y una observación vacía se reintenta unos segundos: algunos sitios responden primero con un cascarón vacío (Amazon devuelve 202 y pinta 2 s después). Una comprobación sin `index` mira la primera coincidencia.

#### Instalar Chromium

La biblioteca `playwright` es una dependencia solo del servidor. El navegador se instala una vez:

```bash
cd server
npx playwright install chromium
```

Sin él, la ejecución termina como `failed` con el aviso en español. Con el navegador visible hace falta una sesión con pantalla; `headed: false` no la necesita.

**Tamaño de la ventana (X-66).** Con el navegador visible, la ventana **se abre maximizada**: el lanzador pasa `--start-maximized` (solo si no es headless), el contexto se crea con `viewport: null` (la página usa toda la ventana) y, como respaldo, se maximiza por el protocolo de DevTools (`Browser.setWindowBounds`, con un tope de 3 s; si falla o el navegador no lo ofrece, se ignora y la ejecución sigue en la ventana que tenga). Sin ventana (`headed: false`) el tamaño sigue fijo en 1280 x 800, para que imágenes y resultados sean comparables. La observación que lee el modelo no depende del tamaño de la ventana. Medido en `saucedemo.com` (lista de productos, pantalla de 1920 x 1050): la imagen de un paso pesa 111 KB a 1920 x 963 con ventana visible contra 93 KB a 1280 x 800 sin ventana, muy por debajo del tope de 5 s por captura (41 ms).

**Persistencia ante avisos (X-67 a X-71).** El *driver* ayuda al agente a no rendirse, con **un único script fijo** que corre en la página (`PAGE_SCAN_SCRIPT`, en `src/browser/pageScan.ts`; nunca incluye texto del modelo: la comparación con lo que el modelo pidió se hace en Node, sobre datos simples):
- **`dismiss_overlay`**: prueba en orden Escape; un control de cierre dentro del diálogo u *overlay* de más arriba (nombre, etiqueta, alt, título o texto «×», «✕», «x», cerrar, close, no gracias, luego…); los elementos cuya clase o id contiene `close` o `dismiss` (de a lo sumo 120 x 120 px); y un clic en el fondo. Cada clic va a un punto que el script verificó (visible, dentro de la ventana y no tapado). **Nunca** hace clic en algo cuyo texto, clase o id mencione una compra, un pago, un borrado o una cuenta. Si había un diálogo informado, «funcionó» significa que ya no está; devuelve la estrategia usada («Strategy used: clicked a close control, and the dialog closed.») o `target_not_found` con lo probado. Nunca lanza.
- **`scroll`**: la rueda del ratón, 600 px hacia abajo o arriba.
- **`click` con `{text}`**: primero la coincidencia exacta de Playwright (espera hasta 5 s), y si no está, el texto **normalizado** (recortado, NFKC, minúsculas; «×», «✕», «✖» y «x» son lo mismo) entre los elementos visibles sin rol, con un clic en su centro.
- **Observación**: la sección `CLICKABLE` (hasta 30 elementos visibles sin rol con texto o alt de a lo sumo 60 caracteres, primero los de cierre) y el aviso de diálogo se arman con ese script: `aria-modal`, `role=dialog`, o un elemento `fixed` con `z-index` >= 100 que cubre el 30 % o más de la ventana. Mientras hay un aviso encima, solo se listan elementos que se pueden alcanzar (lo que queda detrás no se ofrece).
- **Espera de carga**: tras un clic, una tecla, un `dismiss_overlay` o una navegación, antes de observar se espera `domcontentloaded` y hasta 5 s de red inactiva, en el mejor esfuerzo (un sitio que nunca queda inactivo solo cuesta la espera; un paso tranquilo como escribir o desplazarse no la paga).

#### Probarlo contra un sitio real: `npm run smoke:run`

Hace **una** ejecución real contra `https://www.saucedemo.com`, sin navegador visible y **sin ICA**: un modelo simulado (que lee la observación real y la historia, como lo haría el de verdad) decide las acciones de tres casos: uno que exige **cuatro acciones** (iniciar sesión con dos datos de prueba, pulsar Login y abrir un producto del listado) y termina con una comprobación aceptada y otra **rechazada** por no estar en el caso, otro cuya comprobación no se cumple a propósito (veredicto `failed`, con captura) y otro que **vaga** (seis clics válidos e inofensivos que dicen servir al paso 1 pero nunca llegan al 2): la guarda de deriva lo termina `blocked` con «El agente no avanza hacia el caso» y conserva su traza, sin ejecutar ninguna comprobación. Respeta `QA_AGENT_EXEC_ALLOWED_HOSTS` como el servidor (modo abierto por defecto; con `QA_AGENT_EXEC_ALLOWED_HOSTS=www.saucedemo.com` corre en modo lista) y dice qué modo usó. Imprime la traza con la razón de cada paso, las duraciones, si **cada paso ejecutado tiene su imagen servida con HTTP 200** (cuenta y KB totales, también del caso que vaga) y que un paso rechazado no tiene, la observación del listado, si la exploración llegó al agente y que ningún dato de prueba llegó al modelo ni a la respuesta. Después abre **Wikipedia** y **Amazon** y muestra qué leería el modelo (tamaño, si se conservan la caja de búsqueda y la navegación, aviso de robots); `npm run smoke:observe [url...]` hace solo esa parte. Necesita red y Chromium; termina con código 0 solo si todas las comprobaciones pasan (la de Wikipedia es la que cuenta: un sitio puede bloquear a un robot, y eso se informa sin fallar).

**Escenarios de persistencia (X-67 a X-72), también en `smoke:run`.** Después del sitio de práctica levanta **dos tiendas locales** (`src/smokeFixtures.ts`, `127.0.0.1` en un puerto al azar, listadas como `*,127.0.0.1:<puerto>` como haría un operador; no usa la red) que muestran una ventana promocional cuyo «×» es un `<div class="close-btn">` **sin rol**, con un fondo oscuro, y detrás un buscador y una lista de productos. El modelo simulado reproduce el incidente: hace clic en el botón «×» por rol (falla tras 10 s), pulsa Escape (no cambia nada), **se rinde** (el *runner* lo rechaza con una guía y deja una nota `refused`), pide `dismiss_overlay` (cierra la ventana pulsando el control de cierre), busca el producto y lo comprueba: el caso **pasa**. En la segunda tienda el producto no existe: la comprobación no se cumple y el caso termina **`failed`**, no `blocked` (X-72). Imprime las trazas, que cada paso ejecutado tiene su imagen con HTTP 200 y que una nota rechazada no tiene imagen. **Lo que no verifica**: cómo se comportaría un modelo real (si etiqueta bien `advances`, si hace caso a la guía o si prefiere `dismiss_overlay`); eso necesita ICA.

**El cuerpo de una respuesta cumple siempre el contrato**: `completed`, `blocked` o `failed`. El código HTTP dice si el servidor pudo ejecutar la operación; el cuerpo dice qué pasó.

| HTTP | Cuándo | Cuerpo |
| --- | --- | --- |
| 200 | El agente terminó con cualquier resultado | `completed`, `blocked` o `failed` |
| 202 | `POST /api/runs` aceptado | `{ runId, status }` |
| 409 | `POST /api/runs` con otra ejecución en curso | `failed` · `input_invalid` · **reintentable** |
| 400 | JSON no válido, no cumple el contrato, o el modelo pedido no está permitido | `failed` · `input_invalid` · no reintentable. Nombra campos y reglas, nunca los valores enviados |
| 403 | `Host` distinto de `127.0.0.1`, `localhost` o `[::1]`, o `Sec-Fetch-Site` de otro origen | `failed` · `input_invalid` |
| 404 | Ruta desconocida bajo `/api` | `failed` · `input_invalid` |
| 413 | Cuerpo de más de 256 KB | `failed` · `input_invalid` |
| 415 | Tipo de contenido distinto de `application/json` | `failed` · `input_invalid` |
| 429 | Límite de operaciones simultáneas alcanzado | `failed` · `ica_unavailable` · **reintentable** |
| 500 | La salida del agente no cumplía el contrato, o el agente lanzó una excepción | `failed` · `internal_error`. No se devuelve nada de la respuesta inválida |

Detalle completo, con los mensajes fijos en español: [integración](../docs/features/qa-agent-web-app/integration.md).

### Casos en dos etapas (`mode: "cases"`)

Con `mode: "cases"` una sola solicitud hace **varias llamadas** al modelo: la etapa 1 (análisis de pruebas) y la etapa 2 (un caso por elemento de cobertura), cada una con su reparación. El servidor **no interpreta** esa respuesta: la valida contra el contrato del agente y la entrega tal cual, con los campos de la 0.6.0 (`meta.coverageItems`, `meta.coverage`, `meta.knowledgeModules`, `meta.knowledgeVersion`, `meta.sampling` y, en cada caso, `coverageItemId` y `riskLevel`). Un resultado **`partial`** (`meta.coverage.status`, con `failedChecks`) es un **200 `completed`**, no un error.

- **Tiempos.** `ICA_TIMEOUT_MS` (180 s por omisión) vale **por llamada**, no por solicitud. Una solicitud de casos puede hacer hasta **7 llamadas** en el peor caso (por etapa: la primera, una reparación de la respuesta y una reparación dirigida; más el único reintento sin `temperature` que ocurre una vez por proceso y modelo). Los tiempos del servidor HTTP se derivan de ese máximo (`7 × ICA_TIMEOUT_MS + 30 s`), así que no cortan una solicitud válida. Lo normal son 2 llamadas.
- **Tokens.** `QA_AGENT_MAX_TOKENS` (16.000 por omisión) también vale por llamada: la etapa 2 escribe un caso por elemento, hasta `4 × criterios + 3`. `QA_AGENT_EXEC_TOKEN_BUDGET` solo cuenta las llamadas de una ejecución web, no las de los casos.
- **Fallos de una etapa.** Si una etapa falla tras su reparación, la respuesta es el `failed` habitual (`invalid_model_output`) con un mensaje que nombra la etapa: «No se pudo completar el análisis de pruebas (etapa 1 de 2): …» o «… el diseño de los casos (etapa 2 de 2): …», con las reglas incumplidas (hasta 3, cortadas, solo nuestras) o el pedido de reintentar. Si la causa es el límite de tokens de salida, el mensaje dice en qué etapa ocurrió. El texto del modelo nunca llega al navegador.

### Casos en Gherkin (`gherkin: true`)

`POST /api/review` con `mode: "cases"` acepta `gherkin` (booleano, opcional, apagado por omisión; en otro modo o con otro tipo es un 400 que nombra el campo). El servidor **no cambia nada**: valida con el esquema del agente, lo pasa al pipeline de dos etapas y entrega la respuesta tal cual, con `meta.gherkin: true` y `gherkin` en cada caso (más los campos derivados `preconditions`, `steps`, `expectedResult` y `testData`). Un fallo de las listas que la única reparación no arregla es un **200 `partial`** con el código `gherkin_*` en `meta.coverage.failedChecks`. `POST /api/runs` acepta y conserva el `gherkin` de un caso (esquema del contrato); un Gherkin mal formado es un 400 que nombra el campo y nunca el valor. **Un esquema se ejecuta una vez por fila** (parte B): `progress.cases[].rows` lista cada fila desde el inicio («pending») y la actualiza con sus propios pasos, y el resultado trae `rows` dentro de cada caso. Los valores de las celdas se tratan como datos de prueba: el servidor los usa para limpiar todo evento y resultado antes de guardarlos y no salen en ninguna respuesta, registro ni solicitud al modelo. Límite: **30 ejecuciones por corrida contando cada fila** (`GET /api/runs/config` lo informa en `limits.maxExecutions`); pasarse es un 400 en español que dice cuántas hay. Detalle: [README del agente](../agent/README.md#casos-en-gherkin-g-01-a-g-15).

### El modelo

`model` es opcional. Si falta, se usa `QA_AGENT_MODEL`. El servidor solo acepta los ids de `GET /api/models`; cualquier otro recibe un 400 **antes** de tomar un hueco de concurrencia y antes de llamar a ICA:

> El modelo «x» no está disponible. Modelos permitidos: gpt-6.1-terra, claude-sonnet-5-5.

La lista sale de `QA_AGENT_SELECTABLE_MODELS`. Los ids `rits/*` se descartan al arrancar con un aviso en stderr.

## Configuración

| Variable | Por defecto | Notas |
| --- | --- | --- |
| `ICA_API_KEY` | obligatoria | Se lee una vez al arrancar. Nunca sale del proceso. |
| `PORT` | `8787` | 1 a 65535. |
| `HOST` | `127.0.0.1` | Cambiarlo es inseguro sin control de acceso: no hay login. Se imprime un aviso. |
| `MAX_CONCURRENT_REVIEWS` | `2` | 1 a 100. Un solo límite compartido por las tres rutas de operación. |
| `QA_AGENT_MODEL` | `gpt-6.1-terra` | Modelo predeterminado; siempre es el primero de la lista. |
| `QA_AGENT_SELECTABLE_MODELS` | el predeterminado y los evaluados | Hasta 20 ids separados por comas. Un id no válido detiene el arranque. |
| `LOG_FAILURE_DETAIL` | apagada | `1` o `true`: imprime una línea `failure_detail` en stderr con ruta, código y el mensaje real del agente. Solo para diagnóstico: puede contener texto de la historia, y **nunca** llega al navegador ni al registro de acceso. |
| `QA_AGENT_EXEC_ALLOWED_HOSTS` | `*` | Qué sitios puede visitar una ejecución web: `*` (por defecto) es el **modo abierto**, cualquier sitio público con https. Una lista separada por comas de `host` o `host:puerto` (hasta 20, sin esquema, ruta ni credenciales) es el **modo lista**: solo esos hosts. `*` se combina con extras explícitos (`*,localhost`). Solo https y puerto 443, salvo que la entrada indique el puerto; únicamente `localhost` y `127.0.0.1` listados admiten http y loopback. Una entrada no válida detiene el arranque sin imprimirla. |
| `QA_AGENT_EXEC_TOKEN_BUDGET` | `400000` | Tokens que pueden sumar las llamadas al modelo de **una** ejecución web (X-44). Entre 10000 y 5000000; fuera de ese rango detiene el arranque nombrando la variable. Al agotarse, el caso en curso y los siguientes quedan `blocked` y se conservan los resultados parciales. Se informa en `GET /api/runs/config` (`limits.tokenBudget`) y en el resultado. |
| `WEB_DIST_DIR` | `web/dist` | Carpeta de la web compilada. |
| `ICA_TIMEOUT_MS`, `QA_AGENT_MAX_TOKENS`, `QA_AGENT_AUTHORIZED_MODELS`, `ICA_BASE_URL`, `ICA_ALLOW_CUSTOM_HOST` | ver [agente](../agent/README.md#configuración) | Las lee el cargador del propio agente. |

Los tiempos del servidor HTTP se derivan solos de `ICA_TIMEOUT_MS` (por llamada; ver [casos en dos etapas](#casos-en-dos-etapas-mode-cases)).

## Seguridad en pocas líneas

| Propiedad | Cómo |
| --- | --- |
| La clave no sale | Solo la usa el cliente de ICA dentro del proceso. La web compilada no la contiene. |
| El navegador no llama a ICA | Política de seguridad de contenido `connect-src 'self'`, más `nosniff`, `no-referrer` y `Cache-Control: no-store` en la API. |
| Solo loopback | Escucha en `127.0.0.1` y rechaza (403) cualquier `Host` ajeno, para evitar *DNS rebinding*. |
| Sin solicitudes de otros sitios | Solo `application/json`, sin cabeceras CORS, y rechazo de `Sec-Fetch-Site` `cross-site` o `same-site`. |
| Entradas acotadas | Cuerpo de 256 KB como máximo, esquema validado antes de gastar nada, concurrencia limitada. |
| Salidas acotadas | Toda respuesta se valida; ante una violación el cliente recibe un `internal_error` genérico. |
| Registro sin secretos | Una línea JSON por solicitud con método, ruta (sin query), estado, duración, resultado y código de error. Nunca cuerpos, mensajes de fallo, texto de historias ni la clave. |
| Cancelación | Si el navegador se desconecta, se aborta la llamada a ICA en curso y se libera el hueco. |

### Seguridad de la ejecución web

| Propiedad | Cómo |
| --- | --- |
| Qué sitios (X-24) | `QA_AGENT_EXEC_ALLOWED_HOSTS`: por defecto cualquier sitio público (modo abierto); una lista restringe a esos hosts. La URL se valida antes de abrir nada: https, sin usuario ni contraseña, puerto 443 (o el de la entrada) y, en modo lista, host de la lista. Los mensajes nombran el motivo y nada más de la URL. |
| Sin direcciones internas (X-25), la defensa principal | Tras resolver el nombre (todas sus direcciones), se rechaza loopback, privadas (10/8, 172.16/12, 192.168/16), *link-local* y metadatos (169.254/16), CGNAT, multicast, `::1`, `fc00::/7`, `fe80::/10` e IPv4 mapeadas en IPv6. Se aplica al sitio escrito y, en modo abierto, a **cada host que pide la página**, una vez por ejecución. Solo `localhost` y `127.0.0.1`, si el operador los lista, llegan a loopback. |
| Intercepción dentro del navegador (X-26) | Cada petición del contexto (documentos, redirecciones y subrecursos) pasa por `context.route('**/*')`. Se aborta si falla la comprobación de forma y direcciones (X-25) o, en modo lista, si su host no está en la lista. En modo abierto, además, la navegación del marco principal debe quedarse en el host escrito (con o sin `www.`) o en un host listado: otra cosa cuenta como `blocked_navigation` y el caso queda `blocked`. Un subrecurso de terceros se bloquea sin fallar el paso solo si no pasa X-25. Si la página termina en `data:`, `file:` u otro esquema, se envía a `about:blank` y se reporta. |
| Contexto aislado (X-17, X-29) | Un contexto nuevo por caso: sin cookies ni almacenamiento previos, `acceptDownloads: false`, *service workers* bloqueados, sin permisos. Una ventana emergente se cierra al instante; el selector de archivos nunca se responde. |
| Sin ejecutar al modelo (X-28) | Los pasos son datos validados por el esquema cerrado del agente; el único código que corre en la página es un texto fijo del servidor (listar enlaces visibles). |
| Datos de prueba (X-27) | Solo viajan hasta `driver.perform`. No se guardan en el estado de la ejecución, no van al modelo (el agente los enmascara en el texto del caso y **limpia la observación de la página**, que puede mostrar lo que se escribió), y el servidor los vuelve a limpiar de eventos y resultados **con la misma regla que el agente** (es su redactor, no una copia): valores escritos y campos de la página de cualquier largo, texto libre desde 4 caracteres, y **nunca el destino de un click** ni su descripción (ver «Qué se enmascara y qué nunca» en el README del agente). El registro de acceso nunca lleva cuerpos y registra las rutas de ejecución por patrón (`/api/runs/:id`), así que un id de ejecución tampoco queda en el registro. |
| Click con estrategias (X-68) | El `click` prueba primero el destino pedido (60 % del tiempo del paso, porque la página puede estar renderizando o animando) y, si no está, el mismo nombre como `link`/`button`/`menuitem`, como texto, como label (cubre `aria-label`) y como `title`; un destino de texto prueba al final el texto normalizado. Las estrategias que no encuentran ningún elemento se saltan al instante (`count()`), así el tiempo va a las que sí. No hay CSS ni XPath: el nombre viene del modelo y un selector armado con él rompería el conjunto cerrado de destinos (X-28). Playwright espera que el elemento esté visible, estable (un menú lateral que se desliza), habilitado y sin tapar, y lo desplaza a la vista. El resultado dice qué estrategia sirvió (`Strategy used: role link ...`) o cuáles se probaron (`Tried: role button, role link, ...`), solo con nombres de estrategia. Las comprobaciones (`expect_*`) **nunca** usan respaldo. |
| Ids no adivinables | 128 bits aleatorios (`crypto.randomBytes`). Quien tiene el id puede leer esa ejecución. |
| Carpeta temporal | `mkdtemp` bajo la carpeta temporal del sistema. Se borra al apagar (SIGINT/SIGTERM) y, al arrancar, se eliminan las que dejó un proceso anterior. Nada se guarda en una base de datos. |

Límites: 1 ejecución a la vez (409), 20 casos, 25 acciones por caso, 10 s por paso, 30 min por ejecución, un presupuesto de tokens por ejecución (`QA_AGENT_EXEC_TOKEN_BUDGET`), 5 ejecuciones terminadas en memoria. Una limitación conocida: el navegador resuelve el DNS por su cuenta, así que entre la comprobación y la petición un servidor malicioso podría cambiar su respuesta (*DNS rebinding*); la comprobación en cada petición lo reduce, pero no lo elimina, y en modo abierto la superficie es mayor que con una lista: use el modo lista en una instalación compartida. Los WebSockets no pasan por la intercepción. Una más: el agente **decide qué hacer en cada página**, así que en un sitio propio puede pulsar cosas reales. La lista de seguridad (X-48) rechaza clics de compra, pago o borrado de cuenta que el caso no pida, pero no es una garantía: use cuentas y datos de prueba.

## Estructura

```
server/src/
  main.ts                 lee la configuración, crea el servidor, gestiona el apagado
  createServer.ts         Fastify: cabeceras, Host, rutas, estáticos
  operationRoutes.ts      las tres rutas de operación (una sola implementación)
  agentReview.ts          adaptadores que llaman a las funciones del agente
  ports.ts                tipos de las funciones inyectadas (ReviewFn, ImproveFn, VerifyFn)
  appConfig.ts            variables del servidor y lista de modelos
  models.ts               etiquetas de los modelos y mensaje de modelo no permitido
  contractFailure.ts      construye fallos de contrato y sustituye mensajes externos
  concurrencyLimiter.ts   límite de operaciones simultáneas
  bodyLimits.ts           límites de cuerpo (único lugar)
  securityHeaders.ts      cabeceras de seguridad
  accessLog.ts            registro de acceso sin datos sensibles
  abortOnClientLeave.ts   cancela la llamada si el cliente se va
  timeouts.ts             tiempos HTTP derivados de ICA_TIMEOUT_MS
  smoke.ts, smokeCheck.ts comprobación rápida
  smokeRun.ts             una ejecución web real contra el sitio de práctica, sin ICA, y la observación de páginas grandes
  smokeObserve.ts         lo que leería el modelo en páginas reales (npm run smoke:observe)
  browser/
    hostGuard.ts          lista de permitidos, comprobación DNS y petición por petición (puro, probado)
    playwrightDriver.ts   adaptador de BrowserDriver sobre interfaces mínimas de Playwright
    launchChromium.ts     único archivo que importa Playwright; resolutor DNS del sistema
  runs/
    runRequest.ts         validación estricta del cuerpo de POST /api/runs
    runsService.ts        ejecuciones en memoria, una a la vez, carpeta temporal, evidencia
    progress.ts           avance por caso y paso a partir de los eventos del agente
    routes.ts             las rutas /api/runs
    scrub.ts              limpieza de datos de prueba
server/test/              pruebas con agentes simulados
```

## Límites conocidos

- **Sin control de acceso.** No hay login. Ver `HOST` arriba.
- **El límite de concurrencia es por proceso** y lo comparten las tres operaciones: con el valor por defecto, una mejora o una verificación pueden recibir un 429 reintentable si hay dos revisiones en curso.
- **La cancelación es de mejor esfuerzo.** Un aborto que llega después de que ICA ya respondió no devuelve los tokens gastados.
- **Un apagado del servidor** termina las revisiones en curso como `failed` con un mensaje en inglés que el cliente puede no recibir.
