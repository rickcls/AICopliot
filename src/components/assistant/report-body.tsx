"use client";

import { useState } from "react";
import { Check, Copy, FileText, Save, TriangleAlert } from "lucide-react";
import { Citation } from "@/components/assistant/answer-text";
import { useConfirm } from "@/components/confirm-dialog";
import { useT } from "@/components/i18n-provider";
import { Badge, Button, ErrorState, LinkButton, Spinner } from "@/components/ui";
import { exportReport, parseReport, type ReportMark } from "@/lib/agent/report";
import type { ReportView } from "@/lib/agent/view";
import type { PublicSource } from "@/lib/assistant/protocol";
import { parseInlines } from "@/lib/chat/markdown";
import { cn } from "@/lib/utils";

/**
 * A background job's report: headings, lists, and tables, with each label a
 * link to what it cites, and a mark beside anything the rules could not tie to
 * a source. The person can copy it, or keep it as a document.
 *
 * Rendered from parsed data, never markup, so React escapes every string.
 */

function Text({ text, sources }: { text: string; sources: Map<string, PublicSource> }) {
  const known = new Set(sources.keys());
  return (
    <>
      {parseInlines(text, known).map((inline, index) => {
        switch (inline.type) {
          case "citation": {
            const source = sources.get(inline.label);
            return source ? <Citation key={index} source={source} label={inline.label} /> : null;
          }
          case "strong":
            return (
              <strong key={index} className="font-semibold text-sand-900">
                <Text text={inline.value} sources={sources} />
              </strong>
            );
          case "code":
            return (
              <code key={index} className="rounded bg-sand-100 px-1 py-0.5 font-mono text-[0.85em]">
                {inline.value}
              </code>
            );
          default:
            return <span key={index}>{inline.value}</span>;
        }
      })}
    </>
  );
}

/** `block` puts the mark under a table cell, where a column is too narrow for it inline. */
function Mark({ mark, block = false }: { mark: ReportMark | undefined; block?: boolean }) {
  const t = useT();
  if (!mark) return null;
  return mark.missing.length > 0 ? (
    <Badge tone="warning" className={block ? "mt-1 flex w-fit rounded-lg" : "ml-1.5 align-baseline"}>
      <TriangleAlert className="mr-1 size-3 shrink-0" aria-hidden />
      {t("assistant.report.missing", { figures: mark.missing.join("、") })}
    </Badge>
  ) : (
    // The same violet as general knowledge elsewhere: not from their files.
    <span className={cn("text-xs font-medium text-violet-700", block ? "mt-1 block" : "ml-1.5")}>
      {t("assistant.report.unsourced")}
    </span>
  );
}

const INDENT = ["", "ml-5", "ml-10", "ml-14"];

export function ReportBody({
  content,
  sources,
  report,
  onSaved,
}: {
  content: string;
  sources: PublicSource[];
  report: ReportView;
  onSaved: (documentId: string) => void;
}) {
  const t = useT();
  const confirm = useConfirm();
  const [copied, setCopied] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const byLabel = new Map(sources.map((source) => [source.label, source]));
  const marks = new Map(report.marks.map((mark) => [mark.at, mark]));

  async function copy() {
    try {
      await navigator.clipboard.writeText(exportReport(content, sources, report.marks, t));
      setCopied(true);
    } catch {
      setError(t("common.couldNotReach"));
    }
  }

  async function save() {
    const ok = await confirm({
      title: t("assistant.report.saveTitle"),
      body: t("assistant.report.saveBody"),
      confirmLabel: t("assistant.report.save"),
      tone: "primary",
    });
    if (!ok) return;
    setSaving(true);
    setError(null);
    const response = await fetch(`/api/assistant/runs/${report.runId}/save-report`, { method: "POST" }).catch(() => null);
    const data = (await response?.json().catch(() => null)) as { documentId?: string; error?: string } | null;
    setSaving(false);
    if (data?.documentId) onSaved(data.documentId);
    else setError(data?.error ?? t("assistant.report.failed"));
  }

  return (
    <div className="space-y-3">
      {report.marks.length > 0 ? (
        <Badge tone="warning">{t("assistant.report.flagged", { count: report.marks.length })}</Badge>
      ) : null}

      <div className="space-y-3 text-[15px] leading-7 text-sand-800">
        {parseReport(content).map((block, index) => {
          switch (block.type) {
            case "heading": {
              const Heading = block.level === 1 ? "h2" : "h3";
              return (
                <Heading
                  key={index}
                  className={cn("pt-1 font-semibold text-sand-900", block.level === 1 ? "text-lg" : "text-base")}
                >
                  <Text text={block.text} sources={byLabel} />
                </Heading>
              );
            }
            case "list": {
              const List = block.ordered ? "ol" : "ul";
              return (
                <List key={index} className={cn("space-y-1 pl-5", block.ordered ? "list-decimal" : "list-disc")}>
                  {block.items.map((item, i) => (
                    <li key={i} className={INDENT[item.depth]}>
                      <Text text={item.text} sources={byLabel} />
                      <Mark mark={marks.get(`${index}.${i}`)} />
                    </li>
                  ))}
                </List>
              );
            }
            case "table":
              return (
                <div key={index} className="overflow-x-auto rounded-xl border border-sand-200">
                  {/* A column narrower than this is unreadable; the box scrolls sideways instead. */}
                  <table className="w-full text-sm leading-6" style={{ minWidth: `${block.header.length * 7}rem` }}>
                    <thead className="bg-sand-50 text-left text-sand-600">
                      <tr>
                        {block.header.map((cell, i) => (
                          <th key={i} scope="col" className="border-b border-sand-200 px-3 py-2 font-semibold">
                            <Text text={cell} sources={byLabel} />
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {block.rows.map((row, i) => {
                        const mark = marks.get(`${index}.${i}`);
                        // Beside the figure in question where there is one, else at the row's start.
                        const marked = Math.max(0, row.findIndex((cell) => mark?.missing.some((figure) => cell.includes(figure))));
                        return (
                          <tr key={i} className="align-top">
                            {row.map((cell, column) => (
                              // A short row label ("總價", "Deposit") stays on one line.
                              <td
                                key={column}
                                className={cn("border-b border-sand-100 px-3 py-2", column === 0 && cell.length <= 10 && "whitespace-nowrap")}
                              >
                                <Text text={cell} sources={byLabel} />
                                {column === marked ? <Mark mark={mark} block /> : null}
                              </td>
                            ))}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              );
            default:
              return (
                <p key={index} className="whitespace-pre-wrap">
                  <Text text={block.text} sources={byLabel} />
                  <Mark mark={marks.get(String(index))} />
                </p>
              );
          }
        })}
      </div>

      <p className="text-xs text-sand-500">{t("assistant.report.verify")}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="secondary" onClick={() => void copy()}>
          {copied ? <Check className="size-3.5" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
          {copied ? t("assistant.report.copied") : t("assistant.report.copy")}
        </Button>
        {report.documentId ? (
          <LinkButton href={`/documents/${report.documentId}`} size="sm" variant="secondary">
            <FileText className="size-3.5" aria-hidden />
            {t("assistant.report.open")}
          </LinkButton>
        ) : (
          <Button type="button" size="sm" variant="secondary" disabled={saving} onClick={() => void save()}>
            {saving ? <Spinner className="size-3.5" /> : <Save className="size-3.5" aria-hidden />}
            {t("assistant.report.save")}
          </Button>
        )}
      </div>
      {error ? <ErrorState message={error} /> : null}
    </div>
  );
}
