import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { axe } from "vitest-axe";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createExamplesStore, createGherkinChoice, createModelChoice, createRunController, createSessionController, createTestDataStore, type EvidenceImageOutcome } from "../index";
import { AnnounceContext, SessionApiContext, type SessionApi } from "./context";
import { ExecutionTab } from "./ExecutionTab";
import { captureDownloads } from "../../../test/downloads";
import { createFakeClock } from "../../../test/fakeClock";
import { RUN_CONFIG, makeFinishedSnapshot, scriptedRunService } from "../../../test/runService";

const AXE_OPTIONS = { rules: { "color-contrast": { enabled: false } } };
const SENTINEL = "Zq7-SENTINEL-value";
const JPEG = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==";

afterEach(() => {
  vi.restoreAllMocks();
});

const flush = () =>
  act(async () => {
    for (let turn = 0; turn < 12; turn += 1) {
      await Promise.resolve();
    }
  });

type Images = Parameters<typeof scriptedRunService>[0] extends infer O ? (O extends { images?: infer I } ? I : never) : never;

interface Setup {
  readonly service: ReturnType<typeof scriptedRunService>;
  readonly announce: ReturnType<typeof vi.fn>;
  readonly user: ReturnType<typeof userEvent.setup>;
}

/** A finished (or still running) run on the Execution tab. */
async function renderRun(options: { images?: Images; running?: boolean; source?: "review" | "file"; edited?: string[] } = {}): Promise<Setup> {
  const clock = createFakeClock(new Date(2026, 11, 17, 12, 0, 0).getTime());
  const service = scriptedRunService({
    config: RUN_CONFIG,
    ...(options.images === undefined ? {} : { images: options.images }),
    getRun: () => ({ ok: true, run: options.running === true ? { ...makeFinishedSnapshot(), status: "running" as const } : makeFinishedSnapshot() }),
  });
  const controller = createRunController({ service, clock });
  const announce = vi.fn();
  const api: SessionApi = {
    controller: createSessionController({ service: { review: vi.fn(), improve: vi.fn(), verify: vi.fn() }, clock }),
    clock,
    modelChoice: createModelChoice(),
    gherkin: createGherkinChoice(),
    exampleTables: createExamplesStore(),
    scenarioStore: null,
    simulated: false,
    runs: { controller, service },
    testData: createTestDataStore(),
  };
  controller.openConfig();
  await flush();
  controller.start(
    { baseUrl: "https://www.saucedemo.com/", cases: [], testData: [{ name: "usuario", value: SENTINEL }], headed: true, dataAuthorization: { classification: "synthetic" } },
    options.source ?? "review",
    options.edited ?? [],
  );
  await flush();
  await act(async () => {
    clock.advance(1000);
    await Promise.resolve();
  });
  await flush();
  render(
    <AnnounceContext.Provider value={announce}>
      <SessionApiContext.Provider value={api}>
        <ExecutionTab />
      </SessionApiContext.Provider>
    </AnnounceContext.Provider>,
  );
  return { service, announce, user: userEvent.setup() };
}

const openDialog = async (setup: Setup) => {
  await setup.user.click(screen.getByTestId("execution-export-html"));
  expect(screen.getByTestId("html-report-dialog")).toBeInTheDocument();
};

const readBlob = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });

describe("the HTML report action (X-73)", () => {
  it("is offered with the other exports for a finished run, which stay as they are", async () => {
    await renderRun();
    const button = screen.getByTestId("execution-export-html");
    expect(button).toHaveAccessibleName("Descargar informe (HTML)");
    for (const id of ["execution-export-spec", "execution-export-json", "execution-export-txt", "execution-run-again"]) {
      expect(screen.getByTestId(id)).toBeInTheDocument();
    }
    expect(screen.getByTestId("execution-export-html-hint")).toHaveTextContent("se abre sin conexión");
  });

  it("is not offered while the run goes on", async () => {
    await renderRun({ running: true });
    expect(screen.queryByTestId("execution-export-html")).not.toBeInTheDocument();
  });
});

