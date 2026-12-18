import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * Local pages and a scripted decider for `npm run smoke:run` (X-67..X-72). They reproduce, in a real browser and with no
 * network, the incident that motivated persistence: a store shows a promo pop-up whose "×" is a plain `<div>` with no
 * role (so a click by role cannot find it and Escape does nothing), and behind it a search box and a product list.
 *
 * Two stores share the same HTML: one sells the product the case searches for, the other does not (X-72).
 */
export const PRODUCT = "Aguardiente Antioqueño";

const page = (body: string) => `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><title>Licorera de prueba</title>
<style>
  body { font-family: sans-serif; margin: 0; padding: 24px; }
  #promo { position: fixed; inset: 0; z-index: 1000; background: rgba(0, 0, 0, 0.6); }
  #promo .modal { position: fixed; top: 20%; left: 50%; transform: translateX(-50%); width: 420px; padding: 32px; background: #fff; z-index: 1001; }
  #promo .close-btn { position: absolute; top: 4px; right: 12px; font-size: 28px; cursor: pointer; }
</style></head><body>${body}</body></html>`;

const home = () =>
  page(`
<h1>Licorera de prueba</h1>
<form action="/buscar" method="get">
  <input type="text" name="q" aria-label="Buscar productos">
  <button type="submit">Buscar</button>
</form>
<ul><li>Whisky Escocés</li><li>Vino Tinto Reserva</li></ul>
<div id="promo"><div class="modal">
  <div class="close-btn">×</div>
  <h2>¡20% de descuento en tu primera compra!</h2>
  <p>Aprovecha la promoción de bienvenida.</p>
</div></div>
<script>document.querySelector('.close-btn').addEventListener('click', () => document.getElementById('promo').remove());</script>`);

const results = (catalog: readonly string[], query: string) => {
  const found = catalog.filter((item) => item.toLowerCase().includes(query.toLowerCase()));
  return page(`
<h1>Resultados</h1>
${found.length === 0 ? "<p>No encontramos productos que coincidan con tu búsqueda.</p>" : `<ul>${found.map((item) => `<li>${item}</li>`).join("")}</ul>`}`);
};

export interface Fixture {
  readonly url: string;
  readonly host: string;
  close(): Promise<void>;
}

/** Starts a store on 127.0.0.1 at a random port. */
export async function startFixture(catalog: readonly string[]): Promise<Fixture> {
  const server: Server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    response.setHeader("content-type", "text/html; charset=utf-8");
    response.end(url.pathname === "/buscar" ? results(catalog, url.searchParams.get("q") ?? "") : home());
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/`,
    host: `127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

type Decision = Record<string, unknown>;
const act = (reason: string, step: Decision): Decision => ({ kind: "act", reason, step });

/**
 * The incident, as a scripted model: it closes the pop-up by role (not found), presses Escape (nothing changes), gives
 * up (the runner must refuse), then asks `dismiss_overlay`, searches the product and checks it is listed. `history` is
 * the number of entries the model has seen (a refused give-up is one of them).
 */
export function decideLocal(history: number): Decision {
  switch (history) {
    case 0:
      return act("Cierro el aviso con su botón «×».", { action: "click", advances: "obstacle", target: { role: "button", name: "×" } });
    case 1:
      return act("Pruebo con la tecla Escape.", { action: "press", advances: "obstacle", key: "Escape" });
    case 2:
      return { kind: "cannot_continue", reason: "No puedo cerrar el aviso: sigue tapando la página." };
    case 3:
      return act("Le pido al navegador que cierre la ventana emergente.", { action: "dismiss_overlay", advances: "obstacle" });
    case 4:
      return act("Escribo el producto en el buscador.", { action: "fill", advances: 1, target: { role: "textbox", name: "Buscar productos" }, value: PRODUCT });
    case 5:
      return act("Pulso Buscar.", { action: "click", advances: 1, target: { role: "button", name: "Buscar" } });
    default:
      return {
        kind: "ready_to_check",
        reason: "Estoy en los resultados: compruebo que el producto aparece.",
        checks: [{ action: "expect_text", advances: 2, target: { text: PRODUCT }, text: PRODUCT }],
      };
  }
}
