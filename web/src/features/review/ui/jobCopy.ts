import type { ProcessingJob } from "../index";

export interface JobCopy {
  readonly failedTitle: string;
  readonly failedAnnouncement: string;
  readonly blockedTitle: string;
  readonly blockedAnnouncement: string;
  /** Said under the failure heading. A first review has nothing to return to; the other runs keep the previous result. */
  readonly failedNotice: string;
}

/** The words of the failure and block screens for the run that ended: a review, the improvement or the test cases. */
export function jobCopy(job: ProcessingJob): JobCopy {
  switch (job.kind) {
    case "improve":
      return {
        failedTitle: "La historia mejorada no se pudo completar",
        failedAnnouncement: "La mejora de la historia falló",
        blockedTitle: "Mejora de la historia bloqueada",
        blockedAnnouncement: "La mejora de la historia fue bloqueada",
        failedNotice: "No se generó ninguna propuesta. El resultado anterior se conserva tal como estaba.",
      };
    case "cases":
      return {
        failedTitle: "Los casos de prueba no se pudieron generar",
        failedAnnouncement: "La generación de casos falló",
        blockedTitle: "Generación de casos bloqueada",
        blockedAnnouncement: "La generación de casos fue bloqueada",
        failedNotice: "No se generó ningún caso. El resultado anterior se conserva tal como estaba.",
      };
    case "review":
      return {
        failedTitle: "La revisión no se pudo completar",
        failedAnnouncement: "La revisión falló",
        blockedTitle: "Revisión bloqueada",
        blockedAnnouncement: "La revisión fue bloqueada",
        failedNotice:
          "No se muestran resultados. Una respuesta incompleta o que no cumple el contrato nunca se presenta como resultado.",
      };
  }
}