describe("the dialog before building (X-74)", () => {
  it("asks first: nothing is read until «Generar y descargar», and it says what the file is and that images may show test data", async () => {
    const setup = await renderRun();
    await openDialog(setup);
    expect(screen.getByTestId("html-report-dialog")).toHaveAccessibleName("Informe de ejecución en HTML");
    expect(setup.service.imageReads).toEqual([]);
    const notes = screen.getByTestId("html-report-notes");
    expect(notes).toHaveTextContent("No usa ningún modelo ni envía nada a otro servicio");
    expect(notes).toHaveTextContent("Las imágenes pueden mostrar los valores de datos de prueba");
    expect(notes).toHaveTextContent("pendiente de revisión humana");
    expect(screen.getByTestId("html-report-generate")).toHaveTextContent("Generar y descargar");
    expect(screen.getByTestId("html-report-cancel")).toHaveTextContent("Cancelar");
    for (const field of ["title", "responsible", "reference"]) {
      expect(screen.getByTestId(`html-report-${field}`)).toHaveValue("");
    }
  });

  it("starts on the safe button, keeps Tab inside, and Escape or Cancelar closes it giving focus back, with nothing read", async () => {
    const setup = await renderRun();
    const opener = screen.getByTestId("execution-export-html");
    await setup.user.click(opener);
    expect(screen.getByTestId("html-report-cancel")).toHaveFocus();
    const dialog = screen.getByTestId("html-report-dialog");
    for (let turn = 0; turn < 12; turn += 1) {
      await setup.user.tab();
      expect(dialog.contains(document.activeElement)).toBe(true);
    }
    await setup.user.keyboard("{Escape}");
    expect(screen.queryByTestId("html-report-dialog")).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
    await setup.user.click(opener);
    await setup.user.click(screen.getByTestId("html-report-cancel"));
    expect(screen.queryByTestId("html-report-dialog")).not.toBeInTheDocument();
    expect(setup.service.imageReads).toEqual([]);
  });

  it("accepts up to 120 characters, says what is wrong without repeating it, and reads nothing until the fields are fine", async () => {
    const setup = await renderRun();
    await openDialog(setup);
    fireEvent.change(screen.getByTestId("html-report-title"), { target: { value: "x".repeat(121) } });
    fireEvent.change(screen.getByTestId("html-report-reference"), { target: { value: "HU-1\u0001" } });
    await setup.user.click(screen.getByTestId("html-report-generate"));
    expect(screen.getByTestId("html-report-title-error")).toHaveTextContent("Use hasta 120 caracteres (hay 121).");
    expect(screen.getByTestId("html-report-reference-error")).toHaveTextContent("sin saltos de línea ni caracteres de control");
    expect(screen.getByTestId("html-report-title")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByTestId("html-report-title")).toHaveFocus();
    expect(screen.queryByTestId("html-report-responsible-error")).not.toBeInTheDocument();
    expect(setup.service.imageReads).toEqual([]);
    expect(await axe(screen.getByTestId("html-report-dialog"), AXE_OPTIONS)).toHaveNoViolations();
  });

  it("gives every interactive element a data-test-id and has no accessibility violations", async () => {
    const setup = await renderRun();
    await openDialog(setup);
    const dialog = screen.getByTestId("html-report-dialog");
    const missing = [...dialog.querySelectorAll<HTMLElement>("button, input, select, textarea, a[href]")].filter((element) => !element.hasAttribute("data-test-id"));
    expect(missing).toEqual([]);
    expect(await axe(dialog, AXE_OPTIONS)).toHaveNoViolations();
  });
});

