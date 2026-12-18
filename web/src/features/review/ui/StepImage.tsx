import { useState } from "react";
import { NO_IMAGE_LABEL, NO_IMAGE_NOTE, describeStepImage, hasExecuted, type StepProgress } from "../index";
import { Dialog } from "./Dialog";

interface StepImageProps {
  /** `data-test-id` of the step; the image parts add their own suffix. */
  readonly base: string;
  readonly step: StepProgress;
  /** Where the image is served from, or "" when the run has no address for it (an unknown run id). */
  readonly src: string;
}

/**
 * The image taken after one executed step (X-54, X-57): a lazy thumbnail that opens larger on click or Enter in a modal
 * dialog (focus trapped, Escape and a close button return to the thumbnail). A step that ran without an image says so.
 * A step still running or refused has no image and shows nothing.
 */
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
        <img className="run-thumb-image" src={src} alt={alt} loading="lazy" decoding="async" data-test-id={`${base}-image-thumbnail`} />
      </button>
      {open ? (
        <Dialog
          title={`Imagen del paso ${step.index}`}
          description={alt}
          testIdPrefix="execution-image"
          wide
          onClose={() => setOpen(false)}
          footer={
            <button type="button" className="button button-primary" data-autofocus data-test-id="execution-image-close" onClick={() => setOpen(false)}>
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
