/**
 * A long file or page is read a part at a time, so one reply never fills the
 * model's memory. Pure.
 */

export const PART_CHARS = 8000;

/**
 * A page or a PDF often arrives as one enormous line, which would make one part
 * of the whole thing. Such a line is cut after a sentence, else at a space.
 */
export function breakLines(text: string, limit = 1000): string[] {
  return text.split("\n").flatMap((line) => {
    const pieces: string[] = [];
    let rest = line;
    while (rest.length > limit) {
      const head = rest.slice(0, limit);
      const sentence = Math.max(...["。", "！", "？", "；", ". "].map((mark) => head.lastIndexOf(mark)));
      const space = head.lastIndexOf(" ");
      const cut = sentence >= limit / 2 ? sentence + 1 : space >= limit / 2 ? space + 1 : limit;
      pieces.push(rest.slice(0, cut));
      rest = rest.slice(cut);
    }
    pieces.push(rest);
    return pieces;
  });
}

/** Groups items in order; a part closes before it would pass the limit. */
export function splitParts<T>(items: readonly T[], length: (item: T) => number, limit: number = PART_CHARS): T[][] {
  const parts: T[][] = [];
  let size = 0;
  for (const item of items) {
    const next = length(item);
    if (parts.length === 0 || size + next > limit) {
      parts.push([]);
      size = 0;
    }
    parts[parts.length - 1].push(item);
    size += next;
  }
  return parts;
}
