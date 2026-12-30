import "server-only";
import { toTraditional } from "@/lib/language-convert";
import { photoMimeFor, type PhotoKind } from "@/lib/photo/validate";
import { getVisionProvider, type VisionProvider } from "@/lib/providers";

const INSTRUCTIONS =
  "Read this photo of a work note, handwritten or printed. Transcribe every word exactly as written and keep the line breaks. Write Chinese in Traditional characters as used in Hong Kong. Keep English, names, numbers, dates, and codes as written. Do not summarise, classify, translate, invent a task, or add anything that is not on the page. If a word cannot be read, write [?] in its place. Return only the transcript.";

/**
 * A note photo to text. The image is passed through and never stored; the
 * transcript goes back into the capture box, where the person reads it before
 * anything is proposed from it. Chinese output is converted to Traditional as
 * a backstop for the instruction.
 */
export async function readNotePhoto(
  image: Buffer,
  kind: PhotoKind,
  provider: VisionProvider = getVisionProvider(),
): Promise<string> {
  const text = (await provider.readImage(image, photoMimeFor(kind), INSTRUCTIONS)).trim();
  return text ? toTraditional(text) : "";
}
