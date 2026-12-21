# Agente QA

Un asistente web que revisa historias de usuario **antes** de que se escriban los casos de prueba. Encuentra ambigüedades y vacíos, hace preguntas, ayuda a cerrarlos y, solo cuando la historia está lista, propone casos de prueba con técnicas ISTQB CTFL 4.0. Usa la IA interna de la empresa (IBM ICA).

> **Todo lo que devuelve el agente es una propuesta pendiente de revisión humana.** El agente nunca aprueba una historia, nunca da un caso por bueno y nunca ejecuta pruebas. Quien aprueba o rechaza es la persona.

## El problema que resuelve

Un QA recibe una historia ambigua ("el sistema debe responder rápido", "tras varios intentos se bloquea"). Si escribe los casos sobre esa base, tendrá que rehacerlos cuando llegue la respuesta del dueño de producto. El agente invierte el orden: primero cierra las dudas, después genera los casos.

## Cómo funciona

```
1. Revisar       El agente lee la historia y devuelve problemas, preguntas y supuestos (sin casos).
2. Responder     La persona contesta las preguntas, o marca "No aplica".
3. Mejorar       El agente redacta una historia mejorada, citando qué respuesta aplica cada cambio.
4. Verificar     El agente revisa su propia propuesta y dice qué problemas quedaron resueltos.
5. Cerrar        Cuando no queda nada bloqueante, la historia se considera cerrada.
6. Casos         El agente genera los casos de prueba sobre la historia cerrada.
```

- **Los pasos 3 y 4 salen de un solo botón** ("Proponer historia mejorada"). El paso 6 se lanza solo cuando ya no hay preguntas ni problemas bloqueantes; se puede apagar con una casilla.
- Si no se puede cerrar la historia, existe la salida **"Generar casos provisionales"**: cada caso lleva la etiqueta *Provisional* y dice de qué pregunta depende.
- Las rondas **convergen**: cada ronda hace como máximo 5 preguntas, no repite las ya hechas y trata tus respuestas como decisiones, no como texto que se vuelve a criticar.

### Ejecutar los casos en la web (paso 7)

Con los casos listos, el botón **"Ejecutar en la web"** (pestaña Casos de prueba) los corre contra una aplicación real. Hay **dos entradas**: desde la revisión (solo los casos **aprobados**) o, desde la pantalla de inicio, **"Ejecutar casos guardados"**, que carga un archivo exportado antes, **JSON o Markdown** (**Exportar → "Solo casos aprobados (para ejecutarlos después)"**, o el Markdown de la revisión), y ejecuta sus casos aprobados sin volver a revisar la historia ni llamar al modelo para generarlos. En un Markdown, un caso **sin línea de estado se carga como aprobado** (el resumen dice cuántos) y un bloque ilegible se omite y se cuenta; el máximo es 1 MB y 200 casos. Antes de ejecutar, cada caso cargado se puede **editar** con el mismo editor del creador (marca «Editado», «Restaurar el original»): la versión editada es la que se ejecuta y la que marcan el informe y el script, y las ediciones viven solo en memoria (no se guardan en el archivo y se pierden al recargar):

```
7a. Observar    Mira la página real: botones, campo de búsqueda, menú, enlaces y avisos que tapan la página.
7b. Decidir     El agente elige UNA acción (clic, escribir, buscar, cerrar un aviso) y dice por qué, en una frase que se ve en vivo.
7c. Actuar      Un navegador la ejecuta y se vuelve a observar, hasta poder comprobar el resultado esperado. El veredicto sale de esa comprobación y se puede exportar como script de Playwright.
```