describe("building, cancelling and failing (X-75, X-77, AC-X49, AC-X52)", () => {
  it("shows «Preparando el informe: N de M imágenes», then downloads the .html with its name, announces it and closes", async () => {
    const capture = captureDownloads();
    const releases: Array<() => void> = [];
    const setup = await renderRun({
      images: (file) =>
        new Promise<EvidenceImageOutcome>((resolve) => {
          releases.push(() => resolve({ ok: true, dataUri: `${JPEG.slice(0, -2)}${file.length}=` }));
        }),
    });
    await openDialog(setup);
    await setup.user.type(screen.getByTestId("html-report-title"), "  Informe de la HU-7 ");
    await setup.user.type(screen.getByTestId("html-report-responsible"), "Ana");
    await setup.user.type(screen.getByTestId("html-report-reference"), "HU-7");
    await setup.user.click(screen.getByTestId("html-report-generate"));
    await flush();
    expect(screen.getByTestId("html-report-progress")).toHaveTextContent("Preparando el informe: 0 de 3 imágenes");
    expect(screen.getByTestId("html-report-progress")).toHaveAttribute("role", "status");
    expect(screen.queryByTestId("html-report-generate")).not.toBeInTheDocument();
    expect(screen.getByTestId("html-report-cancel")).toHaveFocus();
    expect(capture.downloads).toEqual([]);
    expect(setup.service.imageReads).toHaveLength(3);

    await act(async () => {
      releases[0]!();
    });
    await flush();
    expect(screen.getByTestId("html-report-progress")).toHaveTextContent("Preparando el informe: 1 de 3 imágenes");
    await act(async () => {
      releases[1]!();
      releases[2]!();
    });
    await flush();

    expect(capture.downloads).toEqual(["informe-ejecucion-2026-12-17-1200.html"]);
    expect(capture.blobs).toHaveLength(1);
    expect(capture.blobs[0]!.type).toBe("text/html;charset=utf-8");
    const html = await readBlob(capture.blobs[0]!);
    expect(html.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(html).toContain("<h1>Informe de la HU-7</h1>");
    expect(html).toContain("<dd>Ana</dd>");
    expect(html).toContain("<dd>HU-7</dd>");
    expect(html.split("<figure").length - 1).toBe(3);
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toContain(SENTINEL);
    expect(html).toContain("Casos de la revisión");
    expect(screen.queryByTestId("html-report-dialog")).not.toBeInTheDocument();
    expect(screen.getByTestId("execution-export-status")).toHaveTextContent("El informe informe-ejecucion-2026-12-17-1200.html se generó en su equipo");
    expect(setup.announce).toHaveBeenCalledWith(expect.stringContaining("se generó en su equipo"));
  });

  it("works for cases loaded from a file and says which ones were edited", async () => {
    const capture = captureDownloads();
    const setup = await renderRun({ source: "file", edited: ["TC-001"] });
    await openDialog(setup);
    await setup.user.click(screen.getByTestId("html-report-generate"));
    await flush();
    const html = await readBlob(capture.blobs[0]!);
    expect(html).toContain("Casos cargados desde archivo");
    expect(html).toContain("Editado por la persona antes de ejecutar: sí");
  });

  it("still builds the report when an image cannot be read, saying «Imagen no disponible» in its place", async () => {
    const capture = captureDownloads();
    const setup = await renderRun({ images: (file) => (file.includes("step-2") ? { ok: false } : { ok: true, dataUri: JPEG }) });
    await openDialog(setup);
    await setup.user.click(screen.getByTestId("html-report-generate"));
    await flush();
    const html = await readBlob(capture.blobs[0]!);
    expect(html.split("<figure").length - 1).toBe(2);
    expect(html.split("Imagen no disponible.").length - 1).toBe(1);
    expect(screen.queryByTestId("html-report-dialog")).not.toBeInTheDocument();
  });

  it("aborts the reads when the person cancels while it works, and goes back to the form with nothing downloaded", async () => {
    const capture = captureDownloads();
    const signals: AbortSignal[] = [];
    const setup = await renderRun({
      images: (_file, signal) => {
        signals.push(signal);
        return new Promise<EvidenceImageOutcome>((_resolve, reject) => signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
      },
    });
    await openDialog(setup);
    await setup.user.click(screen.getByTestId("html-report-generate"));
    await flush();
    expect(signals).toHaveLength(3);
    expect(signals.every((signal) => !signal.aborted)).toBe(true);
    await setup.user.click(screen.getByTestId("html-report-cancel"));
    await flush();
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    expect(screen.getByTestId("html-report-dialog")).toBeInTheDocument();
    expect(screen.getByTestId("html-report-notice-status")).toHaveTextContent("Se canceló la preparación del informe");
    expect(screen.getByTestId("html-report-generate")).toBeInTheDocument();
    expect(screen.queryByTestId("html-report-error")).not.toBeInTheDocument();
    expect(capture.downloads).toEqual([]);
  });

  it("Escape while it works cancels the reads instead of leaving them running behind the page", async () => {
    const signals: AbortSignal[] = [];
    const setup = await renderRun({
      images: (_file, signal) => {
        signals.push(signal);
        return new Promise<EvidenceImageOutcome>(() => undefined);
      },
    });
    await openDialog(setup);
    await setup.user.click(screen.getByTestId("html-report-generate"));
    await flush();
    await setup.user.keyboard("{Escape}");
    expect(signals.every((signal) => signal.aborted)).toBe(true);
  });

  it("refuses a report over 100 MB with the Spanish message and a retry that asks again", async () => {
    const capture = captureDownloads();
    let call = 0;
    const setup = await renderRun({ images: () => ({ ok: true, dataUri: (call += 1) === 1 ? `data:image/jpeg;base64,${"A".repeat(101 * 1024 * 1024)}` : JPEG }) });
    await openDialog(setup);
    await setup.user.type(screen.getByTestId("html-report-title"), "Mi informe");
    await setup.user.click(screen.getByTestId("html-report-generate"));
    await flush();
    const error = screen.getByTestId("html-report-error");
    expect(error).toHaveTextContent("100 MB");
    expect(error).toHaveTextContent("No se omite ninguna imagen");
    expect(error).toHaveAttribute("role", "alert");
    expect(screen.getByTestId("html-report-retry")).toHaveFocus();
    expect(capture.downloads).toEqual([]);
    expect(await axe(screen.getByTestId("html-report-dialog"), AXE_OPTIONS)).toHaveNoViolations();

    await setup.user.click(screen.getByTestId("html-report-retry"));
    await flush();
    await flush();
    expect(capture.downloads).toEqual(["informe-ejecucion-2026-12-17-1200.html"]);
    expect(screen.queryByTestId("html-report-dialog")).not.toBeInTheDocument();
  });

  it("closing the page stops the reads", async () => {
    const signals: AbortSignal[] = [];
    const setup = await renderRun({
      images: (_file, signal) => {
        signals.push(signal);
        return new Promise<EvidenceImageOutcome>(() => undefined);
      },
    });
    await openDialog(setup);
    await setup.user.click(screen.getByTestId("html-report-generate"));
    await flush();
    const { cleanup } = await import("@testing-library/react");
    cleanup();
    expect(signals.every((signal) => signal.aborted)).toBe(true);
  });

  it("has no accessibility violations while it works", async () => {
    const setup = await renderRun({ images: () => new Promise<EvidenceImageOutcome>(() => undefined) });
    await openDialog(setup);
    await setup.user.click(screen.getByTestId("html-report-generate"));
    await flush();
    expect(await axe(screen.getByTestId("html-report-dialog"), AXE_OPTIONS)).toHaveNoViolations();
  });
});
