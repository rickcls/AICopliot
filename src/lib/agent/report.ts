import type { PublicSource } from "@/lib/assistant/protocol";
import type { Translate } from "@/lib/i18n/translate";

/**
 * A job's report: parsed into blocks, checked, and written out as a file.
 * Pure.
 *
 * The check is rules, not a second model: every paragraph, list item, and
 * table row either cites something or is marked as not from the person's
 * files, and every amount and date it states must appear in what it cites.
 */

export type ReportBlock =
  | { type: "heading"; level: number; text: string }
  | { type: "paragraph"; text: string }
  | { type: "list"; ordered: boolean; items: { text: string; depth: number }[] }
  | { type: "table"; header: string[]; rows: string[][] };

/** A paragraph (`at` "2"), or a list item or table row ("2.0"), that needs checking. */
export interface ReportMark {
  at: string;
  /** It cites nothing that could be evidence. */
  unsourced: boolean;
  /** Amounts and dates it states that are not in what it cites. */
  missing: string[];
}

const HEADING = /^(#{1,6})\s+(.*)$/;
const LIST_ITEM = /^(\s*)(?:[-*]|\d{1,3}[.)])\s+(.*)$/;
const TABLE_LINE = /^\s*\|.*\|\s*$/;
const TABLE_RULE = /^\s*\|(?:\s*:?-{2,}:?\s*\|)+\s*$/;
const RULE = /^\s*(?:-{3,}|\*{3,})\s*$/;
export const REPORT_LABEL_GROUP = /\[((?:[A-Z]\d{1,3})(?:\s*[,，、]\s*[A-Z]\d{1,3})*)\]/g;

function cells(line: string): string[] {
  return line.trim().slice(1, -1).split(/(?<!\\)\|/).map((cell) => cell.trim().replace(/\\\|/g, "|"));
}

export function parseReport(markdown: string): ReportBlock[] {
  const lines = markdown.replace(/\r/g, "").split("\n");
  const blocks: ReportBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === "" || RULE.test(line)) {
      i += 1;
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({ type: "heading", level: heading[1].length, text: heading[2].trim() });
      i += 1;
      continue;
    }
    if (TABLE_LINE.test(line) && TABLE_RULE.test(lines[i + 1] ?? "")) {
      const header = cells(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && TABLE_LINE.test(lines[i])) {
        rows.push(cells(lines[i]));
        i += 1;
      }
      blocks.push({ type: "table", header, rows });
      continue;
    }
    const first = LIST_ITEM.exec(line);
    if (first) {
      const items: { text: string; depth: number }[] = [];
      while (i < lines.length) {
        const item = LIST_ITEM.exec(lines[i]);
        if (!item) break;
        items.push({ text: item[2].trim(), depth: Math.min(3, Math.floor(item[1].length / 2)) });
        i += 1;
      }
      blocks.push({ type: "list", ordered: /^\s*\d/.test(line), items });
      continue;
    }
    const paragraph: string[] = [];
    while (i < lines.length) {
      const next = lines[i];
      if (next.trim() === "" || HEADING.test(next) || LIST_ITEM.test(next) || TABLE_LINE.test(next) || RULE.test(next)) break;
      paragraph.push(next.trim());
      i += 1;
    }
    // A table line with no rule under it is ordinary text.
    if (paragraph.length === 0) {
      paragraph.push(line.trim());
      i += 1;
    }
    blocks.push({ type: "paragraph", text: paragraph.join("\n") });
  }
  return blocks;
}

export function labelsOf(text: string): string[] {
  return [...text.matchAll(REPORT_LABEL_GROUP)].flatMap((match) => match[1].split(/\s*[,，、]\s*/));
}

// --- Amounts and dates --------------------------------------------------------

interface DateFigure {
  year: number | null;
  month: number;
  day: number | null;
}

interface Figure {
  text: string;
  date?: DateFigure;
  percent?: number;
  number?: number;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const monthNumber = (name: string) => MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1;
const fullYear = (year: string | undefined) => (year ? (year.length === 2 ? 2000 + Number(year) : Number(year)) : null);
const MULTIPLIER: Record<string, number> = { k: 1e3, m: 1e6, 千: 1e3, 萬: 1e4, 百萬: 1e6, 億: 1e8, thousand: 1e3, million: 1e6 };

const CHINESE_DIGIT: Record<string, number> = {
  零: 0, 〇: 0, 一: 1, 二: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
};
const CHINESE_UNIT: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };

/** "二零二四" reads digit by digit; "五十萬" by its units. Official pages write both. */
function chineseNumber(text: string): number {
  if (!/[十百千萬億]/.test(text)) return Number([...text].map((char) => CHINESE_DIGIT[char]).join(""));
  let total = 0;
  let section = 0;
  let digit = 0;
  for (const char of text) {
    if (char in CHINESE_DIGIT) digit = CHINESE_DIGIT[char];
    else if (char === "萬") {
      total += (section + digit) * 1e4;
      section = digit = 0;
    } else if (char === "億") {
      total = (total + section + digit) * 1e8;
      section = digit = 0;
    } else {
      section += (digit || 1) * CHINESE_UNIT[char];
      digit = 0;
    }
  }
  return total + section + digit;
}

