import { describe, expect, it } from "vitest";
import { breakLines, splitParts } from "@/lib/agent/parts";
import { checkReport, exportReport, figuresIn, parseReport, reportTitle } from "@/lib/agent/report";
import type { PublicSource } from "@/lib/assistant/protocol";
import { createTranslator } from "@/lib/i18n/translate";
import { en } from "@/lib/i18n/dictionaries/en";

const SOURCES: Record<string, string> = {
  S1: "Alpha Ltd quotes HK$48,000 for the fit-out, valid until 15 January 2027. A deposit of 30% is due on signing.",
  S2: "Beta Co 報價港幣 52,000 元，有效期至 2027年1月31日，交貨需時 14 天。",
  W1: "Applications close on 2027-03-31. The grant covers up to HK$1.5 million.",
};
const check = (markdown: string, given: string[] = []) =>
  checkReport(parseReport(markdown), (label) => SOURCES[label] ?? null, given);

describe("parseReport", () => {
  it("reads headings, nested lists, tables, and paragraphs", () => {
    const blocks = parseReport("# Quotes\n\nIntro line\nand its second.\n\n- one\n  - inside\n\n| Vendor | Price |\n| --- | ---: |\n| Alpha | HK$48,000 [S1] |\n");

    expect(blocks).toEqual([
      { type: "heading", level: 1, text: "Quotes" },
      { type: "paragraph", text: "Intro line\nand its second." },
      { type: "list", ordered: false, items: [{ text: "one", depth: 0 }, { text: "inside", depth: 1 }] },
      { type: "table", header: ["Vendor", "Price"], rows: [["Alpha", "HK$48,000 [S1]"]] },
    ]);
  });

  it("keeps a lone pipe line as text rather than losing it", () => {
    expect(parseReport("| not a table |")).toEqual([{ type: "paragraph", text: "| not a table |" }]);
  });
});

describe("figuresIn", () => {
  it("reads one amount or date however it is written", () => {
    expect(figuresIn("HK$48,000")[0].number).toBe(48000);
    expect(figuresIn("4.8萬")[0].number).toBe(48000);
    expect(figuresIn("HK$1.5 million")[0].number).toBe(1_500_000);
    for (const written of ["2027-01-15", "2027年1月15日", "15 January 2027", "January 15, 2027", "15/1/2027"]) {
      expect(figuresIn(written)[0].date, written).toEqual({ year: 2027, month: 1, day: 15 });
    }
  });

  it("leaves a lone digit and a link alone", () => {
    expect(figuresIn("3 quotes, Phase 1, see https://example.com/2027/44")).toEqual([]);
  });
});

describe("checkReport", () => {
  it("passes figures that are in what the line cites, in another format", () => {
    expect(
      check(
        "- Alpha asks HK$48,000 with 30% down, open until 2027年1月15日 [S1]\n- Beta 收 HK$52,000，1月31日前有效，14 天交貨 [S2]\n- Grant up to HK$1,500,000 until 31 March 2027 [W1]",
      ),
    ).toEqual([]);
  });

  it("marks an amount the cited source does not state", () => {
    expect(check("Alpha is HK$4,000 cheaper than the other quote [S1].")).toEqual([
      { at: "0", unsourced: false, missing: ["HK$4,000"] },
    ]);
  });

  it("marks a date from the wrong source", () => {
    expect(check("Alpha's price holds until 31 January 2027 [S1].")[0].missing).toEqual(["31 January 2027"]);
  });

  it("marks a statement that cites nothing, and leaves headings and lead-ins", () => {
    const marks = check("## Summary\n\nHere are the three quotes:\n\nBeta is usually the more reliable supplier.");
    expect(marks).toEqual([{ at: "2", unsourced: true, missing: [] }]);
  });

  it("checks a table row against every label in it", () => {
    const table = "| Vendor | Price | Valid |\n| --- | --- | --- |\n| Alpha | HK$48,000 [S1] | 15 January 2027 |\n| Beta | HK$99,000 | 2027年1月31日 [S2] |";
    expect(check(table)).toEqual([{ at: "0.1", unsourced: false, missing: ["HK$99,000"] }]);
  });

  it("accepts what the person stated themselves", () => {
    expect(check("Your budget is HK$50,000, and today is 2026-12-30.", ["Compare these, budget HK$50,000", "2026-12-30"])).toEqual([
      { at: "0", unsourced: true, missing: [] },
    ]);
  });

  it("never treats a project or file label as a source", () => {
    expect(check("The Sales project costs HK$48,000 [P1].")[0]).toMatchObject({ unsourced: true, missing: ["HK$48,000"] });
  });
});