- **El veredicto lo calcula el código, no el modelo.** El agente no sigue un plan: mira la página real, decide **una acción a la vez** (menú, buscador, enlaces, cerrar un aviso que tapa la página) y vuelve a mirar. Solo cuenta una comprobación que salga del texto del caso (si no, se rechaza), y un caso pasa solo si al menos una comprobación aceptada se ejecutó y todas se cumplieron.
- Si el agente se atasca (3 fallos seguidos, o la misma acción dos veces en la misma página), el caso queda **bloqueado** y dice qué se probó por última vez. **Se mantiene en el caso:** cada acción dice a qué paso del caso sirve (o que solo quita un aviso, máximo 3 seguidos y 6 por caso); un paso fuera de orden se rechaza; si pasan 8 acciones sin llegar a un paso nuevo, el caso queda bloqueado con «El agente no avanza hacia el caso»; no puede pedir comprobar mientras queden pasos sin trabajar, y para pasar necesita una comprobación que cite el resultado esperado. Cada ejecución tiene un **presupuesto de tokens**; al agotarse se conservan los resultados parciales.
- La ejecución en la web visita cualquier sitio público con https que la persona escriba (modo abierto, por defecto; `QA_AGENT_EXEC_ALLOWED_HOSTS` con una lista lo restringe a esos hosts). Nunca llega a direcciones internas o privadas, y solo navega dentro del sitio escrito.
- Los datos de prueba (por ejemplo usuario y clave) se escriben a la vista, para poder comprobarlos, y **nunca van al modelo ni a los informes de la ejecución**. Se recuerdan solo en la memoria de la sesión (se borran con «Nueva revisión» o «Borrar datos») y, en cuanto la revisión tiene casos, un panel **«Datos de prueba de la ejecución»** los pide y sugiere filas a partir de las líneas de datos de cada caso. Solo se escriben **en texto plano** en el archivo de casos si marca **«Incluir los datos de prueba de la ejecución»** al exportar (desmarcado cada vez); al importar ese JSON o Markdown, el diálogo de ejecución ya trae los datos. Cada paso ejecutado deja una **imagen de la página** (JPEG de la parte visible) que se ve en miniatura en la pestaña Ejecución; esas imágenes **pueden mostrar los valores escritos** y nunca van al modelo.
- El navegador se abre **en el computador donde corre el servidor** y **maximizado**, para que puedas mirarlo.
- Al terminar, **Exportar entregables de ejecución** ofrece el script de Playwright, el informe en JSON y en texto, y el **informe HTML**: un solo archivo, con cada paso y su imagen, que se abre sin conexión (sin scripts ni recursos externos) y se arma en el navegador, sin modelo. Las imágenes pueden mostrar datos de prueba.
- Detalle: [requisitos](docs/features/qa-agent-web-execution/requirements.es.md), [servidor](server/README.md) y [web](web/README.md).
- **Casos en Gherkin (opcional).** Una casilla en el formulario pide los casos como Dado / Cuando / Entonces; los casos con datos son esquemas con tabla de ejemplos que se completa en pantalla, se exportan como `.feature` y se ejecutan **una vez por fila** con su resultado propio. Apagada, todo es idéntico a antes. Detalle en [web](web/README.md#casos-en-gherkin) y [agente](agent/README.md#casos-en-gherkin-g-01-a-g-15).

## Qué garantiza

| Garantía | Cómo se cumple |
| --- | --- |
| Datos sintéticos solamente | La aplicación lo declara y bloquea los datos no autorizados antes de enviar nada a ICA. Las credenciales, claves y mensajes de prueba **no se limitan** (decisión de producto: son siempre datos de prueba). |
| Nada inventado | Las citas de los hallazgos deben aparecer literalmente en la historia; la historia mejorada no puede contener números o nombres que no estén en la entrada o en tus respuestas. |
| Una persona decide | Aprobar, rechazar, comentar y cerrar son acciones humanas. La exportación dice si alguien revisó el resultado. |
| Sin persistencia | No hay base de datos, ni login, ni cookies. La revisión vive en la página abierta; si la recargas, se pierde salvo lo que exportes. |
| La clave no sale del servidor | `ICA_API_KEY` solo la lee el servidor local; el navegador nunca habla con ICA. |
| Los fallos no se disfrazan | Una respuesta incompleta o fuera de contrato nunca se muestra como resultado; la pantalla dice dónde falló, quién lo detectó y qué hacer. |

## Empezar en 3 pasos

Requisitos: **Node 24 o superior** y npm. Una clave de desarrollador de ICA solo hace falta para revisiones reales.

```bash
npm run install:all          # instala agent, web y server
npm run install:browser      # descarga Chromium; solo hace falta para ejecutar casos en la web
export ICA_API_KEY=...       # tu clave de ICA, solo en tu terminal; nunca en un archivo
npm start                    # compila todo y arranca el servidor
```

Abre <http://127.0.0.1:8787>. Para detener el servidor, `Ctrl+C`: las revisiones en curso se cancelan.

> **Después de cambiar código, detén el servidor y vuelve a ejecutar `npm start`.** Es lo que recompila el agente, la web y el servidor. Un servidor viejo con una web nueva produce errores del tipo *"Unrecognized keys"*.

### Tu primera revisión

1. En la pantalla de entrada, abre **"Probar con un ejemplo o importar un archivo"** y elige uno de los seis ejemplos de [SauceDemo](https://www.saucedemo.com/) (van de «Básico - Inicio de sesión exitoso en SauceDemo» a «Avanzado - Compra completa con resumen de importes en SauceDemo»), o escribe tu propia historia.
2. Pulsa **Revisar historia**. Tarda entre 30 y 70 segundos; puedes cancelar.
3. Lee el veredicto, responde las preguntas en la pestaña **Preguntas** y pulsa **Proponer historia mejorada**.
4. Cuando no queden preguntas ni problemas bloqueantes, los casos aparecen solos en **Casos de prueba**.
5. Rechaza lo que no sirve (un problema rechazado se descarta junto con su pregunta y se puede restaurar), aprueba o rechaza los casos y pulsa **Exportar** (Markdown o JSON).

Si quieres elegir el modelo, el selector **Modelo** está en la pantalla de entrada (ver [Elegir el modelo](#elegir-el-modelo)).

## Qué hay en el repositorio

Tres paquetes npm independientes; no hay workspaces: cada uno tiene su propio `package.json` y `node_modules`.

| Carpeta | Qué es | Documentación |
| --- | --- | --- |
| [`agent/`](agent) | El agente QA: contrato, puerta de autorización, cliente de ICA, revisión, mejora, verificación. También se usa desde la terminal. | [agent/README.md](agent/README.md) |
| [`web/`](web) | La interfaz en el navegador (React, TypeScript, Vite). Solo habla con el servidor local. | [web/README.md](web/README.md) |
| [`server/`](server) | Servidor HTTP local (Fastify). Guarda la clave de ICA, llama al agente y sirve la interfaz ya compilada. | [server/README.md](server/README.md) |
| [`docs/`](docs) | Requisitos, evaluación del agente, puerta de calidad y especificación de ICA. | [Documentación](#documentación) |

```
navegador  --POST /api/review | /api/improve | /api/verify-->  servidor (127.0.0.1:8787)  -->  agente  -->  IBM ICA
    ^                                                                  |
    +------------------- GET / (la web compilada) -------------------+
```

La página y la API comparten el mismo origen, así que no hay CORS.

## Elegir el modelo

El selector **Modelo** muestra solo los modelos que el servidor permite. Por defecto son los dos que se evaluaron:

| Modelo | Estado |
| --- | --- |
| `gpt-6.1-terra` | Predeterminado. 15 de 15 revisiones completas, sin reparaciones. |
| `claude-sonnet-5-5` | Evaluado. Disponible en el selector. |

La elección se aplica a todos los pasos (revisión, rondas, mejora, verificación y casos) y se puede cambiar desde **Detalles técnicos** para los pasos siguientes. Los modelos `rits/*` de ICA nunca se ofrecen. Para ofrecer otros, ver [Añadir y validar un modelo](agent/README.md#añadir-y-validar-un-modelo).

## Comandos

Todos se ejecutan en la raíz del repositorio.

| Comando | Qué hace |
| --- | --- |
| `npm run install:all` | `npm install` en `agent`, `web` y `server`. |
| `npm run build` | Compila el agente, luego la web y luego el servidor. El orden importa: el servidor depende del build del agente y sirve el de la web. |
| `npm test` | Ejecuta las tres suites de pruebas. Todas usan simulaciones: ninguna llama a ICA. |
| `npm start` | `npm run build` y arranca el servidor. |
| `npm run smoke` | Con el servidor en marcha, envía el ejemplo `authorization-gate` (datos autorizados sin modelo aprobado) y espera `blocked`. No gasta tokens. |

### Comprobación rápida (smoke)

```bash
npm start            # en una terminal
npm run smoke        # en otra
```

Envía [`agent/examples/authorization-gate.json`](agent/examples/authorization-gate.json) a `/api/review`. La puerta de autorización la bloquea antes de llegar a ICA, así que funciona con cualquier clave de prueba y termina con código 0 solo si el estado es `blocked`. Usa `SMOKE_URL` (o `PORT`) para apuntar a otra dirección.

## Configuración

Se define con variables de entorno, una sola vez, al arrancar el servidor.

| Variable | Por defecto | Para qué sirve |
| --- | --- | --- |
| `ICA_API_KEY` | obligatoria | Clave de desarrollador de ICA. Nunca se imprime, registra ni envía al navegador. |
| `PORT` | `8787` | Puerto del servidor local. |
| `HOST` | `127.0.0.1` | Dirección de escucha. Cualquier valor distinto de loopback expone el servidor a la red **sin login**: quien llegue a él gasta tokens de ICA. No lo cambies sin control de acceso delante. |
| `MAX_CONCURRENT_REVIEWS` | `2` | Operaciones simultáneas. Pasado ese límite el servidor responde HTTP 429 (reintentable). |
| `QA_AGENT_MODEL` | `gpt-6.1-terra` | Modelo predeterminado. |
| `QA_AGENT_SELECTABLE_MODELS` | el predeterminado y los evaluados | Ids que el selector ofrece y que una solicitud puede pedir, separados por comas, máximo 20. Los `rits/*` se descartan con un aviso. |
| `ICA_TIMEOUT_MS` | `180000` | Tiempo máximo por llamada a ICA (1000 a 600000). |
| `QA_AGENT_MAX_TOKENS` | `16000` | Límite de tokens de salida. |
| `QA_AGENT_AUTHORIZED_MODELS` | vacía | Modelos confirmados con Seguridad/TI para datos autorizados. Vacía significa que solo se aceptan datos sintéticos. |
| `LOG_FAILURE_DETAIL` | apagada | `1` imprime en la terminal del servidor el motivo real de una operación fallida (línea JSON `failure_detail` en stderr). El navegador solo ve el mensaje fijo. Puede contener texto de la historia: úsala para diagnosticar. |
| `QA_AGENT_EXEC_ALLOWED_HOSTS` | `*` | Qué sitios puede visitar la ejecución en la web. `*` (por defecto): cualquier sitio público con https. Una lista separada por comas (`www.saucedemo.com`) la restringe a esos hosts; `*,localhost` suma extras explícitos. Solo HTTPS y puerto 443, salvo `localhost`/`127.0.0.1` listados de forma explícita. |
| `QA_AGENT_EXEC_TOKEN_BUDGET` | `400000` | Tokens que puede gastar el modelo en **una** ejecución en la web (entre 10000 y 5000000). Al agotarse, el caso en curso y los siguientes quedan bloqueados y se conservan los resultados parciales. |
| `WEB_DIST_DIR` | `web/dist` | Carpeta de la web compilada. |
| `ICA_BASE_URL`, `ICA_ALLOW_CUSTOM_HOST` | ver [agente](agent/README.md#configuración) | Dirección de ICA y su excepción de host. |

## Si algo falla

| Lo que ves | Causa probable | Qué hacer |
| --- | --- | --- |
| `Unrecognized keys: "round", "askedQuestions"` | El servidor en marcha es de una versión anterior a la web. | Detén el servidor y ejecuta `npm start`. |
| `No se pudo contactar con el servicio` | El servidor no está en marcha o abriste la página desde otra dirección. | Arranca con `npm start` y abre <http://127.0.0.1:8787>. |
| `Se agotó el tiempo de espera` | Una historia larga (12 criterios) puede tardar 2 a 3 minutos. | Sube `ICA_TIMEOUT_MS=300000` y vuelve a intentar. |
| `La respuesta del modelo se cortó por el límite de tokens` | La salida superó `QA_AGENT_MAX_TOKENS`. | Sube `QA_AGENT_MAX_TOKENS=32000`. |
| `El modelo devolvió una salida no válida` con "Reglas incumplidas: …" | El modelo rompió una regla del contrato incluso tras un intento de reparación. | Reintenta. Si se repite, envía al equipo el mensaje técnico. Para ver el motivo completo, arranca con `LOG_FAILURE_DETAIL=1 npm start`. |
| `El modelo «x» no está disponible` | El servidor no lista ese modelo. | Elige otro en **Modelo** o añádelo a `QA_AGENT_SELECTABLE_MODELS`. |
| `Hay demasiadas operaciones en curso` | Se alcanzó `MAX_CONCURRENT_REVIEWS`. | Espera a que termine una y reintenta. |

Una revisión larga con ICA tiene todo junto: `ICA_TIMEOUT_MS=300000 QA_AGENT_MAX_TOKENS=32000 npm start`.

## Desarrollo

```bash
# terminal 1: la API (después de un npm run build)
ICA_API_KEY=... npm --prefix server run start
# terminal 2: la interfaz con recarga en caliente; Vite reenvía /api a 127.0.0.1:8787
npm --prefix web run dev
```

Abre la dirección de Vite. Con `?escenarios` en la URL, una ejecución de desarrollo usa respuestas de ejemplo (aparece un selector de escenarios) sin tocar el servidor. Ese modo **no existe** en las compilaciones de producción.

## Calidad del agente

El agente se evalúa contra un conjunto de **15 historias sintéticas con clave de respuestas** (defectos plantados, veredictos aceptables, técnicas esperadas) y umbrales editables sin tocar código.

```bash
cd agent
npm run evaluate -- --runs 3 --concurrency 3     # todos los ejemplos, llamadas reales a ICA
npm run score -- evaluations/<archivo>.json      # compara con la clave
npm run converge                                 # ¿las rondas de preguntas terminan?
```

Los umbrales son **provisionales** hasta que un QA los calibre. Detalle en la [puerta de calidad](docs/features/qa-agent/quality-gate.md).

## Estado y límites conocidos

Lo que está hecho: agente, servidor y web; cadena revisar → responder → mejorar → verificar → cerrar → casos; elección de modelo; tema visual claro y corporativo (índigo y naranja de la marca, accesible, WCAG AA calculado); ejecución de los casos en la web (el agente observa, decide una acción a la vez y la ejecuta; **persiste ante avisos** —cierra ventanas emergentes con `dismiss_overlay`, usa texto y desplazamiento, no se rinde al primer obstáculo— y termina `failed` cuando llegó al lugar pero lo que busca no existe; veredicto por comprobaciones aceptadas, traza y script de Playwright); pruebas automáticas en los tres paquetes (agent 801, web 1017, server 502 al 18 de diciembre de 2026).

Lo que **no** está hecho o **no** se ha comprobado:

- **Ejecución en la web con ICA real.** El adaptador y el bucle se probaron con una ejecución real contra `www.saucedemo.com` y un decisor simulado que lee la observación real (`npm --prefix server run smoke:run`): un caso llega a un producto tras cuatro acciones (iniciar sesión y abrir un producto) y pasa, con una comprobación inventada rechazada; otro falla con captura. También se midió la observación en Wikipedia y Amazon. **Las decisiones del modelo de ICA y el modo con navegador visible no se han probado todavía.**
- **Flujo completo con ICA real.** Una revisión real de punta a punta se comprobó con la historia "Inicio de sesión"; la cadena entera (mejorar, verificar, casos, rondas) se probó con simulaciones y falta recorrerla con tu historia real.
- **Convergencia con ICA real.** Se ejecutó el 18 de diciembre con `gpt-6.1-terra`: 5 de 5 historias llegan a "nada abierto" en 2 o 3 rondas. Se midió con una respuesta neutra permisiva; falta probarla con respuestas humanas reales.
- **Calibración por un QA.** Los umbrales de calidad y las claves de respuestas son provisionales.
- **Costos y ROI.** [Documento escrito](docs/features/qa-agent/costos-y-roi.md) con tokens medidos (≈ 4.800 por revisión completa; 7.000 a 10.000 por las rondas de una historia). Faltan el precio por token de ICA, el costo por hora de un QA y medir el tiempo ahorrado; sin eso el ROI es un modelo, no un resultado.
- **Control de acceso.** No hay login; la seguridad depende de que el servidor escuche solo en loopback.
- **Referencia ISTQB.** Las reglas del agente vienen de una habilidad propia, no del temario oficial CTFL 4.0 (pregunta abierta 8 de los requisitos).

## Documentación

| Documento | Para qué |
| --- | --- |
| [Requisitos del agente QA](docs/features/qa-agent/requirements.es.md) | Alcance y fases 1 a 4 ([inglés](docs/features/qa-agent/requirements.md)). |
| [Requisitos de la aplicación web](docs/features/qa-agent-web-app/requirements.es.md) | W-01 a W-36 y criterios de aceptación ([inglés](docs/features/qa-agent-web-app/requirements.md)). |
| [Requisitos de la cadena](docs/features/qa-agent-chain/requirements.es.md) | Mejorar, verificar, cerrar, casos, rondas ([inglés](docs/features/qa-agent-chain/requirements.md)). |
| [Requisitos de elección de modelo](docs/features/qa-agent-model-choice/requirements.es.md) | M-01 a M-10 ([inglés](docs/features/qa-agent-model-choice/requirements.md)). |
| [Requisitos de ejecución web](docs/features/qa-agent-web-execution/requirements.es.md) | X-01 a X-48: leer la página, decidir una acción a la vez y ejecutar casos en un navegador ([inglés](docs/features/qa-agent-web-execution/requirements.md)). |
| [Integración](docs/features/qa-agent-web-app/integration.md) | Contrato de la API, errores, seguridad y límites (en inglés). |
| [Puerta de calidad](docs/features/qa-agent/quality-gate.md) | Cómo se mide si el agente es aceptable. |
| [Extender el agente](docs/features/qa-agent/extending-the-agent.md) | Cómo añadir una capacidad nueva con seguridad. |
| [Costos y ROI](docs/features/qa-agent/costos-y-roi.md) | Tokens medidos por historia, costo de infraestructura y modelo de retorno. |
| [Evaluación de la fase 2](docs/features/qa-agent/phase2-evaluation.md) | Comparación de modelos. |
