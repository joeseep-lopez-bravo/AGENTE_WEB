import { useState } from "react";
import { Maximize2 } from "lucide-react";
import { NO_IMAGE_LABEL, NO_IMAGE_NOTE, describeStepImage, hasExecuted, type StepProgress } from "../index";
import { Dialog } from "./Dialog";

interface StepImageProps {
  readonly base: string;
  readonly step: StepProgress;
  readonly src: string;
}

export function StepImage({ base, step, src }: StepImageProps) {
  const [open, setOpen] = useState(false);
  if (!hasExecuted(step)) {
    return null;
  }
  if (step.screenshot === undefined || src === "") {
    return (
      <p className="hint" data-test-id={`${base}-no-image`} title={NO_IMAGE_NOTE}>
        {NO_IMAGE_LABEL}. {NO_IMAGE_NOTE}
      </p>
    );
  }
  const alt = describeStepImage(step);
  return (
    <>
      <button
        type="button"
        className="run-thumb"
        aria-haspopup="dialog"
        aria-label={`Ampliar la imagen. ${alt}`}
        data-test-id={`${base}-image`}
        onClick={() => setOpen(true)}
      >
        <span className="browser-chrome" aria-hidden="true">
          <span className="browser-dots">
            <span />
            <span />
            <span />
          </span>
          <span>Paso {step.index}</span>
          <span className="browser-zoom-tag">
            <Maximize2 size={12} />
            Zoom
          </span>
        </span>
        <img
          className="run-thumb-image"
          src={src}
          alt={alt}
          loading="lazy"
          decoding="async"
          data-test-id={`${base}-image-thumbnail`}
        />
      </button>
      {open ? (
        <Dialog
          title={`Imagen del paso ${step.index}`}
          description={alt}
          testIdPrefix="execution-image"
          wide
          onClose={() => setOpen(false)}
          footer={
            <button
              type="button"
              className="button button-primary"
              data-autofocus
              data-test-id="execution-image-close"
              onClick={() => setOpen(false)}
            >
              Cerrar
            </button>
          }
        >
          <img className="run-screenshot" src={src} alt={alt} data-test-id="execution-image-large" />
        </Dialog>
      ) : null}
    </>
  );
}