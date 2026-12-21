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
} from "@/components/icons";
import { loadWaveform } from '@/lib/audio-loader';
import { IconButton } from './ui/icon-button';
import { PlaybackSpeedMenu } from './PlaybackSpeedMenu';
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Button } from "./ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";
import { RecordingBookmarks } from "./RecordingBookmarks";
import {
  BOOKMARKS_CHANGED,
  createBookmarkReadGuard,
  notifyBookmarksChanged,
  type RecordingBookmark,
} from "@/lib/bookmarks";
import { SaveTranscriptDialog } from "./NoteDialogs";
import { api, type Recording } from "@/lib/api";
import { apiUrl, authenticatedHeaders, getRuntime } from "@/lib/runtime";
import {
  exportDocument,
  exportOriginalAudio,
  recordingMarkdown,
  safeDocumentName,
} from "@/lib/document-export";
import { formatDuration } from "@/lib/utils";
import { fetchWaveformPeaks } from "@/lib/waveform-peaks";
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
  const [bookmarks, setBookmarks] = useState<RecordingBookmark[]>([]);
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
    const abort = new AbortController();
    // Saving a highlight below reaches this guard through its change event.
    const reads = createBookmarkReadGuard();
    const loadBookmarks = () => {
      const isCurrent = reads.begin();
      fetch(apiUrl(`/recordings/${id}/bookmarks`), {
        headers: authenticatedHeaders(),
        signal: abort.signal,
      })
        .then(async (response) => {
          const data = await response.json();
          if (isCurrent() && response.ok && Array.isArray(data.data)) {
            setBookmarks(data.data);
          }
        })
        .catch(() => {
          // Waveform markers are best-effort; errors surface in the Chapters tab.
        });
    };
    const onChanged = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          recordingId?: string;
          rows?: RecordingBookmark[];
        }>
      ).detail;
      if (detail?.recordingId && detail.recordingId !== id) return;
      if (Array.isArray(detail?.rows)) {
        reads.invalidate();
        setBookmarks(detail.rows);
      } else loadBookmarks();
    };
    setBookmarks([]);
    loadBookmarks();
    window.addEventListener(BOOKMARKS_CHANGED, onChanged);
    return () => {
      abort.abort();
      window.removeEventListener(BOOKMARKS_CHANGED, onChanged);
    };
  }, [id, metadataRefresh]);
  useEffect(() => {
    if (!container.current) return;
    let disposed = false,
      objectUrl = "";
    const abort = new AbortController();
    let player: WaveSurfer | undefined;
    const host = container.current;
    // Optional and time-limited: a slow /peaks must not hold back the audio.
    const fetchPeaks = fetchWaveformPeaks(apiUrl(`/recordings/${id}/peaks`), {
      headers: authenticatedHeaders(),
      signal: abort.signal,
    });

    const blobPromise = api.getAudioBlob(id, abort.signal);
    blobPromise.catch(() => {});

    void Promise.all([import("wavesurfer.js"), fetchPeaks])
      .then(async ([{ default: Wave }, peaksData]) => {
        if (disposed) return;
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
          ...(peaksData ? { peaks: [peaksData.peaks], duration: peaksData.duration } : {}),
        });
        wave.current = player;
        if (peaksData?.duration) {
          setDuration(peaksData.duration);
        }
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
        const blob = await blobPromise;
        if (disposed) return;
        objectUrl = URL.createObjectURL(blob);
        audioUrl.current = objectUrl;
        await loadWaveform(
          player,
          blob,
          abort.signal,
          peaksData
            ? { peaks: peaksData.peaks, duration: peaksData.duration }
            : undefined,
        );
        if (!disposed) {
          setDuration(player.getDuration() || peaksData?.duration || 0);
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
  const seek = (seconds: number, autoplay = false) => {
    const maxDuration = duration || recording?.duration || 0;
    const target = Math.max(0, maxDuration > 0 ? Math.min(maxDuration, seconds) : seconds);
    wave.current?.setTime(target);
    setTime(target);
    if (autoplay && wave.current) {
      void wave.current
        .play()
        .catch(() => setError(t("Playback could not start.")));
    }
  };
  const ask = (prompt: string) =>
    navigate(`/ai?${new URLSearchParams({ recording: id, question: prompt })}`);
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
      const data = await response.json();
      if (!response.ok) throw new Error(t("Could not save highlight."));
      if (Array.isArray(data.data)) {
        setBookmarks(data.data);
        notifyBookmarksChanged(id, data.data);
      } else {
        notifyBookmarksChanged(id);
      }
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
          <div className="preview-wave-stage">
            <div ref={container} />
            {(duration || recording?.duration || 0) > 0 && bookmarks.length > 0 && (
              <div className="preview-wave-markers" aria-label={t("Recording markers")}>
                {bookmarks.map((marker) => {
                  const total = duration || recording?.duration || 0;
                  const pct = Math.min(100, Math.max(0, (marker.seconds / total) * 100));
                  const isPlaud =
                    marker.source === "plaud" ||
                    marker.label.startsWith("Plaud · ") ||
                    /^Plaud Highlight #\d+$/.test(marker.label);
                  return (
                    <Tooltip key={marker.id}>
                      <TooltipTrigger asChild>
                        <button
                          type="button"
                          className={`wave-marker${isPlaud ? " is-plaud" : ""}`}
                          style={{ left: `${pct}%` }}
                          aria-label={t("Jump to {time}: {label}", {
                            time: formatDuration(marker.seconds),
                            label: marker.label,
                          })}
                          onClick={(e) => {
                            e.stopPropagation();
                            seek(marker.seconds, true);
                          }}
                        >
                          <span className="wave-marker-head" />
                          <span className="wave-marker-line" />
                        </button>
                      </TooltipTrigger>
                      <TooltipContent side="top" sideOffset={8} className="wave-marker-tooltip">
                        <span className="wave-marker-tooltip-time">
                          {formatDuration(marker.seconds)}
                        </span>
                        <span className="wave-marker-tooltip-label">{marker.label}</span>
                      </TooltipContent>
                    </Tooltip>
                  );
                })}
              </div>
            )}
          </div>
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
          <div className="markdown-document">
            {recording?.summary ? (
              <ReactMarkdown remarkPlugins={[remarkGfm]}>
                {recording.summary}
              </ReactMarkdown>
            ) : (
              <div className="preview-empty">
                <AlignLeft />
                <p>{t("No saved summary yet.")}</p>
                <Button
                  disabled={!recording?.transcriptText}
                  onClick={() =>
                    ask(t("Summarize this recording with source citations."))
                  }
                >
                  <AlignLeft />{t("Summarize recording")}
                </Button>
              </div>
            )}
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
          <RecordingBookmarks
            recordingId={id}
            currentTime={time}
            seek={(seconds) => seek(seconds, true)}
          />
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
            disabled={!question.trim() || !recording?.transcriptText}
          >
            <ArrowUp />
          </button>
        </form>
        <div className="preview-ai-actions">
          <button
            disabled={!recording?.transcriptText}
            onClick={() => ask(t("Summarize this meeting with source citations."))}
          >
            <AlignLeft />{t("Summary")}
          </button>
          <button
            disabled={!recording?.transcriptText}
            onClick={() =>
              ask(
                t("Extract explicitly mentioned action items with source citations."),
              )
            }
          >
            <ListChecks />{t("Action items")}
          </button>
          {recording && (
            <SaveTranscriptDialog
              recordingId={id}
              versionId={recording.transcriptVersionId ?? null}
              title={recording.title}
              disabled={!recording.transcriptText}
            />
          )}
        </div>
        {notice && (
          <p className="preview-notice" role="status">
            {notice}
          </p>
        )}
      </div>
    </section>
  );
}
