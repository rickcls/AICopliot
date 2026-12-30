"use client";

import { useRef } from "react";
import { Camera, ImageIcon } from "lucide-react";
import { useT } from "@/components/i18n-provider";
import { Button } from "@/components/ui";
import { PHOTO_ACCEPT } from "@/lib/photo/validate";

/**
 * Camera and photo pickers for a handwritten or printed note. The chosen file
 * is handed to the capture box, which shrinks it, reads it into text, and
 * never keeps the image.
 */
export function PhotoNote({
  disabled,
  onPick,
}: {
  disabled?: boolean;
  onPick: (file: File) => void;
}) {
  const t = useT();
  const photoInput = useRef<HTMLInputElement>(null);
  const cameraInput = useRef<HTMLInputElement>(null);

  function take(file: File | undefined, input: HTMLInputElement | null) {
    if (file) onPick(file);
    if (input) input.value = "";
  }

  return (
    <>
      <input
        ref={cameraInput}
        type="file"
        accept={PHOTO_ACCEPT}
        capture="environment"
        className="sr-only"
        tabIndex={-1}
        onChange={(event) => take(event.target.files?.[0], cameraInput.current)}
      />
      <input
        ref={photoInput}
        type="file"
        accept={PHOTO_ACCEPT}
        className="sr-only"
        tabIndex={-1}
        onChange={(event) => take(event.target.files?.[0], photoInput.current)}
      />
      <Button
        type="button"
        size="sm"
        variant="ghost"
        disabled={disabled}
        onClick={() => cameraInput.current?.click()}
      >
        <Camera className="size-3.5" aria-hidden />
        {t("photo.camera")}
      </Button>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        disabled={disabled}
        onClick={() => photoInput.current?.click()}
      >
        <ImageIcon className="size-3.5" aria-hidden />
        {t("photo.pick")}
      </Button>
    </>
  );
}