const YEAR_ZH = "[零〇一二三四五六七八九]{4}";
const SHORT_ZH = "[一二三四五六七八九十]{1,3}";

/** Most specific first; a span claimed by one pattern is not read again. */
const PATTERNS: [RegExp, (match: RegExpMatchArray) => Omit<Figure, "text"> | null][] = [
  [/https?:\/\/[^\s)>\]]+/g, () => null],
  [/(\d{4})-(\d{1,2})-(\d{1,2})/g, (m) => ({ date: { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) } })],
  [/(?:(\d{4})\s*年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*[日號号]/g, (m) => ({ date: { year: fullYear(m[1]), month: Number(m[2]), day: Number(m[3]) } })],
  [/(\d{4})\s*年\s*(\d{1,2})\s*月/g, (m) => ({ date: { year: Number(m[1]), month: Number(m[2]), day: null } })],
  [
    new RegExp(`(?:(${YEAR_ZH})\\s*年\\s*)?(${SHORT_ZH})\\s*月\\s*(${SHORT_ZH})\\s*[日號号]`, "g"),
    (m) => ({ date: { year: m[1] ? chineseNumber(m[1]) : null, month: chineseNumber(m[2]), day: chineseNumber(m[3]) } }),
  ],
  [
    new RegExp(`(${YEAR_ZH})\\s*年\\s*(${SHORT_ZH})\\s*月`, "g"),
    (m) => ({ date: { year: chineseNumber(m[1]), month: chineseNumber(m[2]), day: null } }),
  ],
  [
    new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTH})\\b\\.?(?:,?\\s+(\\d{4}))?`, "gi"),
    (m) => ({ date: { year: fullYear(m[3]), month: monthNumber(m[2]), day: Number(m[1]) } }),
  ],
  [
    new RegExp(`\\b(${MONTH})\\b\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:,?\\s+(\\d{4}))?`, "gi"),
    (m) => ({ date: { year: fullYear(m[3]), month: monthNumber(m[1]), day: Number(m[2]) } }),
  ],
  [new RegExp(`\\b(${MONTH})\\b\\.?\\s+(\\d{4})`, "gi"), (m) => ({ date: { year: Number(m[2]), month: monthNumber(m[1]), day: null } })],
  // Day before month, as Hong Kong writes it.
  [/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/g, (m) => ({ date: { year: fullYear(m[3]), month: Number(m[2]), day: Number(m[1]) } })],
  [
    /(?:百分之\s*)(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)\s*(?:%|％|percent\b|per cent\b)/gi,
    (m) => ({ percent: Number(m[1] ?? m[2]) }),
  ],
  [
    /(HK\$|US\$|NT\$|RMB|\$|¥|€|£)?\s?(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s?(百萬|億|萬|千|thousand\b|million\b|[km]\b)?/gi,
    (m) => {
      const unit = m[3]?.toLowerCase();
      const value = Number(m[2].replace(/,/g, "")) * (unit ? MULTIPLIER[unit] : 1);
      // A lone digit ("3 quotes", "Phase 1") is not a figure worth checking.
      return !m[1] && !unit && value < 10 ? null : { number: value };
    },
  ],
  // 十二, 五萬: two or more numerals with a unit in them. A lone 三 or 十 is
  // a word, and so are 千萬 (by all means) and 萬一 (in case).
  [/[一二兩三四五六七八九十][零〇一二兩三四五六七八九十百千萬億]+/g, (m) => (/[十百千萬億]/.test(m[0]) && !/^十分/.test(m[0]) ? { number: chineseNumber(m[0]) } : null)],
];

export function figuresIn(text: string): Figure[] {
  const claimed: [number, number][] = [];
  const figures: Figure[] = [];
  for (const [pattern, read] of PATTERNS) {
    for (const match of text.matchAll(pattern)) {
      const start = match.index ?? 0;
      const end = start + match[0].length;
      if (claimed.some(([from, to]) => start < to && end > from)) continue;
      claimed.push([start, end]);
      const figure = read(match);
      if (figure) figures.push({ text: match[0].trim(), ...figure });
    }
  }
  return figures;
}

function sameDate(stated: DateFigure, found: DateFigure): boolean {
  if (stated.month !== found.month) return false;
  if (stated.day !== null && stated.day !== found.day) return false;
  return stated.year === null || found.year === null || stated.year === found.year;
}

function isFound(figure: Figure, evidence: Figure[]): boolean {
  if (figure.date) return evidence.some((other) => other.date && sameDate(figure.date!, other.date));
  if (figure.percent !== undefined) return evidence.some((other) => other.percent === figure.percent);
  return evidence.some(
    (other) => other.number === figure.number || (other.date?.year !== null && other.date?.year === figure.number),
  );
}

// --- The check ----------------------------------------------------------------

/** Lead-ins and short remarks state nothing that needs a source. */
function statesSomething(text: string): boolean {
  const bare = text.replace(/[*_`|]/g, "").trim();
  return !/(?:[:：]|如下。|as follows\.)$/i.test(bare) && bare.replace(/[\s\p{P}]/gu, "").length >= 12;
}

