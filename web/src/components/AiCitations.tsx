import { Link } from "react-router-dom";
import { FileAudio } from "@/components/icons";
import { citedSources, sourceTime } from "@/lib/ai-sources";
import { recordingLink } from "@/lib/knowledge";
import type { AiAnswer } from "@/lib/recording-ai";
import { t, tn } from "@/i18n";
import "./ai-citations.css";

/**
 * The sources behind the `[S1]` markers of an answer: title, time, quote and
 * the transcript version it was read from. Shown wherever an answer is, so a
 * marker can always be checked against the recording.
 */
export function AiCitations({ answer }: { answer: Pick<AiAnswer, "citations" | "sources"> }) {
  const rows = citedSources(answer);
  if (!rows.length) return null;
  return (
    <details className="ai-citations">
      <summary>{tn(rows.length, "{count} source reference", "{count} source references")}</summary>
      {rows.map(({ source, quote }, i) => (
        <div key={`${source.id}-${i}`}>
          <Link to={recordingLink(source.recordingId, source.start, source.versionId)}>
            <FileAudio />[{source.id}] {source.title}
            {source.start === null ? "" : ` / ${sourceTime(source.start, source.end)}`}
          </Link>
          <blockquote>{quote}</blockquote>
          <small>
            {source.origin === "edited"
              ? t("edited transcript")
              : source.origin === "generated"
                ? t("generated transcript")
                : t("{origin} transcript", { origin: source.origin })}
            {source.via === "retrieved"
              ? ` / ${t("found by {method}", { method: (source.matchedBy ?? []).join(" + ") || t("search") })}`
              : source.via === "pinned"
                ? ` / ${t("pinned")}`
                : ""}
            {source.versionId ? ` / ${t("version {id}", { id: source.versionId.slice(0, 8) })}` : ""}
          </small>
        </div>
      ))}
    </details>
  );
}
