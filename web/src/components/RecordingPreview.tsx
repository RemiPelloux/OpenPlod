import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type WaveSurfer from "wavesurfer.js";
import {
  ArrowUp,
  ArrowUpRight,
  BookmarkPlus,
  Clock3,
  Copy,
  Download,
  FileAudio,
  Loader2,
  MoreHorizontal,
  Pause,
  Play,
  Undo2,
  Redo2,
  Save,
  Share2,
  Star,
  AlertCircle,
  RefreshCw,
  FileText,
  NotebookPen,
  ListChecks,
  AlignLeft,
  ListTree,
  MessageSquare,
  Code,
  Sparkles,
  Plus,
  Trash2,
  ChevronDown,
} from "@/components/icons";
import { loadWaveform } from '@/lib/audio-loader';
import { IconButton } from './ui/icon-button';
import { PlaybackSpeedMenu } from './PlaybackSpeedMenu';
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Button } from "./ui/button";
import { RecordingBookmarks } from "./RecordingBookmarks";
import { NoteDialog, SaveTranscriptDialog } from "./NoteDialogs";
import { AiCitations } from "./AiCitations";
import { api, type CustomAction, type Recording } from "@/lib/api";
import { aiSettingsApi } from "@/lib/ai-settings";
import { buildInlineAiRequest, composerAfterSend } from "@/lib/preview-ai";
import { useAiConsent } from "@/lib/ai-consent";
import { askRecordings, type AiAnswer } from "@/lib/recording-ai";
import { apiUrl, authenticatedHeaders, getRuntime } from "@/lib/runtime";
import {
  exportDocument,
  exportOriginalAudio,
  recordingMarkdown,
  safeDocumentName,
} from "@/lib/document-export";
import { formatDuration } from "@/lib/utils";
import { formatDate, t } from "@/i18n";

const contentTabs = ["Transcript", "AI Summary", "Notes", "Chapters", "Export"];
const tabIcons = [FileText, AlignLeft, NotebookPen, ListTree, Download];
const tabLabel = (value: string) => ({ Transcript: t("Transcript"), "AI Summary": t("AI Summary"), Notes: t("Notes"), Chapters: t("Chapters"), Export: t("Export") })[value] ?? value;