describe("exportReport", () => {
  const t = createTranslator("en", en, en);
  const sources: PublicSource[] = [
    { label: "S1", kind: "document", documentId: "d1", chunkId: "c1", filename: "alpha.pdf", pageNumber: 2, excerpt: "x" },
    { label: "N1", kind: "note", captureId: "n1", excerpt: "my private thought" },
    { label: "W1", kind: "web", title: "Grant", url: "https://example.com/grant", excerpt: "y" },
  ];

  it("turns labels into footnotes and lists what needs checking", () => {
    const content = "# Quotes\n\nAlpha is HK$48,000 [S1]. I noted a doubt [N1].\n\nDeadline [W1, S1]; extra HK$9 [S1]";
    const file = exportReport(content, sources, [{ at: "1", unsourced: false, missing: ["HK$9"] }], t);

    expect(file).toContain("HK$48,000 [^1]. I noted a doubt [^2].");
    expect(file).toContain("[^3][^1]");
    expect(file).toContain("[^1]: alpha.pdf, page 2");
    expect(file).toContain("[^3]: Grant — https://example.com/grant");
    expect(file).toContain("not in the cited sources: HK$9");
    // A private note is named, never quoted, in a file colleagues can open.
    expect(file).not.toContain("my private thought");
    expect(file).toContain("A private note of the author's");
  });
});

describe("reportTitle and splitParts", () => {
  it("takes the first heading, else the job", () => {
    expect(reportTitle("# **Quotes** [S1]\n\ntext", "goal")).toBe("Quotes");
    expect(reportTitle("no heading", "Compare the three quotes")).toBe("Compare the three quotes");
  });

  it("closes a part before it would pass the limit, and never drops an item", () => {
    expect(splitParts(["aaaa", "bbbb", "cccc", "dddddddddddd"], (item) => item.length, 8)).toEqual([
      ["aaaa", "bbbb"],
      ["cccc"],
      ["dddddddddddd"],
    ]);
  });
});

describe("figures written in Chinese numerals", () => {
  it("reads the dates and amounts an official page writes in characters", () => {
    expect(figuresIn("二零二四年十二月三十一日")[0].date).toEqual({ year: 2024, month: 12, day: 31 });
    expect(figuresIn("最多十二個月，超過五萬港元，上限六十萬元").map((figure) => figure.number)).toEqual([12, 50000, 600000]);
  });

  it("leaves words that only look like numbers", () => {
    expect(figuresIn("三份報價十分清楚，千萬不要遺漏，萬一遲交")).toEqual([]);
  });

  it("matches a report in digits against a page in characters", () => {
    const marks = checkReport(
      parseReport("計劃已於2024年12月31日後停止接受新申請，項目期最多12個月 [W1]。"),
      () => "科技券已於二零二四年十二月三十一日後停止接受新申請。項目期最多十二個月。",
      [],
    );
    expect(marks).toEqual([]);
  });
});

describe("lines that need no source of their own", () => {
  it("leaves a sentence that only introduces what follows", () => {
    expect(checkReport(parseReport("三份報價已逐一閱讀並比較，重點如下。"), () => null, [])).toEqual([]);
  });

  it("lets a line about a saved draft point at the draft, without proving its figures", () => {
    const sourceText = (label: string) => (label === "D1" ? "" : null);
    expect(checkReport(parseReport("已草擬一封電郵給客戶陳先生，尚未寄出 [D1]。"), sourceText, [])).toEqual([]);
    expect(checkReport(parseReport("電郵中列明訂金為 HK$5,000，尚未寄出 [D1]。"), sourceText, [])[0].missing).toEqual(["HK$5,000"]);
  });
});

describe("breakLines", () => {
  it("cuts one enormous line after sentences, losing nothing", () => {
    const text = `${"甲".repeat(700)}。${"乙".repeat(700)}。丙`;
    const lines = breakLines(text);
    expect(lines.join("")).toBe(text);
    expect(lines.every((line) => line.length <= 1000)).toBe(true);
    expect(lines[0].endsWith("。")).toBe(true);
  });
});
