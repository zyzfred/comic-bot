import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";

export interface ImageReviewPreviewProps {
  src: string;
  alt: string;
  closeLabel: string;
  onClose(): void;
}

/**
 * A shared review surface for source and generated images.
 * The image itself is the close target so the interaction is a simple
 * click-to-enlarge, click-again-to-return loop.
 */
export function ImageReviewPreview({
  src,
  alt,
  closeLabel,
  onClose,
}: ImageReviewPreviewProps) {
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const stageButtonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    const returnFocusTo =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    closeButtonRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== "Tab") {
        return;
      }
      const activeElement = document.activeElement;
      if (
        activeElement !== closeButtonRef.current &&
        activeElement !== stageButtonRef.current
      ) {
        event.preventDefault();
        (event.shiftKey ? stageButtonRef : closeButtonRef).current?.focus();
      } else if (event.shiftKey && activeElement === closeButtonRef.current) {
        event.preventDefault();
        stageButtonRef.current?.focus();
      } else if (!event.shiftKey && activeElement === stageButtonRef.current) {
        event.preventDefault();
        closeButtonRef.current?.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      if (returnFocusTo?.isConnected) {
        returnFocusTo.focus();
      }
    };
  }, [onClose]);

  const preview = (
    <div
      className="image-review-preview"
      role="dialog"
      aria-modal="true"
      aria-label={alt}
    >
      <div
        className="image-review-preview-backdrop"
        aria-hidden="true"
        onClick={onClose}
      />
      <button
        ref={closeButtonRef}
        className="image-review-preview-close"
        type="button"
        aria-label={closeLabel}
        onClick={onClose}
      >
        ×
      </button>
      <button
        ref={stageButtonRef}
        className="image-review-preview-stage"
        type="button"
        aria-label={closeLabel}
        onClick={onClose}
      >
        <img src={src} alt={alt} draggable={false} />
      </button>
    </div>
  );
  return typeof document === "undefined"
    ? preview
    : createPortal(preview, document.body);
}
