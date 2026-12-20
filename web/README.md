# Interfaz web

La interfaz en el navegador del agente QA. Una persona pega una historia de usuario con sus criterios de aceptación, espera la revisión del agente y lee un resultado corto: un veredicto en lenguaje llano, unos pocos números y cuatro vistas. Contesta las preguntas, pide una historia mejorada, resuelve lo que queda abierto y **cierra la historia** para obtener los casos de prueba. Comenta o rechaza los problemas, aprueba o rechaza los casos y exporta el resultado.

> Todo lo que devuelve el agente es una **propuesta pendiente de revisión humana**. La aprobación existe solo dentro de la aplicación y en los archivos exportados.

- Idioma de la interfaz: español. Código, identificadores y documentación técnica: inglés (esta guía está en español).
- Requisitos: [`docs/features/qa-agent-web-app/requirements.es.md`](../docs/features/qa-agent-web-app/requirements.es.md) (W-01 a W-36) y [la cadena](../docs/features/qa-agent-chain/requirements.es.md).
- Diseño y capas: [`docs/design.md`](docs/design.md). Integración con el servidor: [`integration.md`](../docs/features/qa-agent-web-app/integration.md).

## Arrancar

La forma normal es desde la raíz del repositorio: `npm start` compila todo y sirve la interfaz y la API desde una sola dirección (ver el [README principal](../README.md)). Dentro de `web/`:

```bash
cd web
npm install
npm run dev        # servidor de Vite en http://localhost:5173; reenvía /api al servidor en 127.0.0.1:8787
```

| Comando | Qué hace |
| --- | --- |
| `npm run dev` | Servidor de desarrollo de Vite. Para revisiones reales hace falta el servidor en marcha. Con `?escenarios` en la URL usa respuestas de ejemplo. |
| `npm test` | Vitest (jsdom): dominio, aplicación, adaptadores, componentes (toda la cadena), accesibilidad (axe) y reglas de arquitectura. |
| `npm run typecheck` | `tsc --noEmit` estricto. |
| `npm run build` | Comprueba tipos y genera el paquete de producción en `dist/`, que sirve el servidor. **No contiene datos de ejemplo ni el selector de escenarios.** |
| `npm run contrast` | Calcula la razón de contraste de cada par de colores del tema y regenera la tabla de `docs/design.md`. |
| `npm run preview` | Sirve un paquete ya compilado reenviando `/api`. |

## Lo que ve la persona

```
Revisar -> Responder -> Proponer historia mejorada (mejorar + verificar) -> resolver lo abierto
   -> Cerrar historia y generar casos        (o, en cualquier momento: Generar casos provisionales)
```

| Pantalla o vista | Qué muestra |
| --- | --- |
| **Entrada** | Título, historia, criterios, contexto, idioma y modelo. Ejemplos y la importación de un archivo están en un desplegable. Aviso permanente de "solo datos sintéticos". |
| **Procesando** | El paso real ("Paso 1 de 2: redactando la historia mejorada"), el tiempo esperado y un botón para cancelar. |
| **Cabecera del resultado** | Veredicto en una frase, cuatro números, la acción siguiente ("Siguiente: responder 3 preguntas") y dos botones (copiar preguntas pendientes y exportar). |
| **Problemas** | Filas compactas ordenadas por severidad. Al abrir una se ven la cita resaltada en el texto, la explicación y su pregunta. **No se aprueban**: se comentan o se rechazan (ver «Problemas y preguntas» más abajo). |
| **Preguntas** | Una caja de respuesta por pregunta (hasta 1000 caracteres) y "No aplica". Los problemas mayores o bloqueantes **sin pregunta** aparecen aquí como "Problema sin pregunta". Más "Supuestos por confirmar". Las preguntas de problemas descartados salen de la lista y quedan en «Descartados». |
| **Historia mejorada** | Veredicto ("2 de 5 problemas resueltos, 1 nuevo, 3 sin resolver"), antes y después por criterio con el motivo de cada cambio, "Sigue sin decidir", y la verificación de cada problema original con su cita. |
| **Casos de prueba** | Bloqueados hasta cerrar la historia, con la lista de lo que falta. Cuando existen: filas compactas y "Provisional · Depende de: Q-002" donde corresponda. Si el agente diseñó los casos en dos etapas, cada fila muestra además el **elemento de cobertura** (`CI-002`) y el **riesgo** («Riesgo alto»), y al abrirla, la descripción del elemento. |
| **Cobertura** | La tabla de criterios, con "Sin prueba" y su motivo. Si el agente diseñó los casos en dos etapas, antes de esa tabla va la de **elementos de cobertura** (más abajo). |

### Cobertura por elementos (K-11)

