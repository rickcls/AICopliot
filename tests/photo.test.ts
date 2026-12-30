import { describe, expect, it, vi } from "vitest";
import {
  detectPhotoKind,
  fitPhotoSize,
  isNotePhoto,
  MAX_PHOTO_BYTES,
  validateNotePhoto,
} from "@/lib/photo/validate";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/env", () => ({ getEnv: () => ({}) }));
const { readNotePhoto } = await import("@/lib/photo/read");

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const WEBP = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
]);
const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]);

const base = { sizeBytes: 1200, mimeType: "image/jpeg" };

describe("validateNotePhoto", () => {
  it("accepts a JPEG, PNG, and WebP whose name, type, and bytes agree", () => {
    expect(
      validateNotePhoto({ ...base, filename: "note.jpg", head: JPEG }),
    ).toMatchObject({ ok: true, kind: "jpeg" });
    expect(
      validateNotePhoto({
        filename: "note.png",
        mimeType: "image/png",
        sizeBytes: 1200,
        head: PNG,
      }),
    ).toMatchObject({ ok: true, kind: "png" });
    expect(
      validateNotePhoto({
        filename: "note.webp",
        mimeType: "image/webp",
        sizeBytes: 1200,
        head: WEBP,
      }),
    ).toMatchObject({ ok: true, kind: "webp" });
  });

  it("rejects a PDF renamed as a photo", () => {
    expect(
      validateNotePhoto({ ...base, filename: "note.jpg", head: PDF }),
    ).toMatchObject({ ok: false });
  });

  it("rejects a type that does not match the file name", () => {
    expect(
      validateNotePhoto({
        filename: "note.png",
        mimeType: "image/jpeg",
        sizeBytes: 1200,
        head: PNG,
      }),
    ).toMatchObject({ ok: false, error: "Photo type does not match the file name" });
  });

  it("rejects HEIC on the server; the browser converts it first", () => {
    expect(
      validateNotePhoto({
        filename: "note.heic",
        mimeType: "image/heic",
        sizeBytes: 1200,
        head: JPEG,
      }),
    ).toMatchObject({ ok: false, error: "Photo must be a JPEG, PNG, or WebP image" });
  });

  it("rejects a photo over the upload limit", () => {
    expect(
      validateNotePhoto({
        ...base,
        filename: "note.jpg",
        sizeBytes: MAX_PHOTO_BYTES + 1,
        head: JPEG,
      }),
    ).toMatchObject({ ok: false, error: "Photo is too large" });
  });
});

describe("photo helpers", () => {
  it("reads magic bytes without trusting the file name", () => {
    expect(detectPhotoKind(JPEG)).toBe("jpeg");
    expect(detectPhotoKind(PNG)).toBe("png");
    expect(detectPhotoKind(WEBP)).toBe("webp");
    expect(detectPhotoKind(PDF)).toBeNull();
  });

  it("recognises a dropped photo by name or type", () => {
    expect(isNotePhoto({ name: "IMG_001.HEIC", type: "" })).toBe(true);
    expect(isNotePhoto({ name: "scan", type: "image/png" })).toBe(true);
    expect(isNotePhoto({ name: "notes.pdf", type: "application/pdf" })).toBe(false);
  });

  it("keeps a small photo and shrinks a large one to the longest edge", () => {
    expect(fitPhotoSize(800, 600)).toEqual({ width: 800, height: 600 });
    expect(fitPhotoSize(3200, 1600)).toEqual({ width: 1600, height: 800 });
  });
});

describe("readNotePhoto", () => {
  const image = Buffer.from(JPEG);

  it("asks for a faithful transcript and enforces Traditional Chinese", async () => {
    const provider = { modelName: "vision", readImage: vi.fn(async () => "聽日要发报价俾ABC") };
    expect(await readNotePhoto(image, "jpeg", provider)).toBe("聽日要發報價俾ABC");
    const [, mime, instructions] = provider.readImage.mock.calls[0] as unknown as [
      Buffer,
      string,
      string,
    ];
    expect(mime).toBe("image/jpeg");
    expect(instructions).toContain("exactly as written");
    expect(instructions).toContain("Do not summarise");
  });

  it("leaves English untouched", async () => {
    const provider = { modelName: "vision", readImage: vi.fn(async () => "Send the quote tomorrow") };
    expect(await readNotePhoto(image, "jpeg", provider)).toBe("Send the quote tomorrow");
  });

  it("returns empty when the model finds no text", async () => {
    const provider = { modelName: "vision", readImage: vi.fn(async () => "   ") };
    expect(await readNotePhoto(image, "jpeg", provider)).toBe("");
  });
});
