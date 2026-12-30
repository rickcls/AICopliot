import { NextResponse } from "next/server";
import { handleRouteError } from "@/lib/api";
import { requireWorkspace } from "@/lib/auth-guard";
import { readNotePhoto } from "@/lib/photo/read";
import { MAX_PHOTO_BYTES, validateNotePhoto } from "@/lib/photo/validate";

export const maxDuration = 60;

/**
 * Reads one note photo into text. The image is checked, sent to the vision
 * model, and discarded; the transcript returns to the capture box for the
 * person to edit before anything is proposed from it.
 */
export async function POST(request: Request) {
  try {
    await requireWorkspace();
    const form = await request.formData();
    const photo = form.get("photo");

    if (!(photo instanceof File)) {
      return NextResponse.json({ error: "No photo provided" }, { status: 400 });
    }

    const buffer = Buffer.from(await photo.arrayBuffer());
    const checked = validateNotePhoto({
      filename: photo.name || "note.jpg",
      mimeType: photo.type,
      sizeBytes: photo.size,
      head: new Uint8Array(buffer.subarray(0, 16)),
      maxBytes: MAX_PHOTO_BYTES,
    });
    if (!checked.ok) {
      const status = checked.error === "Photo is too large" ? 413 : 400;
      return NextResponse.json({ error: checked.error }, { status });
    }

    const text = await readNotePhoto(buffer, checked.kind);
    if (!text) {
      return NextResponse.json({ error: "No text found in that photo" }, { status: 422 });
    }
    return NextResponse.json({ text });
  } catch (error) {
    return handleRouteError(error, "POST /api/read-photo");
  }
}