Con el diseño de casos en dos etapas del agente (contrato 0.6.0; ver [el README del agente](../agent/README.md#diseño-de-casos-en-dos-etapas-y-conocimiento-istqb)) la pestaña **Cobertura** agrega, sobre la tabla de criterios, la sección **Elementos de cobertura** (`CoverageView`, `domain/coverageItems.ts`):

- **El flujo principal, de un vistazo:** «Flujo principal cubierto» o «Falta el flujo principal», con ícono y palabras (no solo color). Se calcula con los casos que existen ahora, no con lo que el agente afirmó.
- **Cuántos elementos tienen caso:** «2 de 3 elementos tienen caso de prueba.»
- **Una tabla** (`coverage-items-table`): elemento y tipo, técnica, riesgo, casos que lo cubren y estado («Con caso» / «Sin caso»; la fila sin caso se resalta). Un caso sin elemento no aparece aquí.
- **Aviso de cobertura parcial** (`coverage-partial-warning`, `role="status"`): cuando `meta.coverage.status` es `partial` dice «Cobertura parcial.» y lista, en frases llanas y sin repetir, las comprobaciones que el agente no pudo cumplir (`main_flow_missing`, `boundary_unpaired`, `case_missing`, `targeted_repair_stage_2`…). Una comprobación que esta pantalla no conoce se dice con **una frase genérica**; nunca se copia el texto del agente. Al generar los casos, el anuncio de la región en vivo también avisa de que la cobertura es parcial.
- Una respuesta **sin** elementos (las del modo de una sola llamada, o un archivo viejo) se ve exactamente como antes.

Los elementos viven en el `meta` de la respuesta de **casos** (`chain.cases.meta`): la respuesta combinada conserva el `meta` del análisis.

**Exportaciones.** El **JSON** conserva `coverageItemId` y `riskLevel` en cada caso y, en la revisión completa, agrega en la raíz `coverage` (`status`, `items`, `covered`, `mainFlowCovered`, `failedChecks` tal como los escribió el agente, `knowledgeVersion`, `knowledgeModules` y `coverageItems` con los `testCaseIds` que cubren cada uno). El **Markdown** agrega a cada caso las líneas «Elemento de cobertura» y «Riesgo» y, en la revisión completa, una sección **Cobertura** con el estado, el flujo principal, los conteos, las comprobaciones en frases llanas y una tabla por elemento. Con solo los casos aprobados no hay sección ni `coverage`, pero cada caso lleva su elemento. Sin elementos, el archivo es idéntico al de antes (las pruebas con resumen criptográfico no cambiaron). **Los datos de prueba nunca llegan al agente**, así que no pueden estar en estos campos; hay una prueba que lo verifica con un valor centinela. El **informe HTML** de la ejecución se arma solo con el resultado de la ejecución y no usa estos campos.

**Importar.** El lector de JSON valida cada caso con el esquema del contrato, que ya acepta los campos nuevos. El lector de Markdown lee las líneas «Elemento de cobertura» (solo un id `CI-nnn`) y «Riesgo» (Alto, Medio, Bajo); un valor que no se reconoce se ignora sin perder el caso, y la sección **Cobertura** y cualquier línea desconocida se saltan.

### Problemas y preguntas (CH-50 a CH-55)

- **Un problema no se aprueba.** Cada fila tiene solo **Rechazar** y **Comentar**; la barra de «Seleccionar varios» tiene solo **Rechazar selección** (con su confirmación). Los casos de prueba conservan Aprobar.
- **Comentar** lleva a la pregunta de ese problema: cambia a la pestaña Preguntas, desplaza hasta la fila, pone el foco en su caja de respuesta, la marca un momento con un contorno (sin animación, también con movimiento reducido) y lo anuncia («Pregunta Q-001»). Un problema mayor o bloqueante sin pregunta lleva a su fila «Problema sin pregunta». Un problema menor sin pregunta abre el comentario en la misma fila, y ese comentario lo cuenta como revisado.
- **Rechazar** descarta **a la vez** el problema y su pregunta, sin confirmación. Ambos salen de las listas, de los contadores y de las insignias de las pestañas, y quedan en un desplegable cerrado **«Descartados (n)»** de cada pestaña, marcados «Descartado» (problema) y «Descartada» (pregunta). **Restaurar**, desde cualquiera de las dos pestañas, devuelve **los dos** a pendiente (la respuesta que tenía la pregunta se conserva). Justo después de descartar aparece un aviso corto con **Deshacer** que se va al cambiar de pestaña o a los 10 segundos; el camino de vuelta siempre queda en «Descartados». Se anuncia por la región `aria-live`.
- **Qué cambia después.** Un descartado nunca bloquea el cierre ni aparece como «sin pregunta» ni como pendiente. La pregunta descartada **sigue en `askedQuestions`** de la ronda siguiente, y a la mejora y a la verificación viaja como «No aplica» con la nota «Descartado por la persona: no debe resolverse en la historia.»; el problema descartado no se envía (el contrato no cambió). «N de M revisados» cuenta un problema cuando está descartado, cuando su pregunta está respondida o en «No aplica», o cuando tiene comentario y no tiene pregunta.
- **Exportaciones.** El JSON marca el problema con `review.discarded: true` (su `decision` sigue siendo `rejected`) y su pregunta con `status: "discarded"`; solo si hay descartados aparece `counts.questions.discarded`. El Markdown dice «Descartado» y «Descartada», y el resumen cuenta «descartados». «Aprobado» no se escribe para un problema; un archivo viejo con un problema aprobado se sigue leyendo y se muestra «Aprobado», con la opción de deshacerlo. Los problemas nuevos de la verificación conservan su propia decisión.

### Cómo se llega a los casos

- **Cerrar es un acto humano**; la aplicación solo sugiere cuándo. Excepción, que se puede apagar: cuando una ronda o una verificación termina sin preguntas ni problemas bloqueantes abiertos (y la historia es comprobable y aún no tiene casos), la aplicación **genera los casos sola** como historia cerrada. Se anuncia antes ("Se inició automáticamente porque no quedan preguntas ni problemas abiertos."), se puede cancelar, y se lanza como máximo una vez por resultado: nunca se reintenta sola tras cancelar o fallar.
- La casilla **"Generar los casos automáticamente cuando no queden preguntas ni problemas abiertos"** está en la pestaña Preguntas, activada por defecto, solo en memoria (al recargar vuelve a estar activada; "Nueva revisión" la conserva). Apagada, la historia espera a que la persona pulse "Cerrar historia y generar casos".
- Los casos automáticos llevan una nota ("Los casos se generaron automáticamente…") con las respuestas usadas y las limitaciones aceptadas, y la exportación dice "Cierre: automático".
- Los **hallazgos menores no bloquean el cierre**: si son lo único abierto, la aplicación lo dice y pasan como limitaciones aceptadas.

### Rondas que terminan

Toda solicitud de análisis posterior a la primera ("Revisar de nuevo (ronda N)" y la revisión de la historia mejorada) lleva `round` y `askedQuestions`: el texto de cada pregunta que el agente ya hizo en las rondas completadas (máximo 100, las más recientes, de 500 caracteres cada una). Una ronda cancelada o fallida no suma ninguna, y "Nueva revisión" empieza de cero. "Proponer historia mejorada" es la acción principal de la pestaña Preguntas y "Revisar de nuevo" la secundaria; desde la ronda 3 el diálogo avisa de que cada ronda nueva puede traer observaciones nuevas, sin bloquearla nunca.

## Elegir el modelo

La persona puede elegir qué modelo revisa su historia, dentro de lo que el servidor permite ([requisitos M-06 a M-09](../docs/features/qa-agent-model-choice/requirements.es.md)).

- **La lista** sale de `GET /api/models`, se lee una vez al arrancar y se valida de forma estricta. Si falla (red, estado distinto de 200, no es JSON, forma incorrecta), no hay selector y se usa el modelo del servidor. El formulario nunca la espera. El navegador no decide qué modelos existen.
- **Dónde vive la elección.** En memoria, en `application/modelChoice.ts`. `null` significa el modelo del servidor. Recargar la página la olvida; "Nueva revisión" la conserva.
- **Cómo llega a las solicitudes.** Se añade en la frontera del servicio: `model` en cada solicitud de revisión (primera, rondas, historia mejorada, casos) y `original.model` en mejorar y verificar. No se envía nada si no hay elección o es la predeterminada. Un cambio hecho en el resultado afecta solo al paso siguiente; los resultados anteriores conservan su propio `meta.model`.
- **Pantallas.** El selector "Modelo" de la entrada marca "(predeterminado)" y "(sin validar)" y, si el elegido no se evaluó, una línea lo dice. En "Detalles técnicos" del resultado aparecen "Modelo que respondió" y "Modelo para los próximos pasos". Ambos se ocultan si no hay lista o solo hay un modelo.
- **Exportación.** Incluye el modelo de cada etapa (análisis, mejora, verificación, casos).
- **Fallos.** Un modelo que el servidor no lista vuelve como fallo `input_invalid` y la pantalla indica elegir otro o pedir que lo añadan a `QA_AGENT_SELECTABLE_MODELS`.

## Pantalla de fallo

Una pantalla de fallo siempre dice, **antes** del detalle técnico:

| Fila | Ejemplo |
| --- | --- |
| **Dónde ocurrió** | "Revisión de la historia, ronda 2" · "Historia mejorada, paso 1 de 2" · "Generación de casos de prueba" |
| **Qué falló** | quién lo detectó: el servidor rechazó la solicitud, el servicio del modelo, la salida del agente, una respuesta que la aplicación descartó, o no se pudo contactar con el servidor |
| **Qué hacer** | por código de error. Un rechazo por campos desconocidos se explica como diferencia de versión: detén el servidor y arráncalo con `npm start` |

Luego el tipo, el código y el mensaje técnico. Para `invalid_model_output`, el mensaje nombra hasta 3 reglas que la respuesta incumplió. Código en [`ui/failureGuide.ts`](src/features/review/ui/failureGuide.ts).

## Ejecutar los casos en la web

Hay **dos entradas** para correr casos en un navegador real, sin que nadie escriba el guion ([requisitos X-01 a X-37](../docs/features/qa-agent-web-execution/requirements.md)). Las dos terminan en el mismo diálogo, el mismo controlador y la misma vista «Ejecución»:

| Entrada | Dónde | Qué casos |
| --- | --- | --- |
| **Desde la revisión** | Botón **Ejecutar en la web** en la pestaña **Casos de prueba** | Los casos de la sesión que están **aprobados** |
| **Desde un archivo** | **Ejecutar casos guardados** en la pantalla de inicio | Los casos aprobados de un **JSON o un Markdown** exportado antes por esta herramienta |

**Solo se ejecutan casos aprobados (X-31).** Los pendientes y los rechazados no aparecen en el diálogo. Un caso editado se ejecuta editado. Si no hay ninguno aprobado, el botón sigue a la vista pero desactivado, y debajo dice «Apruebe al menos un caso de prueba para poder ejecutarlo en la web.» También queda desactivado, con su razón, mientras otra ejecución está en curso. No se ofrece si la aplicación no tiene el servicio de ejecución.

**El archivo de casos (X-32).** En **Exportar**, la casilla **«Solo casos aprobados (para ejecutarlos después)»** viene marcada cuando hay algún caso aprobado y explica para qué sirve el archivo; desmarcada, el JSON es la revisión completa (documentación). Las dos exportaciones llevan, por caso, todo lo que el agente necesita para planificar (id, título, precondiciones, datos de prueba, pasos, resultado esperado, fuentes) más la decisión de la revisión; con la casilla marcada no hay ningún caso pendiente ni rechazado.

**Ejecutar casos guardados (X-33 a X-36, X-58 a X-61).**

1. En la pantalla de inicio, bajo los ejemplos y la importación, hay un campo de archivo con su etiqueta («Archivo JSON o Markdown de casos exportados por el Agente QA»; acepta `.json`, `.md` y `.markdown`). Se lee **en el navegador**; no se llama al modelo ni se revisa ninguna historia. El formato se decide por el primer carácter (un archivo que empieza con `{` o `[` es JSON, sea cual sea su nombre) y, si no, por la extensión.
2. El archivo no es confiable: se rechaza si pesa **más de 1 MB sin leerlo siquiera**. **JSON:** se hace `JSON.parse` dentro de `try/catch`; se valida que sea una exportación de esta herramienta (cabecera con versión de contrato `0.2.0` a `0.6.0` (las que admite el contrato), `aiGenerated`, datos sintéticos y la lista de casos) y cada caso aprobado se valida con el esquema `TestCase` del contrato. **Markdown:** un lector tolerante, línea por línea y sin expresiones con retroceso (`domain/savedCasesMarkdown.ts`), lee cada bloque `### TC-001: título` del Markdown que exporta esta herramienta (Fuentes, Técnica, Tipo, Prioridad, Precondiciones, Datos de prueba, Pasos, Resultado esperado, Información faltante, Provisional y Depende de), deshace el escapado del exportador y conserva las «comillas». Lo que falta recibe valores neutros (técnica «Exploratoria», tipo «Positivo», prioridad «Media», fuente «Historia», una razón genérica); un resultado esperado ausente o «desconocido» queda como desconocido con su explicación. Cada caso pasa el mismo esquema `TestCase`. Límites: 200 bloques (los demás se cuentan como no leídos), 100 elementos por lista, 2000 caracteres por campo y 20.000 por línea. Nunca se ejecuta ni se pinta como HTML.
3. Solo se cargan los casos cuya decisión es **aprobada** (en cualquiera de las dos exportaciones). **Regla del Markdown sin estado:** un bloque que no trae la línea «Estado de la revisión» se carga como aprobado, porque usted decidió subir el archivo, y el resumen dice cuántos fueron («N casos cargados por no tener estado de revisión»). «Pendiente» y «Rechazado» se ignoran. Un bloque que no se puede leer (sin id o título, sin pasos, sobre un límite, id repetido) se omite y el resumen dice cuántos («N bloques no se pudieron leer y se omitieron»); nunca muestra qué contenían. El archivo se descarta: no se guarda en ninguna parte.
4. La pantalla **Casos guardados** muestra la historia y el modelo que generó los casos (si el archivo los trae; un Markdown los toma de su encabezado), «N aprobados cargados, M ignorados (pendientes o rechazados)», las líneas «Sin estado» y «No se pudo leer» cuando corresponden, la lista, el selector de modelo para planificar (el mismo de la entrada; sin lista usa el del servidor) y **Ejecutar en la web**, que abre el mismo diálogo con esos casos. Cada caso muestra su id, su título, cuántos pasos tiene y un **«Ver el caso»** que despliega precondiciones, datos de prueba, pasos y resultado esperado. La declaración de datos es la misma que ya usa la revisión: `{ classification: "synthetic" }`.

   **Editar un caso antes de ejecutarlo (X-62 a X-65).** Cada caso tiene **Editar**, que abre el mismo editor de la pestaña del creador (título, prioridad, tipo, precondiciones, datos de prueba, pasos, resultado esperado e información faltante; el id no se puede cambiar). Al guardar, el caso muestra la marca **Editado** y la acción **Restaurar el original**; el foco vuelve al botón «Editar» de la fila al cerrar el editor o restaurar. Una edición no válida no se guarda y dice por qué junto al editor: «Falta el título del caso.», «Agregue al menos un paso…», un campo sobre 2000 caracteres o una lista de más de 100 líneas, o un resultado esperado vacío sin información faltante que lo explique. Una edición que no cambia nada deja el caso como estaba. **La versión editada es la que se lista en el diálogo, la que viaja en la solicitud de inicio y la que usan el script y los informes**; el informe JSON trae `edited: true|false` por caso, el de texto dice «Editado por la persona antes de ejecutar: sí» y el script nombra el test «(editado antes de ejecutar)». **Las ediciones viven solo en memoria**, en esta pantalla: nunca se escriben en el archivo y se pierden al recargar o al volver al inicio; la pantalla lo dice («Los cambios solo viven en esta pantalla: no se guardan en el archivo y se pierden al recargar.»). Los datos de prueba escritos en el editor son contenido del caso; los **valores** del diálogo de ejecución siguen sin guardarse en ninguna parte.
5. Al empezar, la vista «Ejecución» aparece en la misma pantalla, sin pestañas del creador, con el resumen «Origen de los casos: **Casos cargados desde archivo**» (también en el informe JSON, `run.source: "file"`, y en el de texto) y las mismas exportaciones. **Volver** regresa a la entrada con el formulario como estaba; si hay una ejecución en curso, pide confirmación y la cancela. «Nueva revisión» también sale de esta pantalla.

| Problema del archivo | Mensaje (sin repetir su contenido) |
| --- | --- |
| Más de 1 MB | «El archivo es demasiado grande (máximo 1 MB)…» |
| Vacío | «El archivo está vacío.» |
| No es JSON | «El archivo no es un JSON válido.» |
| No es de esta herramienta (o un caso aprobado rompe el contrato, o hay ids repetidos) | «El archivo no es una exportación del Agente QA…» |
| Markdown sin bloques legibles | «El archivo no sigue el formato de exportación en Markdown del Agente QA. Debe tener un encabezado «### TC-001: título» por caso, con sus líneas «Pasos» y «Resultado esperado»…» |
| Versión no admitida (JSON) | «…una versión que esta pantalla no admite. Versiones admitidas: 0.2.0, 0.3.0, 0.4.0, 0.5.0, 0.6.0.» |
| Sin casos | «El archivo no tiene casos de prueba.» |
| Casos, pero ninguno aprobado | «El archivo tiene N casos, pero ninguno está aprobado…» |

Los esquemas son estrictos en lo que esta pantalla usa (campos obligatorios y valores fijos) y toleran las demás secciones de la exportación completa (hallazgos, preguntas, cierre).

**Qué ve la persona**

1. **El diálogo «Ejecutar en la web».** Empieza con una línea que dice cómo trabaja el agente («El agente decide cómo llegar (menú, buscador, enlaces) a partir de lo que ve en la página») y el **presupuesto de tokens** que el servidor fija para cada ejecución. La dirección: en **modo abierto** (el valor por defecto del servidor) se puede escribir cualquier sitio público con https y la ayuda dice «Puede escribir cualquier sitio público con https. Solo se navega dentro del sitio que escriba.» (y los extras permitidos, si los hay); en **modo lista** trae el primer sitio permitido ya escrito y la lista de sitios permitidos como ayuda; si el servidor no da su configuración, se puede escribir igual y el servidor comprueba. El navegador solo comprueba que la dirección sea completa, que empiece por https:// (http:// solo para un servidor local que el operador listó) y que no lleve usuario ni contraseña; todo lo demás (direcciones internas o privadas, puertos, DNS) lo decide el servidor y su mensaje en español aparece en el diálogo. Un aviso pide ejecutar solo en sitios propios o con permiso de prueba. Siguen los casos aprobados con una casilla cada uno (todos marcados; máximo 20 por ejecución, con mensaje si se pasa), los **datos de prueba** (nombre y valor; máximo 30; el nombre en minúsculas, números y guion bajo, hasta 32 caracteres) y «Mostrar el navegador mientras corre» (activada; la ventana **se abre maximizada** y la página usa toda la ventana, mientras que sin ventana el tamaño es fijo, 1280 x 800). **El valor es texto visible** (campo de texto normal, sin enmascarar, con `autocomplete="off"` y sin corrector), para poder comprobar lo que se escribió; se recuerda solo en la memoria de la sesión y se envía una única vez, en la solicitud de inicio (más abajo). Dice que el navegador se abre **en la computadora donde corre el servidor**, y repite el aviso de datos sintéticos de la entrada. Los errores se leen junto al campo y el foco va al primero. Un rechazo del servidor (sitio no permitido, ya hay una ejecución) aparece en el diálogo con el texto del servidor.
2. **La pestaña «Ejecución».** Aparece al empezar y toma el foco. Resumen (origen de los casos, estado, resultado, duración, modelo, **tokens y cuánto del presupuesto se gastó** —y si se agotó—, páginas leídas y cómo salió la exploración), un botón **Cancelar la ejecución** mientras corre, y una fila por caso con su estado escrito (Pendiente, En curso, Pasó, Falló, Bloqueado). No hay una lista de pasos de antemano: el agente mira la página y decide un paso a la vez, así que **los pasos aparecen en vivo a medida que los decide**, cada uno con su estado (En curso, Hecho, Falló, **Rechazado**), una etiqueta que dice a qué sirve (**«Paso N del caso»**, o **«Quitando un aviso»** si solo cierra algo que tapa la página), su descripción y la **razón del agente** en español («Cierro el aviso de ubicación que tapa la página»). Cada caso muestra su avance en vivo (**«Avance: 2 de 4 pasos»**: el paso más alto al que llegó una acción; al terminar con comprobaciones, todos). Rechazado quiere decir que el ejecutor no hizo esa propuesta (una comprobación que se hizo antes de tiempo, un clic de compra, un paso fuera de orden, una repetición): no cuenta para el veredicto y se explica bajo el paso. **Cada comprobación que corrió dice cómo se verificó**: «Verificada por texto exacto» (el *driver* buscó un texto que el caso cita o que la página muestra) o **«Verificada por interpretación: <evidencia>»** con la interpretación debajo (el resultado esperado es una descripción, quizá en otro idioma que la página, y un modelo lo juzgó con una cita real de la página; si no se cumple dice «no se cumple» y por qué). El mismo texto va en el informe HTML, en el JSON (campos `verifiedBy`, `evidence`, `interpretation` en cada paso, solo aditivos) y en el de texto, para poder auditarlo. Un caso fallido dice qué se esperaba y qué muestra la página. Un caso bloqueado dice el motivo y qué se probó por última vez; si el agente **no avanza hacia el caso** (8 acciones seguidas sin llegar a un paso nuevo), lo dice con un aviso claro y conserva los pasos que hizo; uno fallido, lo esperado, lo observado y la captura con texto alternativo. **Cada paso ejecutado (haya funcionado o fallado) muestra una miniatura de la página tal como la dejó** (X-54, X-57): carga de forma diferida, es un botón que se abre en grande con clic o Enter en un diálogo con foco atrapado (se cierra con «Cerrar» o Escape y el foco vuelve a la miniatura), y su texto alternativo dice el paso del caso y el resultado («Paso 2 del caso: Click link «…», resultado hecho»; «Quitando un aviso…» para un obstáculo). Un paso rechazado no tiene imagen; si una imagen no se pudo tomar, el paso dice «Sin imagen» y conserva su resultado. Un aviso recuerda que **las imágenes pueden mostrar los valores de datos de prueba** que se escribieron en la página. El informe JSON y el de texto listan el nombre del archivo de imagen de cada paso (sin la dirección del servidor) y repiten el aviso. El informe JSON y el de texto incluyen a qué paso sirvió cada acción (y su nombre, `action`) y el avance de cada caso. **Persistencia (X-67 a X-72):** una acción `dismiss_overlay` se muestra como **«Cerrando ventana emergente»** (con «Cómo se cerró: …», la estrategia que usó el navegador) y un `scroll` como **«Desplazando la página»**; cuando el agente quiso rendirse y el ejecutor le pidió probar otra vía, aparece una **nota «Intento rechazado»** («Intento rechazado: el agente quiso rendirse y se le pidió probar otra vía. No cuenta como una acción fallida.»), sin imagen y sin el texto técnico en inglés, que sí queda en el informe JSON. Un caso **bloqueado** muestra «Por qué se detuvo: …» con el motivo en español, que lista las formas que se probaron; un producto que el sitio no tiene termina **fallado** (no bloqueado), con lo que se buscó y lo que se vio. Ambos informes incluyen las notas. Se consulta al servidor cada segundo. Cada caso que termina y el final de la ejecución se anuncian por la región `aria-live`.
3. **Exportar**, al terminar o cancelar: **Descargar script de Playwright** (`ejecucion-AAAA-MM-DD.spec.ts`), **Descargar informe (JSON)** y **(texto)**, y **Descargar informe (HTML)** (más abajo).

**Informe HTML (X-73 a X-81).** El botón **«Descargar informe (HTML)»** (`execution-export-html`), en «Exportar entregables de ejecución», abre un diálogo pequeño (`HtmlReportDialog`, el componente `Dialog` de siempre: el foco empieza en «Cancelar», Tab no sale, Escape cierra) con tres campos opcionales —título (por defecto «Informe de ejecución de pruebas»), responsable y referencia—, de hasta 120 caracteres, solo texto, con mensajes junto al campo que no repiten lo escrito. Al pulsar «Generar y descargar» lee las imágenes de la ejecución (de a 4, cada una con 15 s como máximo; «Preparando el informe: N de M imágenes» y **Cancelar**, que aborta las lecturas), arma el archivo **en este navegador** y lo descarga como `informe-ejecucion-AAAA-MM-DD-HHMM.html`; el resultado se anuncia por la región en vivo. Sirve igual para casos de la revisión y para casos cargados desde un archivo (con el origen y la marca de «editado» del informe de texto).
- **Qué contiene:** encabezado, los dos avisos (todo veredicto pendiente de revisión humana; las imágenes pueden mostrar datos de prueba), tarjetas de resumen, índice de casos con veredicto y enlaces, y por caso el avance, una línea de tiempo con cada paso (número, a qué paso del caso sirve o «Quitando un aviso», la acción tal como quedó registrada, el resultado con palabras, la razón del agente, lo observado y las notas de intentos rechazados) y **la imagen justo debajo** con el pie «Paso N: resultado». Un caso fallido muestra lo esperado frente a lo observado; uno bloqueado, por qué se detuvo. Una imagen que no se pudo leer dice «Imagen no disponible» en su lugar y el informe sale igual; un paso rechazado o sin captura dice «Sin imagen».
- **Sin conexión y sin código:** un solo `.html` con todo el CSS en línea y cada imagen incrustada (JPEG tal como lo sirve el servidor). No lleva ningún `<script>`, ni recursos, fuentes o enlaces externos (solo anclas internas) y trae una política de seguridad estricta (`default-src 'none'; img-src data:; style-src 'unsafe-inline'`): un texto hostil solo se ve como texto. Todo texto se escapa con una única función (`escapeHtml`) y los campos opcionales se insertan como texto. La vista ampliada de una imagen funciona solo con CSS (ancla `:target`, con un enlace «Cerrar la imagen ampliada» alcanzable con el teclado). Esquema claro, contraste de texto de al menos 4,5:1 (verificado en las pruebas) y reglas de impresión que no parten un paso de su imagen.
- **Límite:** un documento de más de 100 MB se rechaza con un mensaje en español que sugiere ejecutar menos casos; **nunca se omiten imágenes en silencio**.
- **Datos de prueba:** el texto del informe no contiene valores (el resultado ya viene limpio del servidor), pero **las imágenes pueden mostrarlos** y el informe lo dice arriba.
- **Cómo está hecho:** `domain/executionHtmlReport.ts` (función pura y determinista `buildRunReportHtml`, que reutiliza los mismos datos del informe JSON y de texto), `application/inlineEvidenceImages.ts` (lectura de imágenes con concurrencia, tiempo y tope) y el método `readEvidenceImage` del puerto `RunService` (REST: misma dirección de evidencia, solo `image/jpeg`, hasta 5 MB cada una; la simulación de desarrollo responde con una imagen de ejemplo, así que `?escenarios` lo muestra completo).

**Dónde dice que todo es una propuesta (AC-X12).** La pestaña, el informe y la descripción del botón lo dicen: *«Cada veredicto queda pendiente de revisión humana. Un caso que falla no es un defecto confirmado…»*.

**Cómo está hecho**

- `domain/execution.ts` (esquemas estrictos de lo que envía el servidor, validación del formulario, textos), `domain/executionExport.ts` (spec e informes), `domain/savedCases.ts` (lectura y validación del archivo de casos guardados, mensajes), `domain/savedCasesMarkdown.ts` (lector del Markdown exportado), `domain/savedCasesEdit.ts` (ediciones en memoria de los casos cargados: validación y límites), `application/run.ts` y `runController.ts` (estados `idle → configuring → starting → running → finished`, consulta cada 1000 ms con el reloj inyectado y abortable; el origen de los casos viaja en la vista, nunca al servidor), `adapters/restRunService.ts` y `fixtureRunService.ts`, y en la UI `RunDialog`, `ExecutionTab`, `runAnnouncements`, `SavedCasesPicker` (el campo de archivo de la entrada) y `SavedCasesScreen`. El puerto es `RunService` (`getConfig`, `startRun`, `getRun`, `cancelRun`, `evidenceUrl`, `readEvidenceImage`).
- Todo lo que llega del servidor es **no confiable**: se valida con esquemas estrictos (el resultado, con el del agente) y una respuesta que no encaja se trata como «no entendí», nunca se pinta. Un id que no sean 32 caracteres hexadecimales no llega a formar una dirección.
- **Tres consultas seguidas fallidas** muestran «Perdí la conexión con el servidor» (la ejecución puede seguir en marcha allí) y un botón **Reintentar** que reanuda la consulta de la misma ejecución. Cancelar pide al servidor que cierre el navegador (hasta 5 s) y conserva los resultados ya obtenidos. «Nueva revisión» cancela y olvida la ejecución; recargar la página avisa si hay una en curso.
- **El script** lo genera el agente (`exportPlaywrightSpec`, importado con el alias `@agent-spec`, que apunta a `agent/src/execution/spec.ts`: es puro y no usa APIs de Node) **desde la traza** que trae el resultado del servidor (`tracedCasesOf`): solo los pasos que funcionaron más las comprobaciones que el ejecutor aceptó, con la razón del agente como comentario (X-45). Los datos de prueba son lecturas de variables de entorno `TEST_DATA_NOMBRE`: el archivo no contiene ningún valor.
- Todo lo que llega del servidor sigue siendo **no confiable** y se valida con esquemas estrictos: la forma de la 0.5.0 (pasos con `reason`, estados `running|ok|failed|refused`, límites con `maxActionsPerCase` y `tokenBudget`) **no tolera la anterior**: un servidor viejo se ve como «no entendí» o como configuración no disponible (se puede escribir la dirección igual).
- **Límites** (los impone el servidor; el formulario los repite): 20 casos, 30 datos de prueba, 25 acciones por caso, 10 s por paso, 30 minutos por ejecución, un presupuesto de tokens por ejecución (400.000 por omisión, que el diálogo muestra) y una ejecución a la vez.
- **Los valores de los datos de prueba (X-27, X-37, revisados por X-82 a X-89)** son texto visible mientras se escriben. Viven en la **memoria de la sesión** (un almacén aparte del estado de la revisión, `TestDataStore`): lo escrito en el diálogo **ya no se borra al empezar la ejecución**, se reutiliza en el diálogo siguiente y se borra con «Nueva revisión» o «Borrar datos». Los valores van al servidor **solo en la solicitud de inicio**; nunca pasan a una solicitud al modelo, a los informes de la ejecución (JSON, texto y HTML), a los anuncios ni a la consola, y salen a un archivo únicamente con la casilla de la exportación (más abajo). Las pruebas buscan un valor centinela en todo eso.

**Datos de prueba en el archivo de casos (X-82 a X-93).**
1. **Dónde se piden.** En cuanto la revisión tiene casos (los de «Cerrar historia y generar casos», los automáticos y los provisionales), la pestaña **Casos de prueba** muestra el panel **«Datos de prueba de la ejecución»**, sobre la lista de casos: «Indique los datos que usarán los casos al ejecutarse: por ejemplo usuario y contraseña», el editor compartido (nombre y valor, hasta 30, nombre `^[a-z][a-z0-9_]{0,31}$`, valor de hasta 200 caracteres sin caracteres de control, texto visible, **Borrar datos**) y las **sugerencias**. Nunca bloquea nada: si no se cargó ningún dato y los casos los mencionan, dice «El diálogo de ejecución los pedirá.». La **misma pantalla** aparece en «Casos guardados», leyendo las versiones editadas de los casos.
2. **Sugerencias, cobertura e indicaciones (X-91, X-94 a X-97).** De cada línea de datos de prueba de un caso con la forma `Etiqueta: valor` (se parte en el primer dos puntos) sale una fila sugerida: el nombre es la etiqueta en minúsculas, sin acentos, con todo lo que no sea letra o dígito convertido en `_` (`Usuario válido` → `usuario_valido`, `Contraseña` → `contrasena`, `1er producto` → `dato_1er_producto`; hasta 32 caracteres) y el valor, el texto que sigue, recortado a 200 caracteres. Cada una tiene **Añadir**; no se agrega nada sola.
   - **Ningún dato se pierde en silencio.** Se sugiere por (etiqueta, valor): el mismo valor para la misma etiqueta sale una vez, con todos los casos que lo usan; **un valor distinto para la misma etiqueta recibe su propio nombre**: el primero se queda con el nombre simple y el siguiente con el nombre más `_` y el id del caso en minúsculas (`Contraseña: secret_sauce` en TC-001 y `Contraseña: invalid_password` en TC-003 dan `contrasena` y `contrasena_tc_003`; si ese nombre está ocupado, `_2`, `_3`…). El nombre siempre cumple la regla (32 caracteres: se acorta la etiqueta, nunca el sufijo). Lo que ya está en la lista (mismo nombre y mismo valor) no se vuelve a ofrecer.
   - **Cobertura por caso.** Debajo del editor, una línea por caso: «TC-003: 1 de 2 datos cubiertos; falta: Contraseña: invalid_password». Una línea de un caso está cubierta cuando algún dato de la lista tiene **el mismo valor** (recortado). Un caso sin líneas de datos no necesita nada. **«Añadir las que faltan»** agrega de una vez las sugerencias de las líneas sin cubrir de todos los casos; **«Añadir todas»** sigue agregando todas las sugeridas. El editor, el diálogo de ejecución y el de exportación muestran siempre la misma lista.
   - **Hasta 30 datos.** El límite pasó de 10 a 30 (editor, validación del servidor y límites que informa el servidor). Si «Añadir todas» o «Añadir las que faltan» llegan al límite, el panel dice cuántas no cupieron («No cupieron 5 datos: el máximo son 30 datos de prueba…») y se anuncia por la región en vivo.
   - **Indicaciones, no valores.** Una línea cuyo texto tras los dos puntos tiene `;`, más de 60 caracteres o más de 6 palabras es una **indicación** («Producto P1: primer producto visible del catálogo; registrar su nombre.»): se lista aparte con la nota «El agente la resolverá mirando la página.», no se ofrece como sugerencia ni cuenta como faltante, y se puede escribir a mano igualmente. Una URL o una palabra corta (`standard_user`, `49.99`) es siempre un valor. Las líneas sin dos puntos también son indicaciones.
3. **Exportar con los datos (X-84, X-85).** El diálogo de exportación tiene la casilla **«Incluir los datos de prueba de la ejecución»**, **desmarcada cada vez que se abre**, con el aviso siempre visible de que los valores se escriben **en texto plano** en el archivo y de que solo se comparta si son sintéticos. Marcada, muestra el editor con los datos de la sesión. Sin la casilla, o sin datos, el archivo es **idéntico byte a byte** al de antes (hay una prueba con el resumen criptográfico de la salida anterior). Con ella: el JSON lleva en la raíz `executionTestData: [{ "name": "usuario", "value": "standard_user" }]` y `executionTestDataNotice`; el Markdown agrega al final la sección
   ```
   ## Datos de prueba de la ejecución

   > Este archivo contiene valores de datos de prueba escritos en texto plano. Compártalo solo si son datos sintéticos.

   - usuario: standard_user
   - clave: a: b \*con marcas\*
   ```
   una línea `- nombre: valor` por dato (el valor es todo lo que sigue al primer `: `, con el mismo escape que el resto del Markdown salvo que **conserva los espacios**, así que vuelve idéntico). Vale para los dos alcances.
4. **Importar (X-86, X-87).** El lector de JSON y el de Markdown leen el campo o la sección con las reglas del editor: lo inválido (nombre, valor vacío o largo, caracteres de control, repetidos, más de 30) **se omite y se cuenta**, nunca falla el archivo, y el mensaje solo dice cuántos y de qué clase, sin repetir su contenido («Se omitieron 2 datos de prueba del archivo: 1 con un nombre no válido, 1 repetido.»). Los válidos llenan la lista de la sesión y el diálogo de ejecución se abre con esas filas. El resumen dice «Datos de prueba cargados: usuario, clave» (solo nombres). Un archivo sin la sección se carga como siempre; uno con ella se carga también en una versión que no la conozca (el campo y la sección son aditivos y los lectores los toleran). La sección del Markdown termina el bloque del caso anterior (cualquier encabezado `## ` lo hace) y sus líneas se leen de forma lineal: hasta 200 por sección, el resto solo se cuenta; los límites de 1 MB y de 200 casos no cambian.

**En desarrollo (`?escenarios`)** el servicio de ejecución es una simulación con el reloj inyectado que responde como un servidor en modo abierto (`createFixtureRunService({ clock, mode: "list" })` da el modo lista) y simula un **recorrido adaptativo**: los primeros casos que se seleccionan hacen, en orden, *pasa* (**no encuentra el «×» de una ventana promocional por rol, prueba Escape, quiere rendirse y el ejecutor lo rechaza con una nota, y se recupera con `dismiss_overlay`**; después busca, abre un producto; una comprobación inventada se rechaza y la segunda pasa), *falla* (el producto buscado no existe en el sitio: la comprobación dice lo que se vio y el caso queda fallado, no bloqueado; con una imagen de ejemplo en cada paso ejecutado), *se desvía* (nueve clics válidos que nunca llegan al segundo paso: el ejecutor lo bloquea con «El agente no avanza hacia el caso»), *queda bloqueado cuando se agota el presupuesto* (su presupuesto simulado es de 60.000 tokens) y el resto *bloqueado por el mismo presupuesto*. Los pasos aparecen uno a uno con su razón. Cancelar a mitad congela la simulación y deja el caso en curso como bloqueado. Una ejecución de 5 casos dura unos 25 s. Un servidor antiguo que no envía `openMode` se trata como lista.

## Escenarios de desarrollo

Los datos de ejemplo y el selector son una herramienta de desarrollo: solo existen en una ejecución `npm run dev` abierta con `?escenarios` (por ejemplo `http://localhost:5173/?escenarios`). Sin esa marca, y en toda compilación de producción, la aplicación usa el servidor real. Aparece **"Escenario de prueba (solo desarrollo)"** y el selector elige qué respuesta de ejemplo contesta la **próxima** revisión, sea cual sea la historia escrita, sin llamar al servidor (tras 3 s simulados). Mientras se usan, se muestra el aviso "Modo demostración".

**Los ejemplos del selector de historias** (los que ve cualquier persona en «Probar con un ejemplo o importar un archivo») son seis historias de la tienda de práctica https://www.saucedemo.com/, de «Básico» a «Avanzado» (`src/fixtures/stories.ts` y `src/fixtures/stories/saucedemo-*.json`). Cada comportamiento y cada texto de mensaje que citan se **observó en el sitio real** con un navegador. Las respuestas grabadas de los escenarios de abajo se produjeron sobre otras tres historias (descuentos, inicio de sesión ambiguo, exportar transacciones) que ya **no están en el selector**; siguen en `src/fixtures/stories/` solo como solicitud de esos escenarios y se pueden cargar con «Importar solicitud desde un archivo JSON».

| Escenario | Devuelve |
| --- | --- |
| `completed-saucedemo-basic` | Revisión en español de «Básico - Inicio de sesión exitoso en SauceDemo»: una observación menor y 4 casos. Cargue ese ejemplo para que las citas coincidan. |
| `completed-saucedemo-advanced` | Revisión en español de «Avanzado - Compra completa con resumen de importes en SauceDemo»: 2 hallazgos, 1 pregunta, 1 supuesto y 10 casos con los textos reales del sitio. Cargue ese ejemplo para que las citas coincidan. |
| `completed-rich` (por defecto) | Revisión completa: 5 hallazgos, 5 preguntas, 1 supuesto, 17 casos y 3 brechas. Tres hallazgos sin pregunta, así que Preguntas muestra 8 elementos. Va bien con la historia grabada `discount-rules.json` (importarla). |
| `completed-es` | Revisión en español de la historia ambigua de inicio de sesión: 7 hallazgos, 4 casos. Va bien con la historia grabada `login-ambiguous.json` (importarla). |
| `completed-unknown-expected` | Casos límite: resultado esperado desconocido, citas con diferencias de mayúsculas o comillas, una cita ausente, un criterio sin cubrir. Importa `src/fixtures/stories/login-quote-variants.json`. |
| `completed-minor-only` | Dos observaciones menores, sin preguntas: la historia está lista para cerrar y los casos se generan solos. |
| `completed-major-no-question` | Un problema mayor sin pregunta: aparece como "Problema sin pregunta" y responderlo habilita "Proponer historia mejorada". |
| `chain-verify-failed` | La mejora se escribe pero la verificación falla: queda "No verificada" con reintento. |
| `chain-blocked-answer` | La mejora se bloquea antes del modelo (por la autorización de los datos): no se envía nada. |
| `not-testable` | Valoración `not_testable`, sin casos. |
| `blocked-authorization` | Bloqueo de la puerta (autorización de los datos). El bloqueo por credenciales se quitó por decisión de producto: la web ya no limita credenciales, claves ni tokens de prueba; el código `credentials_detected` solo se sigue mostrando si un servidor antiguo lo envía. |
| `failed-retryable`, `failed-permanent` | Fallos con y sin "Reintentar". |
| `invalid-contract` | Una respuesta que viola el contrato: se muestra como fallo, nunca como resultado. |
| `service-unreachable` | La llamada se rechaza como un error de red. |
| `hang` | Nunca responde: sirve para probar cancelar y la parada a los 7 minutos. |

Los datos están en `src/fixtures` y son solo sintéticos.

## Estructura

```
web/
  src/
    main.tsx, App.tsx, styles.css    entrada, raíz de composición, CSS plano con tokens de color
    devFlags.ts, devFixtures.ts      la regla ?escenarios; devFixtures es null en producción
    features/review/
      index.ts                       API pública; la UI solo importa de aquí
      domain/                        lógica pura: validación, citas, estado de revisión, preguntas,
                                     aclaraciones, rondas, cadena y cierre, exportación, etiquetas
      application/                   puertos, validación de contrato, estado de sesión y controlador
      adapters/                      servicio REST, lista de modelos REST, ejecución REST, versiones de ejemplo, reloj
      ui/                            componentes de React, finos sobre el dominio
    fixtures/                        historias y respuestas de ejemplo (solo desarrollo)
    test/                            reloj falso, constructores, arnés y pruebas de arquitectura
  scripts/contrast.mjs               cálculo de contraste
  docs/design.md                     diseño, tokens y tabla de contraste
```

**Regla de dependencias** (la comprueba `src/test/architecture.test.ts`): `domain` solo importa el contrato; `application` importa `domain`; los adaptadores solo importan los puertos; la UI importa el barril. Ningún archivo pinta HTML desde cadenas ni toca el almacenamiento del navegador, y solo el adaptador REST llama a la red.

El contrato **no se copia**: se importa del agente con el alias `@contract` (`tsconfig.json` y `vite.config.ts`, apuntando a `../agent/src/contract/index.ts`). El único otro archivo del agente que se importa es el exportador del script de Playwright, con `@agent-spec`. El navegador valida cada respuesta antes de mostrar nada.

## Comportamiento que conviene conocer

- **Límites provisionales.** Los de entrada (`INPUT_LIMITS` en `domain/input.ts`: título 200, historia 2000, criterio 500, 20 criterios, contexto 4000) y la espera máxima de 7 minutos (`MAX_WAIT_MS`). Las respuestas de las rondas no se miden con los 4000 del campo de contexto, solo con un techo técnico de 50.000 caracteres.
- **La primera revisión no devuelve casos.** La pestaña Casos de prueba queda bloqueada hasta cerrar la historia. Cancelar cualquier paso devuelve al resultado anterior intacto. Si la verificación falla, la historia mejorada se conserva como "No verificada". Generar casos de nuevo los reemplaza (los nuevos empiezan pendientes) y la aplicación avisa antes si ya se habían revisado.
- **Solo datos sintéticos.** Los archivos importados deben declarar `synthetic`.
- **No se guarda nada.** Ni en el servidor, ni en `localStorage`, `sessionStorage`, IndexedDB o cookies. Al recargar o cerrar se pierde la revisión; el navegador avisa antes si hay trabajo sin exportar.
- **Cancelar** cierra la solicitud y el servidor aborta la llamada a ICA. Es de mejor esfuerzo, por eso la interfaz sigue diciendo que la solicitud puede terminar en el servidor.
- **Los archivos exportados** se generan en el navegador y pueden contener el texto de la historia.
- **Resaltado de citas.** Tolera diferencias de mayúsculas, espacios y comillas, pero no de tildes ni composición Unicode. Si no encuentra la cita, lo dice en lugar de resaltar.

## Accesibilidad

La interfaz usa controles nativos, anillos de foco visibles, un enlace para saltar al contenido, regiones, un único `h1`, foco en un encabezado en cada cambio de estado, pestañas WAI-ARIA con teclado completo, diálogos modales que atrapan y devuelven el foco, una región `aria-live` solo para cambios relevantes, y texto junto a todo estado con color. El tema es **claro y corporativo, basado en la marca Bluetab** (índigo y naranja sobre blanco y gris neutro): minimalista, plano, sin vidrio, desenfoque, brillos, degradados ni sombras decorativas (solo el diálogo lleva una sombra sutil). Paleta: página `#f5f6fa`, superficies blancas con borde de 1 px `#d9dce6`, texto `#1b1b2f`, texto secundario `#5b5f73`, primario índigo `#2a2a8c` (botón sólido, enlaces, pestaña activa con subrayado de 2 px, anillo de foco de 2 px con halo blanco) y naranja `#e4481c` solo como marca decorativa sin texto en el encabezado (el naranja sobre blanco da 4,0:1 y no llega a 4,5:1). Los colores semánticos son sobrios (éxito verde `#1e6b3a`, aviso ámbar-café `#7a4b00`, peligro rojo `#a4262c`, información azul `#24508f`, cada uno sobre su tinte suave) y todo estado se dice con palabras, nunca solo con color. Toda la paleta vive en los tokens `:root` de `src/styles.css` (el resto usa `var(--token)`, y `theme.test.ts` lo verifica); el detalle y la tabla de contraste están en `docs/design.md`. El tema cumple WCAG AA calculado desde los tokens (`npm run contrast`: texto ≥ 4,5:1, bordes de controles y foco ≥ 3:1), con variantes para `prefers-contrast: more`, `forced-colors` y `prefers-reduced-motion`.

`npm test` ejecuta axe sobre cada pestaña, una fila expandida y todos los diálogos, y pruebas de flujo solo con teclado.

**Lo que no se puede comprobar en jsdom y hay que revisar a mano antes de confiar en ello:**

- El **contraste real** en pantalla (el cálculo parte de los tokens, no de una medición), incluidos `prefers-contrast: more` y `forced-colors`.
- La **calidad visual** de la pestaña de casos desbloqueada, la tabla de cobertura (incluida la de elementos de cobertura, con su aviso de cobertura parcial y las etiquetas de elemento y riesgo de cada caso) y las etiquetas "Provisional", que solo se revisaron leyendo el CSS y con pruebas de DOM y de accesibilidad (jsdom no dibuja: el contraste lo mide `npm run contrast`, y las clases son las que ya existían).
- Si la pestaña de historia mejorada **se entiende en diez segundos** (AC-C7): lo comprueba una persona.
- El comportamiento con **lectores de pantalla** (VoiceOver, NVDA, JAWS).
- El **portapapeles** y las **descargas** en navegadores reales, y el tiempo de pintado de 20 o más casos.
