/**
 * Photo validation for a handwritten or printed note.
 *
 * Same three-way rule as document uploads: extension, declared MIME type, and
 * magic bytes must agree. A .jpg that is actually a PDF is refused. HEIC is
 * converted in the browser first, because the vision model does not take it.
 */

export type PhotoKind = "jpeg" | "png" | "webp";

interface PhotoTypeSpec {
  kind: PhotoKind;
  extensions: string[];
  mimeTypes: string[];
}

const PHOTO_TYPES: PhotoTypeSpec[] = [
  {
    kind: "jpeg",
    extensions: [".jpg", ".jpeg"],
    mimeTypes: ["image/jpeg", "image/jpg"],
  },
  {
    kind: "png",
    extensions: [".png"],
    mimeTypes: ["image/png"],
  },
  {
    kind: "webp",
    extensions: [".webp"],
    mimeTypes: ["image/webp"],
  },
];

export const PHOTO_EXTENSIONS = PHOTO_TYPES.flatMap((type) => type.extensions);
export const PHOTO_ACCEPT = "image/jpeg,image/png,image/webp,image/heic,image/heif,.jpg,.jpeg,.png,.webp,.heic,.heif";

/** After the browser shrinks a phone photo; well under Vercel's body limit. */
export const MAX_PHOTO_BYTES = 3 * 1024 * 1024;
/** Original camera files can be large; the browser compresses before upload. */
export const MAX_PHOTO_SOURCE_BYTES = 20 * 1024 * 1024;
export const MAX_PHOTO_EDGE = 1600;

export function photoExtension(filename: string): string {
  const idx = filename.lastIndexOf(".");
  return idx === -1 ? "" : filename.slice(idx).toLowerCase();
}

export function isPhotoFilename(filename: string): boolean {
  const ext = photoExtension(filename);
  return PHOTO_EXTENSIONS.includes(ext) || ext === ".heic" || ext === ".heif";
}

export function isPhotoMime(mimeType: string): boolean {
  const mime = mimeType.trim().toLowerCase();
  return (
    mime === "image/jpeg" ||
    mime === "image/jpg" ||
    mime === "image/png" ||
    mime === "image/webp" ||
    mime === "image/heic" ||
    mime === "image/heif"
  );
}

export function isNotePhoto(file: { name: string; type: string }): boolean {
  return isPhotoMime(file.type) || isPhotoFilename(file.name);
}

export function detectPhotoKind(bytes: Uint8Array): PhotoKind | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "jpeg";
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "png";
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "webp";
  }
  return null;
}

export function photoMimeFor(kind: PhotoKind): string {
  return kind === "jpeg" ? "image/jpeg" : kind === "png" ? "image/png" : "image/webp";
}

export type PhotoValidation =
  | { ok: true; kind: PhotoKind }
  | { ok: false; error: string };

export function validateNotePhoto(input: {
  filename: string;
  mimeType: string;
  sizeBytes: number;
  head: Uint8Array;
  maxBytes?: number;
}): PhotoValidation {
  const maxBytes = input.maxBytes ?? MAX_PHOTO_BYTES;
  if (input.sizeBytes <= 0) return { ok: false, error: "No photo provided" };
  if (input.sizeBytes > maxBytes) return { ok: false, error: "Photo is too large" };

  const ext = photoExtension(input.filename);
  const spec = PHOTO_TYPES.find((type) => type.extensions.includes(ext));
  if (!spec) return { ok: false, error: "Photo must be a JPEG, PNG, or WebP image" };

  const mime = input.mimeType.trim().toLowerCase();
  if (mime && !spec.mimeTypes.includes(mime)) {
    return { ok: false, error: "Photo type does not match the file name" };
  }

  const kind = detectPhotoKind(input.head);
  if (kind !== spec.kind) {
    return { ok: false, error: "Photo contents do not match the file name" };
  }

  return { ok: true, kind };
}

/** Longest edge held to `maxEdge`, aspect ratio kept. */
export function fitPhotoSize(
  width: number,
  height: number,
  maxEdge = MAX_PHOTO_EDGE,
): { width: number; height: number } {
  const edge = Math.max(width, height);
  if (edge <= maxEdge || edge === 0) return { width, height };
  const scale = maxEdge / edge;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}
