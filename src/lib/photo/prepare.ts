import {
  MAX_PHOTO_BYTES,
  MAX_PHOTO_EDGE,
  MAX_PHOTO_SOURCE_BYTES,
  fitPhotoSize,
} from "@/lib/photo/validate";

export { isNotePhoto } from "@/lib/photo/validate";

/**
 * Shrinks a camera photo so the upload stays inside the request limit, and
 * turns HEIC into JPEG when the browser can decode it. The original file is
 * never sent.
 */
export async function prepareNotePhoto(file: File): Promise<File> {
  if (file.size > MAX_PHOTO_SOURCE_BYTES) {
    throw new Error("too_large");
  }

  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("unreadable");
  }

  try {
    const size = fitPhotoSize(bitmap.width, bitmap.height, MAX_PHOTO_EDGE);
    const canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("unreadable");
    context.drawImage(bitmap, 0, 0, size.width, size.height);

    const blob = await canvasToJpeg(canvas, 0.84);
    if (blob.size > MAX_PHOTO_BYTES) {
      const smaller = await canvasToJpeg(canvas, 0.7);
      if (smaller.size > MAX_PHOTO_BYTES) throw new Error("too_large");
      return new File([smaller], "note.jpg", { type: "image/jpeg" });
    }
    return new File([blob], "note.jpg", { type: "image/jpeg" });
  } finally {
    bitmap.close();
  }
}

function canvasToJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("unreadable"))),
      "image/jpeg",
      quality,
    );
  });
}