export function RecordingPreview({
  id,
  metadataRefresh = 0,
  onUpdated,
}: {
  id: string;
  metadataRefresh?: number;
  onUpdated: () => void;
}) {
  const [recording, setRecording] = useState<Recording | null>(null),
    [error, setError] = useState("");
  const [tab, setTab] = useState("Transcript"),
    [playing, setPlaying] = useState(false),
    [time, setTime] = useState(0),
    [duration, setDuration] = useState(0),
    [speed, setSpeed] = useState(1);
  const [ready, setReady] = useState(false),
    [notes, setNotes] = useState(""),
    [busy, setBusy] = useState(false),
    [question, setQuestion] = useState(""),
    [notice, setNotice] = useState("");
  // One color per speaker, in order of first appearance.
  const speakerColors = useMemo(() => {
    const palette = ["#4d89ff", "#a378ed", "#5bc8c8"], colors = new Map<string, string>();
    for (const segment of recording?.segments ?? [])
      if (!colors.has(segment.speaker)) colors.set(segment.speaker, palette[colors.size % palette.length]);
    return colors;
  }, [recording?.segments]);
  const [audioError, setAudioError] = useState('');
  const [audioAttempt, setAudioAttempt] = useState(0);
  const [aiAnswers, setAiAnswers] = useState<AiAnswer[]>([]);
  const [aiStage, setAiStage] = useState("");
  const [aiError, setAiError] = useState("");
  const [aiConversationId] = useState(() => crypto.randomUUID());
  // Consent is never assumed: transcript text only leaves the device after
  // the user ticks the box. The choice is the one shared with the AI page.
  const [aiConsent, setAiConsent] = useAiConsent();
  const [aiProvider, setAiProvider] = useState("");
  const aiAbort = useRef<AbortController | null>(null);
  const [customPrompts, setCustomPrompts] = useState<CustomAction[]>([]);
  const [promptsOpen, setPromptsOpen] = useState(false);
  const [promptName, setPromptName] = useState("");
  const [promptInstruction, setPromptInstruction] = useState("");
  const [promptBusy, setPromptBusy] = useState(false);
  const [promptError, setPromptError] = useState("");
  const [confirmPromptId, setConfirmPromptId] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    api.listCustomActions().then((rows) => {
      if (active) setCustomPrompts(rows);
    }).catch(() => {});
    return () => { active = false; };
  }, []);
  const saveNewPrompt = async () => {
    const name = promptName.trim();
    const instruction = promptInstruction.trim();
    if (!name || !instruction || promptBusy) return;
    setPromptBusy(true);
    setPromptError("");
    try {
      const created = await api.createCustomAction({ name, instruction });
      setCustomPrompts((rows) => [...rows, created]);
      setPromptName("");
      setPromptInstruction("");
    } catch (e) {
      setPromptError(e instanceof Error ? e.message : t("Could not save prompt."));
    } finally {
      setPromptBusy(false);
    }
  };
  const removePrompt = async (actionId: string) => {
    setPromptBusy(true);
    setPromptError("");
    try {
      await api.deleteCustomAction(actionId);
      setCustomPrompts((rows) => rows.filter((row) => row.id !== actionId));
      setConfirmPromptId(null);
    } catch (e) {
      setPromptError(e instanceof Error ? e.message : t("Could not delete prompt."));
    } finally {
      setPromptBusy(false);
    }
  };
  const notesRevision = useRef<number | null>(null);
  const notesBase = useRef("");
  const container = useRef<HTMLDivElement>(null),
    wave = useRef<WaveSurfer | null>(null),
    audioUrl = useRef("");
  const navigate = useNavigate();
  useEffect(() => {
    let disposed = false;
    api
      .getRecording(id)
      .then((row) => {
        if (!disposed) {
          setRecording(row);
          if (notesRevision.current === null) setNotes(row.notes || "");
          else if ((row.notes || "") === notesBase.current) notesRevision.current = row.revision;
        }
      })
      .catch((e) => {
        if (!disposed) setError(e.message);
      });
    return () => {
      disposed = true;
    };
  }, [id, metadataRefresh]);
  useEffect(() => {
    if (!container.current) return;
    let disposed = false,
      objectUrl = "";
    const abort = new AbortController();
    let player: WaveSurfer | undefined;
    const host = container.current;
    void Promise.all([import("wavesurfer.js"), api.getAudioBlob(id, abort.signal)])
      .then(async ([{ default: Wave }, blob]) => {
        if (disposed) return;
        objectUrl = URL.createObjectURL(blob);
        audioUrl.current = objectUrl;
        player = Wave.create({
          container: host,
          height: 64,
          waveColor: "#69717f",
          progressColor: "#4b8bff",
          cursorColor: "#8ab5ff",
          cursorWidth: 1,
          barWidth: 1,
          barGap: 2,
          barRadius: 1,
          normalize: true,
          interact: true,
          dragToSeek: true,
        });
        wave.current = player;
        // WaveSurfer fires timeupdate every animation frame; a quarter second is
        // enough resolution for the clock and segment highlight, and avoids
        // re-rendering the whole transcript ~60 times a second.
        let lastBucket = -1;
        player.on("timeupdate", (value) => {
          const bucket = Math.floor(value * 4);
          if (disposed || bucket === lastBucket) return;
          lastBucket = bucket;
          setTime(value);
        });
        player.on("play", () => {
          if (!disposed) setPlaying(true);
        });
        player.on("pause", () => {
          if (!disposed) setPlaying(false);
        });
        player.on("finish", () => {
          if (!disposed) setPlaying(false);
        });
        await loadWaveform(player, blob, abort.signal);
        if (!disposed) {
          setDuration(player.getDuration());
          setReady(true);
        }
      })
      .catch((e) => {
        if (!disposed) {
          setReady(false);
          setPlaying(false);
          setAudioError(e.name === 'TimeoutError' ? t('Audio download timed out. Retry playback.') : e instanceof TypeError ? t('Audio could not be downloaded. Check your vault connection and retry.') : e.message);
          player?.destroy();
          player = undefined;
          wave.current = null;
        }
      });
    return () => {
      disposed = true;
      abort.abort();
      player?.destroy();
      wave.current = null;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      audioUrl.current = "";
    };
  }, [id, audioAttempt]);
  useEffect(() => {
    if (ready) wave.current?.setPlaybackRate(speed);
  }, [ready, speed]);
  const retryAudio = () => { setAudioError(''); setReady(false); setPlaying(false); setTime(0); setAudioAttempt(value => value + 1); };
  const canDownloadAudio = !!recording && (!!audioUrl.current || getRuntime().mode !== 'browser');
  const seek = (seconds: number) =>
    wave.current?.setTime(Math.max(0, Math.min(duration, seconds)));
  useEffect(() => () => aiAbort.current?.abort(), []);
  // The provider is shown in the consent label, so the user sees where the
  // transcript goes before allowing it. Unknown stays "" and is not sent.
  useEffect(() => {
    let alive = true;
    aiSettingsApi
      .get()
      .then((settings) => {
        if (alive) setAiProvider(settings.chatProvider);
      })
      .catch(() => {
        /* label falls back to "the configured provider" */
      });
    return () => {
      alive = false;
    };
  }, []);
  const ask = async (prompt: string) => {
    const trimmed = prompt.trim();
    if (!trimmed || aiAbort.current) return;
    setTab("AI Summary");
    const request = buildInlineAiRequest({
      id: crypto.randomUUID(),
      conversationId: aiConversationId,
      recordingId: id,
      question: trimmed,
      consent: aiConsent,
      provider: aiProvider,
    });
    if (!request) {
      setAiError(t("Allow sending passages first"));
      return;
    }
    setAiError("");
    setAiStage("context");
    const controller = new AbortController();
    aiAbort.current = controller;
    try {
      const answer = await askRecordings(
        request,
        (stage) => {
          if (!controller.signal.aborted) setAiStage(stage);
        },
        controller.signal,
      );
      if (!controller.signal.aborted) {
        setAiAnswers((rows) => [...rows, answer]);
        setQuestion((draft) => composerAfterSend(draft, trimmed));
      }
    } catch (e) {
      if (!controller.signal.aborted) {
        setAiError(e instanceof Error ? e.message : t("AI request failed."));
      }
    } finally {
      if (aiAbort.current === controller) {
        aiAbort.current = null;
        setAiStage("");
      }
    }
  };
  const saveNotes = async () => {
    if (!recording) return;
    setBusy(true);
    setError("");
    try {
      const next = await api.updateRecording(id, {
        notes,
        revision: notesRevision.current ?? recording.revision,
      });
      notesRevision.current = null;
      setRecording((row) =>
        row ? { ...row, notes, revision: next.revision } : row,
      );
      setNotice(t("Notes saved"));
      onUpdated();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const star = async () => {
    if (!recording) return;
    setBusy(true);
    try {
      const tags = recording.tags.includes("Starred")
        ? recording.tags.filter((tag) => tag !== "Starred")
        : [...recording.tags, "Starred"];
      const next = await api.updateRecording(id, {
        tags,
        revision: recording.revision,
      });
      if (notesRevision.current === recording.revision) notesRevision.current = next.revision;
      setRecording((row) =>
        row ? { ...row, tags, revision: next.revision } : row,
      );
      onUpdated();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const download = async (format: "md" | "txt" | "json" | "audio") => {
    if (!recording) return;
    try {
      if (format === "audio") {
        if (getRuntime().mode === "mobile") {
          const { deviceCommand, vaultArguments } =
            await import("@/lib/plaud-device");
          await deviceCommand("exportVaultRecording", {
            ...vaultArguments(),
            recordingId: id,
            filename: recording.filename,
          });
        } else await exportOriginalAudio(recording, audioUrl.current);
      } else
        await exportDocument({
          filename: `${safeDocumentName(recording.title)}.${format}`,
          mime:
            format === "json"
              ? "application/json"
              : format === "md"
                ? "text/markdown"
                : "text/plain",
          content:
            format === "md"
              ? recordingMarkdown(recording, recording.transcriptText || "")
              : format === "json"
                ? JSON.stringify({ ...recording, filePath: undefined }, null, 2)
                : recording.transcriptText || "",
        });
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const highlight = async (seconds: number, text: string) => {
    try {
      const response = await fetch(apiUrl(`/recordings/${id}/bookmarks`), {
        method: "POST",
        headers: authenticatedHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          id: crypto.randomUUID(),
          seconds,
          label: text.slice(0, 160),
        }),
      });
      if (!response.ok) throw new Error(t("Could not save highlight."));
      setNotice(t("Highlight saved"));
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <section className="recording-preview" aria-label={t("Selected recording")}>
      <div className="preview-heading">
        <div>
          <h2>{recording?.title || t("Loading recording...")}</h2>
          <p>
            <Clock3 />
            {recording
              ? formatDate(recording.recordedAt, {
                  dateStyle: "medium",
                  timeStyle: "short",
                })
              : ""}
            <span>·</span>
            {formatDuration(duration || recording?.duration || 0)}
          </p>
        </div>
        <Button
          size="icon"
          variant="ghost"
          className={recording?.tags.includes("Starred") ? "is-starred" : ""}
          title={t("Star recording")}
          aria-label={t("Star recording")}
          aria-pressed={!!recording?.tags.includes("Starred")}
          disabled={!recording || busy}
          onClick={() => void star()}
        >
          <Star />
        </Button>
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <Button
              size="icon"
              variant="ghost"
              title={t("Recording actions")}
              aria-label={t("Recording actions")}
            >
              <MoreHorizontal />
            </Button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content className="action-menu" align="end" sideOffset={6}>
              <DropdownMenu.Item asChild>
                <Link to={`/recording/${id}`}>
                  <ArrowUpRight />
                  {t("Open full recording")}
                </Link>
              </DropdownMenu.Item>
              <DropdownMenu.Item
                onSelect={() => {
                  setTab("Notes");
                }}
              >
                <NotebookPen />{t("Edit notes")}
              </DropdownMenu.Item>
              <DropdownMenu.Item onSelect={() => void download("md")}>
                <Download />{t("Export Markdown")}
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </div>
      <div className="preview-player">
        <Button
          className="preview-play"
          size="icon"
          disabled={!ready && !audioError}
          onClick={() => {
            if (audioError) { retryAudio(); return; }
            void wave.current
              ?.playPause()
              .catch(() => setError(t("Playback could not start.")));
          }}
          aria-label={audioError ? t('Retry playback') : playing ? t("Pause recording") : t("Play recording")}
        >
          {audioError ? <RefreshCw /> : !ready ? (
            <Loader2 className="animate-spin" />
          ) : playing ? (
            <Pause />
          ) : (
            <Play />
          )}
        </Button>
        <div className="preview-wave">
          <div ref={container} />
          <div className="preview-times">
            <span>{formatDuration(time)}</span>
            <span>{formatDuration(duration || recording?.duration || 0)}</span>
          </div>
          <input
            className="sr-only"
            type="range"
            aria-label={t("Seek recording")}
            min={0}
            max={duration || 1}
            step={0.1}
            value={time}
            onChange={(e) => seek(Number(e.target.value))}
          />
        </div>
      </div>
      {audioError && <div className="preview-audio-error" role="alert"><AlertCircle /><span>{audioError}</span><Button size="sm" variant="ghost" onClick={retryAudio}><RefreshCw />{t("Retry")}</Button></div>}
      <div className="preview-playback-tools">
        <PlaybackSpeedMenu value={speed} onChange={setSpeed} />
        <IconButton
          label={t("Back 15 seconds")}
          disabled={!ready}
          onClick={() => seek(time - 15)}
        >
          <Undo2 />
        </IconButton>
        <IconButton
          label={t("Forward 15 seconds")}
          disabled={!ready}
          onClick={() => seek(time + 15)}
        >
          <Redo2 />
        </IconButton>
        <span />
        <IconButton
          label={t("Download original audio")}
          disabled={!canDownloadAudio}
          onClick={() => void download("audio")}
        >
          <Download />
        </IconButton>
        <IconButton
          label={t("Export recording")}
          onClick={() => setTab("Export")}
        >
          <Share2 />
        </IconButton>
      </div>
      <div
        className="preview-tabs"
        role="tablist"
        aria-label={t("Recording content")}
      >
        {contentTabs.map((value, index) => {
          const Icon = tabIcons[index];
          return (
          <button
            key={value}
            id={`preview-tab-${index}`}
            role="tab"
            aria-label={tabLabel(value)}
            title={tabLabel(value)}
            aria-selected={value === tab}
            aria-controls="preview-content"
            tabIndex={value === tab ? 0 : -1}
            onClick={() => setTab(value)}
            onKeyDown={(event) => {
              const next =
                event.key === "ArrowRight"
                  ? (index + 1) % contentTabs.length
                  : event.key === "ArrowLeft"
                    ? (index + contentTabs.length - 1) % contentTabs.length
                    : event.key === "Home"
                      ? 0
                      : event.key === "End"
                        ? contentTabs.length - 1
                        : null;
              if (next === null) return;
              event.preventDefault();
              setTab(contentTabs[next]);
              document.getElementById(`preview-tab-${next}`)?.focus();
            }}
          >
            <Icon aria-hidden="true" /><span>{tabLabel(value)}</span>
          </button>
        )})}
      </div>
      <div
        className="preview-body"
        id="preview-content"
        role="tabpanel"
        aria-labelledby={`preview-tab-${contentTabs.indexOf(tab)}`}
        tabIndex={0}
      >
        {error && (
          <p className="device-error" role="alert">
            {error}
          </p>
        )}
        {tab === "Transcript" &&
          (recording?.segments?.length ? (
            <div className="preview-segments">
              {recording.segments.map((segment, index) => (
                <div
                  className={`preview-segment ${time >= segment.startTime && time < segment.endTime ? "current" : ""}`}
                  key={segment.id}
                >
                  <button
                    className="preview-timestamp"
                    onClick={() => seek(segment.startTime)}
                  >
                    {formatDuration(segment.startTime)}
                  </button>
                  <div>
                    <strong>
                      <i
                        style={{
                          background: speakerColors.get(segment.speaker),
                        }}
                      />
                      {segment.speaker}
                    </strong>
                    <p>{segment.text}</p>
                    <div className="segment-quick-actions">
                      <button
                        aria-label={t("Copy segment {number}", { number: index + 1 })}
                        title={t("Copy segment")}
                        onClick={() => {
                          void navigator.clipboard
                            .writeText(segment.text)
                            .then(() => setNotice(t("Copied")))
                            .catch(() => setError(t("Clipboard unavailable.")));
                        }}
                      >
                        <Copy />
                      </button>
                      <button
                        aria-label={t("Ask AI about segment {number}", { number: index + 1 })}
                        title={t("Ask AI")}
                        onClick={() =>
                          ask(
                            t("Explain this passage using the recording as context: {text}", { text: segment.text }),
                          )
                        }
                      >
                        <MessageSquare />
                      </button>
                      <button
                        aria-label={t("Highlight segment {number}", { number: index + 1 })}
                        title={t("Highlight")}
                        onClick={() =>
                          void highlight(segment.startTime, segment.text)
                        }
                      >
                        <BookmarkPlus />
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : recording?.transcriptText ? (
            <div className="markdown-document">
              <ReactMarkdown remarkPlugins={[remarkGfm]}>
                {recording.transcriptText}
              </ReactMarkdown>
            </div>
          ) : (
            <div className="preview-empty">
              <FileAudio />
              <p>{t("No transcript yet.")}</p>
              <Button onClick={() => navigate(`/recording/${id}`)}>
                <FileText />{t("Open transcription")}
              </Button>
            </div>
          ))}
        {tab === "AI Summary" && (
          <div className="markdown-document preview-ai-panel">
            <label className="preview-ai-consent">
              <input
                type="checkbox"
                checked={aiConsent}
                disabled={!!aiStage}
                onChange={(e) => {
                  setAiConsent(e.target.checked);
                  if (e.target.checked) setAiError("");
                }}
              />
              <span>
                {aiProvider === "ollama"
                  ? t("Allow local Ollama to process selected transcripts.")
                  : t("Allow selected transcript text to be sent to {provider}.", {
                      provider: aiProvider || t("the configured provider"),
                    })}
              </span>
            </label>
            {aiError && (
              <p className="device-error" role="alert">
                {aiError}
              </p>
            )}
            {aiAnswers.map((answer) => (
              <article key={answer.id} className="preview-ai-answer">
                <div className="preview-ai-answer-head">
                  <strong>{answer.question}</strong>
                  <button
                    type="button"
                    className="preview-ai-copy"
                    title={t("Copy answer")}
                    aria-label={t("Copy answer")}
                    onClick={() => {
                      void navigator.clipboard
                        .writeText(answer.answer)
                        .then(() => setNotice(t("Copied")))
                        .catch(() => setError(t("Clipboard unavailable.")));
                    }}
                  >
                    <Copy />
                  </button>
                </div>
                {/* No images: a model-written image URL would be fetched by
                    the browser build and can carry text to another host. */}
                <ReactMarkdown remarkPlugins={[remarkGfm]} components={{ img: () => null }}>
                  {answer.answer}
                </ReactMarkdown>
                <AiCitations answer={answer} />
              </article>
            ))}
            {aiStage && (
              <div className="preview-ai-progress" role="status">
                <Loader2 className="animate-spin" />
                <span>{t("Generating AI response...")}</span>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => aiAbort.current?.abort()}
                >
                  {t("Cancel")}
                </Button>
              </div>
            )}
            {recording?.summary ? (
              <ReactMarkdown remarkPlugins={[remarkGfm]}>
                {recording.summary}
              </ReactMarkdown>
            ) : !aiAnswers.length && !aiStage ? (
              <div className="preview-empty">
                <AlignLeft />
                <p>{t("No saved summary yet.")}</p>
                <Button
                  disabled={!recording?.transcriptText}
                  onClick={() =>
                    void ask(t("Summarize this recording with source citations."))
                  }
                >
                  <AlignLeft />{t("Summarize recording")}
                </Button>
              </div>
            ) : null}
          </div>
        )}
        {tab === "Notes" && (
          <div className="preview-notes">
            <label htmlFor="preview-notes">{t("Recording notes")}</label>
            <textarea
              id="preview-notes"
              value={notes}
              onChange={(e) => {
                if (notesRevision.current === null) {
                  notesRevision.current = recording?.revision ?? null;
                  notesBase.current = recording?.notes || "";
                }
                if (e.target.value === (recording?.notes || "")) notesRevision.current = null;
                setNotes(e.target.value);
              }}
              rows={12}
            />
            <Button
              size="sm"
              disabled={busy || !recording || notes === (recording.notes || "")}
              onClick={() => void saveNotes()}
            >
              <Save />
              {t("Save notes")}
            </Button>
          </div>
        )}
        {tab === "Chapters" && (
          <RecordingBookmarks recordingId={id} currentTime={time} seek={seek} />
        )}
        {tab === "Export" && (
          <div className="preview-exports">
            {(["md", "txt", "json", "audio"] as const).map((format) => (
              <Button
                key={format}
                variant="outline"
                disabled={
                  !recording ||
                  (format === "audio" ? !canDownloadAudio : !recording.transcriptText)
                }
                onClick={() => void download(format)}
              >
                {format === 'md' ? <FileText /> : format === 'txt' ? <AlignLeft /> : format === 'json' ? <Code /> : <FileAudio />}
                {
                  {
                    md: "Markdown",
                    txt: t("Plain text"),
                    json: "JSON",
                    audio: t("Audio file"),
                  }[format]
                }
              </Button>
            ))}
            <Link to={`/recording/${id}`}>
              {t("Transcript versions and recording details")}
              <ArrowUpRight />
            </Link>
          </div>
        )}
      </div>
      <div className="preview-ai">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (question.trim()) ask(question);
          }}
        >
          <input
            aria-label={t("Ask AI about this recording")}
            placeholder={t("Ask AI about this recording...")}
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            maxLength={4000}
          />
          <button
            type="submit"
            title={t("Ask AI")}
            aria-label={t("Ask AI")}
            disabled={!question.trim() || !recording?.transcriptText || !!aiStage}
          >
            {aiStage ? <Loader2 className="animate-spin" /> : <ArrowUp />}
          </button>
        </form>
        <div className="preview-ai-actions">
          <button
            disabled={!recording?.transcriptText || !!aiStage}
            onClick={() => void ask(t("Summarize this meeting with source citations."))}
          >
            <AlignLeft />{t("Summary")}
          </button>
          <button
            disabled={!recording?.transcriptText || !!aiStage}
            onClick={() =>
              void ask(
                t("Extract explicitly mentioned action items with source citations."),
              )
            }
          >
            <ListChecks />{t("Action items")}
          </button>
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <button
                type="button"
                disabled={!recording?.transcriptText || !!aiStage}
              >
                <Sparkles />{t("Prompts")}<ChevronDown />
              </button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content className="action-menu" align="start" sideOffset={6}>
                {customPrompts.length > 0 ? (
                  customPrompts.map((item) => (
                    <DropdownMenu.Item
                      key={item.id}
                      onSelect={() => void ask(item.instruction)}
                    >
                      <Sparkles />{item.name}
                    </DropdownMenu.Item>
                  ))
                ) : (
                  <DropdownMenu.Item disabled>
                    {t("No custom prompts yet")}
                  </DropdownMenu.Item>
                )}
                <DropdownMenu.Separator />
                <DropdownMenu.Item onSelect={() => setPromptsOpen(true)}>
                  <Plus />{t("Manage prompts")}
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
          {recording && (
            <SaveTranscriptDialog
              recordingId={id}
              versionId={recording.transcriptVersionId ?? null}
              title={recording.title}
              disabled={!recording.transcriptText}
            />
          )}
        </div>
        {promptsOpen && (
          <NoteDialog
            title={t("Custom prompts")}
            description={t("Save reusable AI prompt templates for any recording.")}
            onClose={() => { setPromptsOpen(false); setConfirmPromptId(null); setPromptError(""); }}
            busy={promptBusy}
          >
            <div className="space-y-4">
              {promptError && <p className="note-error" role="alert">{promptError}</p>}
              {customPrompts.length > 0 && (
                <ul className="divide-y rounded-md border">
                  {customPrompts.map((item) => (
                    <li key={item.id} className="flex items-start justify-between gap-3 p-2.5 text-sm">
                      <div className="min-w-0 flex-1">
                        <p className="font-medium truncate">{item.name}</p>
                        <p className="text-xs text-muted-foreground line-clamp-2">{item.instruction}</p>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={promptBusy || !recording?.transcriptText || !!aiStage}
                          onClick={() => { setPromptsOpen(false); void ask(item.instruction); }}
                        >
                          {t("Run")}
                        </Button>
                        {confirmPromptId === item.id ? (
                          <>
                            <Button type="button" size="sm" variant="destructive" disabled={promptBusy} onClick={() => void removePrompt(item.id)}>
                              {t("Confirm delete")}
                            </Button>
                            <Button type="button" size="sm" variant="ghost" disabled={promptBusy} onClick={() => setConfirmPromptId(null)}>
                              {t("Cancel")}
                            </Button>
                          </>
                        ) : (
                          <Button type="button" size="sm" variant="ghost" disabled={promptBusy} aria-label={t("Delete")} onClick={() => setConfirmPromptId(item.id)}>
                            <Trash2 />
                          </Button>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void saveNewPrompt();
                }}
              >
                <label>
                  {t("Prompt name")}
                  <input
                    required
                    maxLength={80}
                    value={promptName}
                    onChange={(e) => setPromptName(e.target.value)}
                    placeholder={t("e.g. Executive summary, Client follow-up email")}
                  />
                </label>
                <label>
                  {t("Prompt instruction")}
                  <textarea
                    required
                    rows={4}
                    maxLength={4000}
                    value={promptInstruction}
                    onChange={(e) => setPromptInstruction(e.target.value)}
                    placeholder={t("Describe how the AI should analyze or summarize the recording...")}
                  />
                </label>
                <footer>
                  <Button type="button" variant="ghost" disabled={promptBusy} onClick={() => setPromptsOpen(false)}>
                    {t("Close")}
                  </Button>
                  <Button type="submit" disabled={promptBusy || !promptName.trim() || !promptInstruction.trim()}>
                    {promptBusy ? <Loader2 className="animate-spin" /> : <Plus />}
                    {t("Add prompt")}
                  </Button>
                </footer>
              </form>
            </div>
          </NoteDialog>
        )}
        {notice && (
          <p className="preview-notice" role="status">
            {notice}
          </p>
        )}
      </div>
    </section>
  );
}