export function checkReport(
  blocks: ReportBlock[],
  /** A label's text if it can be evidence; null for a handle such as a project or a file. */
  sourceText: (label: string) => string | null,
  /** What the person themselves stated: the job, and today's date. */
  given: readonly string[],
): ReportMark[] {
  const own = figuresIn(given.join("\n"));
  const marks: ReportMark[] = [];

  const check = (at: string, text: string) => {
    const evidence = labelsOf(text)
      .map(sourceText)
      .filter((value): value is string => value !== null);
    const found = [...own, ...figuresIn(evidence.join("\n"))];
    const missing = [
      ...new Set(
        figuresIn(text.replace(REPORT_LABEL_GROUP, " "))
          .filter((figure) => !isFound(figure, found))
          .map((figure) => figure.text),
      ),
    ];
    const unsourced = evidence.length === 0 && (missing.length > 0 || statesSomething(text));
    if (unsourced || missing.length > 0) marks.push({ at, unsourced, missing });
  };

  blocks.forEach((block, index) => {
    if (block.type === "paragraph") check(String(index), block.text);
    else if (block.type === "list") block.items.forEach((item, i) => check(`${index}.${i}`, item.text));
    else if (block.type === "table") block.rows.forEach((row, i) => check(`${index}.${i}`, row.join(" | ")));
  });
  return marks;
}

// --- As a file ----------------------------------------------------------------

export function reportTitle(content: string, goal: string): string {
  const heading = /^#{1,2}\s+(.+)$/m.exec(content)?.[1] ?? goal;
  return heading.replace(REPORT_LABEL_GROUP, "").replace(/[*_`#]/g, "").replace(/\s+/g, " ").trim().slice(0, 80);
}

/**
 * A footnote for one source. A person's own captured note is private, so a
 * file their colleagues can open names it without quoting it.
 */
function footnote(source: PublicSource, t: Translate): string {
  switch (source.kind) {
    case "document":
      return source.pageNumber !== null
        ? t("assistant.report.cite.page", { name: source.filename, page: source.pageNumber })
        : source.filename;
    case "task":
      return t("assistant.report.cite.task", { title: source.title });
    case "note":
      return t("assistant.report.cite.privateNote");
    case "record":
      return t(`assistant.report.cite.${source.record}`, { title: source.title });
    case "web":
      return `${source.title} — ${source.url}`;
    case "draft":
      return t("assistant.report.cite.draft", { title: source.subject });
    case "project":
      return t("assistant.report.cite.project", { title: source.name });
  }
}

function unitText(blocks: ReportBlock[], at: string): string {
  const [index, part] = at.split(".").map(Number);
  const block = blocks[index];
  if (!block) return "";
  if (block.type === "paragraph") return block.text;
  if (block.type === "list") return block.items[part]?.text ?? "";
  return block.type === "table" ? (block.rows[part]?.join("／") ?? "") : "";
}

/** The report as Markdown: labels become footnotes, and what needs checking is listed. */
export function exportReport(content: string, sources: PublicSource[], marks: ReportMark[], t: Translate): string {
  const byLabel = new Map(sources.map((source) => [source.label, source]));
  const numbers = new Map<string, number>();
  const body = content.replace(REPORT_LABEL_GROUP, (_match, group: string) =>
    group
      .split(/\s*[,，、]\s*/)
      .filter((label) => byLabel.has(label))
      .map((label) => {
        if (!numbers.has(label)) numbers.set(label, numbers.size + 1);
        return `[^${numbers.get(label)}]`;
      })
      .join(""),
  );

  const blocks = parseReport(content);
  const checks = marks.map((mark) => {
    const text = unitText(blocks, mark.at)
      .replace(REPORT_LABEL_GROUP, "")
      .replace(/\s+/g, " ")
      .replace(/ ([.,;:。，；：])/g, "$1")
      .trim()
      .slice(0, 60);
    const why = mark.missing.length
      ? t("assistant.report.check.missing", { figures: mark.missing.join("、") })
      : t("assistant.report.check.unsourced");
    return `- ${text} — ${why}`;
  });

  return [
    body,
    "",
    "---",
    "",
    t("assistant.report.drafted"),
    ...(checks.length ? ["", `## ${t("assistant.report.check.title")}`, "", ...checks] : []),
    ...(numbers.size ? ["", ...[...numbers].map(([label, number]) => `[^${number}]: ${footnote(byLabel.get(label)!, t)}`)] : []),
    "",
  ].join("\n");
}
