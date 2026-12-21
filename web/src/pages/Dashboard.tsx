import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import {
  Link,
  useLocation,
  useNavigate,
  useSearchParams,
} from "react-router-dom";
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Bluetooth,
  Columns3,
  FileAudio,
  Folder,
  LayoutGrid,
  List,
  Loader2,
  Mic,
  MoreHorizontal,
  Play,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Star,
  Trash2,
  Upload,
  X,
  MessageSquare,
  Pencil,
  ChevronDown,
  Check,
  Tags,
} from "@/components/icons";
import * as Dialog from "@radix-ui/react-dialog";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import * as ContextMenu from "@radix-ui/react-context-menu";
import { PlaudImportDialog } from "@/components/PlaudImportDialog";
import { RecordingPreview } from "@/components/RecordingPreview";
import { WorkspaceTiles } from "@/components/WorkspaceTiles";
import { RecordingTagsDialog } from "@/components/RecordingTagsDialog";
import { ResizeHandle } from "@/components/ResizeHandle";
import { useResizableWidth } from "@/hooks/useResizableWidth";
import { Button } from "@/components/ui/button";
import { api, type Recording } from "@/lib/api";
import { formatDuration } from "@/lib/utils";
import { applySavedRenames, type SavedRename } from "@/lib/pending-renames";
import { formatDate, t, tn } from "@/i18n";
import { BatchTranscribe } from '@/components/BatchTranscribe'
import { COLLECTIONS_EVENT, CollectionContextSubmenu, CollectionDropdownSubmenu, CollectionNameDialog } from '@/components/RecordingCollections'
import { knowledgeApi, type RecordingCollection } from '@/lib/knowledge'

type SortColumn = "title" | "collection" | "tags" | "date" | "duration";
type SortDir = "asc" | "desc";
type OptionalColumnId = "collection" | "tags" | "date" | "duration";
type VisibleColumns = Record<OptionalColumnId, boolean>;

const COLUMNS_STORAGE_KEY = "openplod.recordings.columns";
const COLUMN_WIDTHS_STORAGE_KEY = "openplod.recordings.columnWidths";
const SORT_STORAGE_KEY = "openplod.recordings.sort";
const DEFAULT_COLUMNS: VisibleColumns = {
  collection: true,
  tags: true,
  date: true,
  duration: true,
};
type ColumnWidths = Record<OptionalColumnId, number>;
const COLUMN_WIDTH_BOUNDS: Record<OptionalColumnId, { default: number; min: number; max: number }> = {
  collection: { default: 36, min: 28, max: 96 },
  tags: { default: 120, min: 64, max: 320 },
  date: { default: 146, min: 92, max: 240 },
  duration: { default: 66, min: 48, max: 140 },
};
const DEFAULT_COLUMN_WIDTHS: ColumnWidths = {
  collection: COLUMN_WIDTH_BOUNDS.collection.default,
  tags: COLUMN_WIDTH_BOUNDS.tags.default,
  date: COLUMN_WIDTH_BOUNDS.date.default,
  duration: COLUMN_WIDTH_BOUNDS.duration.default,
};

function clampColumnWidth(col: OptionalColumnId, value: number): number {
  const { min, max } = COLUMN_WIDTH_BOUNDS[col];
  return Math.round(Math.min(max, Math.max(min, value)));
}

function loadColumnWidths(): ColumnWidths {
  try {
    const raw = localStorage.getItem(COLUMN_WIDTHS_STORAGE_KEY);
    if (!raw) return DEFAULT_COLUMN_WIDTHS;
    const parsed = JSON.parse(raw) as Partial<ColumnWidths>;
    return {
      collection: typeof parsed.collection === "number" ? clampColumnWidth("collection", parsed.collection) : DEFAULT_COLUMN_WIDTHS.collection,
      tags: typeof parsed.tags === "number" ? clampColumnWidth("tags", parsed.tags) : DEFAULT_COLUMN_WIDTHS.tags,
      date: typeof parsed.date === "number" ? clampColumnWidth("date", parsed.date) : DEFAULT_COLUMN_WIDTHS.date,
      duration: typeof parsed.duration === "number" ? clampColumnWidth("duration", parsed.duration) : DEFAULT_COLUMN_WIDTHS.duration,
    };
  } catch {
    return DEFAULT_COLUMN_WIDTHS;
  }
}

function loadVisibleColumns(): VisibleColumns {
  try {
    const raw = localStorage.getItem(COLUMNS_STORAGE_KEY);
    if (!raw) return DEFAULT_COLUMNS;
    const parsed = JSON.parse(raw) as Partial<VisibleColumns>;
    return {
      collection: typeof parsed.collection === "boolean" ? parsed.collection : true,
      tags: typeof parsed.tags === "boolean" ? parsed.tags : true,
      date: typeof parsed.date === "boolean" ? parsed.date : true,
      duration: typeof parsed.duration === "boolean" ? parsed.duration : true,
    };
  } catch {
    return DEFAULT_COLUMNS;
  }
}

function loadSortState(): { column: SortColumn; dir: SortDir } {
  try {
    const raw = localStorage.getItem(SORT_STORAGE_KEY);
    if (!raw) return { column: "date", dir: "desc" };
    const parsed = JSON.parse(raw) as { column?: string; dir?: string };
    const validCols: SortColumn[] = ["title", "collection", "tags", "date", "duration"];
    const column = validCols.includes(parsed.column as SortColumn)
      ? (parsed.column as SortColumn)
      : "date";
    const dir: SortDir = parsed.dir === "asc" ? "asc" : "desc";
    return { column, dir };
  } catch {
    return { column: "date", dir: "desc" };
  }
}

export function Dashboard() {
  const [recordings, setRecordings] = useState<Recording[]>([]),
    [loading, setLoading] = useState(true),
    [error, setError] = useState("");
  const [view, setView] = useState<"grid" | "list">("list"),
    [sortState, setSortState] = useState<{ column: SortColumn; dir: SortDir }>(loadSortState),
    [visibleColumns, setVisibleColumns] = useState<VisibleColumns>(loadVisibleColumns),
    [columnWidths, setColumnWidths] = useState<ColumnWidths>(loadColumnWidths),
    [resizingCol, setResizingCol] = useState<OptionalColumnId | null>(null),
    [dragGhost, setDragGhost] = useState<{ title: string; x: number; y: number; targetName: string | null } | null>(null),
    [status, setStatus] = useState("all");
  const suppressRowClickRef = useRef(false);
  const startRecordingDrag = (event: React.PointerEvent, row: Recording) => {
    if (event.button !== 0 || retention !== "active" || renamingId) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest("input, select, .studio-row-actions")) return;
    const startX = event.clientX;
    const startY = event.clientY;
    let active = false;
    let hoveredEl: HTMLElement | null = null;
    let hoveredCollectionId: string | null = null;

    const clearHover = () => {
      if (hoveredEl) {
        hoveredEl.classList.remove("is-drop-target");
        hoveredEl = null;
      }
      hoveredCollectionId = null;
    };

    const onMove = (e: PointerEvent) => {
      if (!active) {
        if (Math.hypot(e.clientX - startX, e.clientY - startY) < 8) return;
        active = true;
        document.body.classList.add("is-dragging-recording");
      }
      e.preventDefault();
      const under = document.elementsFromPoint(e.clientX, e.clientY);
      const collectionEl = under.find(
        (el): el is HTMLElement => el instanceof HTMLElement && Boolean(el.dataset.sidebarCollectionId),
      ) ?? null;
      if (collectionEl !== hoveredEl) {
        clearHover();
        if (collectionEl) {
          collectionEl.classList.add("is-drop-target");
          hoveredEl = collectionEl;
          hoveredCollectionId = collectionEl.dataset.sidebarCollectionId ?? null;
        }
      }
      const targetName = hoveredCollectionId
        ? collections.find((c) => c.id === hoveredCollectionId)?.name ?? null
        : null;
      setDragGhost({ title: row.title, x: e.clientX, y: e.clientY, targetName });
    };

    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      const droppedCollectionId = hoveredCollectionId;
      clearHover();
      document.body.classList.remove("is-dragging-recording");
      setDragGhost(null);
      if (active) {
        suppressRowClickRef.current = true;
        window.setTimeout(() => {
          suppressRowClickRef.current = false;
        }, 0);
        if (droppedCollectionId) {
          const targetCol = collections.find((c) => c.id === droppedCollectionId);
          if (targetCol && !(row.collectionIds ?? []).includes(targetCol.id)) {
            void toggleCollection(row, targetCol, true);
          }
        }
      }
    };

    window.addEventListener("pointermove", onMove, { passive: false });
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };
  const startColumnResize = (event: React.PointerEvent, col: OptionalColumnId) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const startWidth = columnWidths[col];
    setResizingCol(col);
    document.body.classList.add("is-resizing-columns");
    let latest = startWidth;
    const onMove = (e: PointerEvent) => {
      const next = clampColumnWidth(col, startWidth - (e.clientX - startX));
      latest = next;
      setColumnWidths((prev) => (prev[col] === next ? prev : { ...prev, [col]: next }));
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      document.body.classList.remove("is-resizing-columns");
      setResizingCol(null);
      setColumnWidths((prev) => {
        const next = { ...prev, [col]: latest };
        try {
          localStorage.setItem(COLUMN_WIDTHS_STORAGE_KEY, JSON.stringify(next));
        } catch {
          /* ignore unavailable storage */
        }
        return next;
      });
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };
  const resetColumnWidth = (col: OptionalColumnId) => {
    setColumnWidths((prev) => {
      const next = { ...prev, [col]: COLUMN_WIDTH_BOUNDS[col].default };
      try {
        localStorage.setItem(COLUMN_WIDTHS_STORAGE_KEY, JSON.stringify(next));
      } catch {
        /* ignore unavailable storage */
      }
      return next;
    });
  };
  const updateSort = (column: SortColumn, dir?: SortDir) => {
    setSortState((prev) => {
      const nextDir: SortDir =
        dir ??
        (prev.column === column
          ? prev.dir === "asc"
            ? "desc"
            : "asc"
          : column === "title" || column === "tags"
            ? "asc"
            : "desc");
      const next = { column, dir: nextDir };
      try {
        localStorage.setItem(SORT_STORAGE_KEY, JSON.stringify(next));
      } catch {
        /* ignore unavailable storage */
      }
      return next;
    });
  };
  const toggleColumn = (column: OptionalColumnId) => {
    setVisibleColumns((prev) => {
      const next = { ...prev, [column]: !prev[column] };
      try {
        localStorage.setItem(COLUMNS_STORAGE_KEY, JSON.stringify(next));
      } catch {
        /* ignore unavailable storage */
      }
      return next;
    });
  };
  const sortSelectValue =
    sortState.column === "date" && sortState.dir === "desc"
      ? "newest"
      : sortState.column === "date" && sortState.dir === "asc"
        ? "oldest"
        : sortState.column === "title" && sortState.dir === "asc"
          ? "title"
          : `${sortState.column}:${sortState.dir}`;
  const [source, setSource] = useState("all"),
    [filtersOpen, setFiltersOpen] = useState(false),
    [query, setQuery] = useState(""),
    [more, setMore] = useState(false),
    [selected, setSelected] = useState("");
  const [params] = useSearchParams(),
    navigate = useNavigate(),
    location = useLocation();
  const retention = params.get("view") === "trash" ? "trash" : "active";
  const starred = params.get("view") === "starred";
  const collectionParam = params.get("collection");
  const collectionId = retention === "active" && collectionParam && /^[0-9a-f-]{36}$/i.test(collectionParam) ? collectionParam : null;
  const [collections, setCollections] = useState<RecordingCollection[]>([]);
  const [naming, setNaming] = useState<{ mode: "create"; recordingId?: string } | { mode: "rename"; collection: RecordingCollection } | null>(null);
  const activeCollection = collections.find((row) => row.id === collectionId) ?? null;
  const loadCollections = useCallback(async () => {
    try { setCollections(await knowledgeApi.collections()); } catch { /* The library still works without collections. */ }
  }, []);
  useEffect(() => {
    void loadCollections();
    window.addEventListener(COLLECTIONS_EVENT, loadCollections);
    return () => window.removeEventListener(COLLECTIONS_EVENT, loadCollections);
  }, [loadCollections]);
  const collectionsChanged = () => window.dispatchEvent(new Event(COLLECTIONS_EVENT));
  const revision = useRef(0);
  const savedRenames = useRef(new Map<string, SavedRename>());
  const [tagRecording, setTagRecording] = useState<Recording | null>(null);
  const [tagRefresh, setTagRefresh] = useState(0);
  const tagEditorOpen = useRef(false);
  const tagReturnFocus = useRef<HTMLElement | null>(null);
  const previewPane = useResizableWidth("recordings-preview", 430, 280, 760);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [renamingBusy, setRenamingBusy] = useState(false);
  const renameCancelled = useRef(false);
  const startRename = (row: Recording) => {
    if (retention !== "active") return;
    renameCancelled.current = false;
    setRenamingId(row.id);
    setRenameDraft(row.title);
  };
  const cancelRename = () => {
    renameCancelled.current = true;
    setRenamingId(null);
    setRenameDraft("");
  };
  const commitRename = async (row: Recording) => {
    if (renameCancelled.current || renamingBusy || renamingId !== row.id) return;
    const trimmed = renameDraft.trim();
    if (!trimmed || trimmed === row.title) {
      setRenamingId(null);
      return;
    }
    setRenamingBusy(true);
    setError("");
    try {
      const updated = await api.updateRecording(row.id, {
        title: trimmed,
        revision: row.revision,
      });
      // A list read that started before the PATCH finished still carries the
      // old title and revision. It is not dropped, because it may be the read
      // for a filter the user just switched to; its rows are corrected instead.
      savedRenames.current.set(row.id, { title: updated.title, revision: updated.revision });
      setRecordings((current) =>
        current.map((item) =>
          // Only what a rename changes. The PATCH response carries no
          // transcript, so spreading it would mark a transcribed row as
          // untranscribed and drop its text and summary.
          item.id === row.id ? { ...item, title: updated.title, revision: updated.revision } : item,
        ),
      );
      setTagRefresh((value) => value + 1);
      setRenamingId(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : t("Could not rename recording."));
    } finally {
      setRenamingBusy(false);
    }
  };
  const editTags = (row: Recording) => {
    tagReturnFocus.current = document.getElementById(`recording-open-${row.id}`);
    tagEditorOpen.current = true;
    setTagRecording(row);
  };
  const closeTags = () => {
    tagEditorOpen.current = false;
    setTagRecording(null);
    requestAnimationFrame(() => tagReturnFocus.current?.focus());
  };
  const [wide, setWide] = useState(
    () => window.matchMedia("(min-width: 1101px)").matches,
  );
  useEffect(() => {
    const media = window.matchMedia("(min-width: 1101px)");
    const update = () => setWide(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  const invalidate = useCallback(() => {
    revision.current++;
  }, []);
  const load = useCallback(async () => {
    const ticket = ++revision.current;
    setLoading(true);
    setError("");
    try {
      const rows = await api.getRecordings({ retention, limit: "100", ...(collectionId ? { collection: collectionId } : {}) });
      if (ticket === revision.current) {
        setRecordings(applySavedRenames(rows, savedRenames.current));
        setMore(rows.length === 100);
      }
    } catch (e) {
      if (ticket === revision.current) setError((e as Error).message);
    } finally {
      if (ticket === revision.current) setLoading(false);
    }
  }, [retention, collectionId]);
  useEffect(() => {
    void load();
    window.addEventListener("plaud:sync-complete", load);
    return () => {
      invalidate();
      window.removeEventListener("plaud:sync-complete", load);
    };
  }, [load, invalidate]);
  const collectionNamesById = useMemo(
    () => new Map(collections.map((c) => [c.id, c.name])),
    [collections],
  );
  const rowTagLabel = (row: Recording) => {
    const custom = row.tags.filter((tag) => tag !== "Starred");
    if (custom.length) return custom[0];
    return row.sourceProvider === "plaud"
      ? "Plaud"
      : row.recordingType === "other"
        ? t("Imported")
        : row.recordingType;
  };
  const gridTemplateColumns = useMemo(() => {
    const tracks = ["minmax(120px, 1fr)"];
    if (visibleColumns.collection) tracks.push(`${columnWidths.collection}px`);
    if (visibleColumns.tags) tracks.push(`${columnWidths.tags}px`);
    if (visibleColumns.date) tracks.push(`${columnWidths.date}px`);
    if (visibleColumns.duration) tracks.push(`${columnWidths.duration}px`);
    tracks.push("27px");
    return tracks.join(" ");
  }, [visibleColumns, columnWidths]);
  const search = useDeferredValue(query.toLocaleLowerCase());
  const filtered = useMemo(
    () =>
      recordings
        .filter((row) => {
          if (
            (starred || source === "starred") &&
            !row.tags.includes("Starred")
          )
            return false;
          if (source === "plaud" && row.sourceProvider !== "plaud")
            return false;
          if (
            source === "voice" &&
            !["opennotes", "mobile", "microphone"].includes(
              row.sourceProvider || "",
            )
          )
            return false;
          if (
            source === "imported" &&
            ["plaud", "opennotes", "mobile", "microphone"].includes(
              row.sourceProvider || "",
            )
          )
            return false;
          return (
            (status === "all" || row.status === status) &&
            (!search ||
              `${row.title} ${row.tags.join(" ")}`
                .toLocaleLowerCase()
                .includes(search))
          );
        })
        .sort((a, b) => {
          const factor = sortState.dir === "asc" ? 1 : -1;
          switch (sortState.column) {
            case "title":
              return factor * a.title.localeCompare(b.title);
            case "collection": {
              const aCount = a.collectionIds?.length ?? 0;
              const bCount = b.collectionIds?.length ?? 0;
              const aHas = aCount > 0 ? 1 : 0;
              const bHas = bCount > 0 ? 1 : 0;
              if (aHas !== bHas) return factor * (aHas - bHas);
              if (aCount !== bCount) return factor * (aCount - bCount);
              return Date.parse(b.recordedAt) - Date.parse(a.recordedAt);
            }
            case "tags": {
              const cmp = rowTagLabel(a).localeCompare(rowTagLabel(b));
              return cmp !== 0
                ? factor * cmp
                : Date.parse(b.recordedAt) - Date.parse(a.recordedAt);
            }
            case "duration":
              return factor * ((a.duration || 0) - (b.duration || 0));
            case "date":
            default:
              return factor * (Date.parse(a.recordedAt) - Date.parse(b.recordedAt));
          }
        }),
    [recordings, source, starred, status, search, sortState],
  );
  const activeId =
    filtered.find((row) => row.id === selected)?.id || filtered[0]?.id;
  const choose = (id: string) => {
    setSelected(id);
    if (window.matchMedia("(max-width: 1100px)").matches)
      navigate(`/recording/${id}`);
  };
  const moreRows = async () => {
    const ticket = revision.current;
    setLoading(true);
    try {
      const rows = await api.getRecordings({
        retention,
        limit: "100",
        offset: String(recordings.length),
        ...(collectionId ? { collection: collectionId } : {}),
      });
      if (ticket === revision.current) {
        const fresh = applySavedRenames(rows, savedRenames.current);
        setRecordings((current) => [...current, ...fresh]);
        setMore(rows.length === 100);
      }
    } catch (e) {
      if (ticket === revision.current) setError((e as Error).message);
    } finally {
      if (ticket === revision.current) setLoading(false);
    }
  };
  const trash = async (row: Recording) => {
    try {
      await api.trashRecording(row.id);
      setRecordings((current) => current.filter((item) => item.id !== row.id));
      if (selected === row.id) setSelected("");
      window.dispatchEvent(new Event("plaud:sync-complete"));
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const restore = async (id: string) => {
    try {
      await api.restoreRecording(id);
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const purge = async (id: string) => {
    if (
      !window.confirm(
        t("Permanently delete this recording and its audio? This cannot be undone."),
      )
    )
      return;
    try {
      await api.purgeRecording(id);
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  /** Add to or remove from a collection; a stale revision reloads the collections and says so. */
  const toggleCollection = async (row: Recording, collection: RecordingCollection, member: boolean) => {
    setError("");
    try {
      if (member) await knowledgeApi.addToCollection(collection.id, [row.id], collection.revision);
      else await knowledgeApi.removeFromCollection(collection.id, [row.id], collection.revision);
      setRecordings((current) => current
        .map((item) => item.id === row.id ? { ...item, collectionIds: member ? [...new Set([...(item.collectionIds ?? []), collection.id])] : (item.collectionIds ?? []).filter((id) => id !== collection.id) } : item)
        .filter((item) => !(collectionId === collection.id && !member && item.id === row.id)));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      collectionsChanged();
    }
  };
  const deleteCollection = async (collection: RecordingCollection) => {
    if (!window.confirm(t('Delete the collection "{name}"? Its recordings are kept.', { name: collection.name }))) return;
    try {
      await knowledgeApi.deleteCollection(collection.id, collection.revision);
      collectionsChanged();
      navigate("/recordings");
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const collectionMenu = (row: Recording) => ({
    collections,
    memberOf: row.collectionIds ?? [],
    onToggle: (collection: RecordingCollection, member: boolean) => void toggleCollection(row, collection, member),
    onCreate: () => setNaming({ mode: "create", recordingId: row.id }),
  });
  const filters = [
    { id: "all", label: t("All"), icon: FileAudio },
    { id: "voice", label: t("Voice"), icon: Mic },
    { id: "plaud", label: "Plaud", icon: Bluetooth },
    { id: "imported", label: t("Imported"), icon: Upload },
    { id: "starred", label: t("Starred"), icon: Star },
  ];
  return (
    <div className="studio-page">
      {location.pathname === "/" && retention === "active" && !starred && (
        <WorkspaceTiles />
      )}
      <div
        className={`studio-columns ${retention === "trash" ? "trash-layout" : ""}`}
        style={{ "--studio-preview-width": `${previewPane.width}px` } as CSSProperties}
      >
        <section className="studio-library" aria-label={t("Recording library")}>
          <header className="studio-library-heading">
            <div>
              <h1>
                {retention === "trash"
                  ? t("Trash")
                  : starred
                    ? t("Starred")
                    : collectionId
                      ? activeCollection?.name ?? t("Collection")
                      : t("Recordings")}
              </h1>
              <p>
                {loading && !recordings.length
                  ? t("Loading recordings...")
                  : more
                    ? tn(filtered.length, "{count}+ recording", "{count}+ recordings")
                    : tn(filtered.length, "{count} recording", "{count} recordings")}
              </p>
            </div>
            {collectionId && activeCollection ? (
              <div className="studio-collection-tools">
                <Button variant="outline" size="sm" onClick={() => setNaming({ mode: "rename", collection: activeCollection })}><Pencil />{t("Rename")}</Button>
                <Button variant="ghost" size="sm" onClick={() => void deleteCollection(activeCollection)}><Trash2 />{t("Delete collection")}</Button>
              </div>
            ) : (
              <PlaudImportDialog />
            )}
          </header>
          {retention === "active" && (
            <BatchTranscribe recordings={recordings} onFinished={() => void load()} />
          )}
          <div className="studio-library-toolbar">
            <div
              className="studio-source-tabs"
              role="tablist"
              aria-label={t("Recording source")}
            >
              {filters.map(({ id, label, icon: Icon }, index) => (
                <button
                  key={id}
                  id={`source-tab-${id}`}
                  role="tab"
                  aria-label={label}
                  title={label}
                  aria-selected={source === id}
                  tabIndex={source === id ? 0 : -1}
                  onClick={() => setSource(id)}
                  onKeyDown={event => {
                    const next = event.key === 'ArrowRight' ? (index + 1) % filters.length : event.key === 'ArrowLeft' ? (index + filters.length - 1) % filters.length : event.key === 'Home' ? 0 : event.key === 'End' ? filters.length - 1 : null
                    if (next === null) return
                    event.preventDefault(); setSource(filters[next].id); document.getElementById(`source-tab-${filters[next].id}`)?.focus()
                  }}
                >
                  <Icon />
                  <span>{label}</span>
                </button>
              ))}
            </div>
            <div className="studio-sort-tools">
              <button
                className="studio-control"
                onClick={() => setFiltersOpen(true)}
                title={t("Filter recordings")}
              >
                <SlidersHorizontal />
                <span>{t("Filters")}</span>
              </button>
              <select
                aria-label={t("Sort recordings")}
                value={sortSelectValue}
                onChange={(e) => {
                  const val = e.target.value;
                  if (val === "newest") updateSort("date", "desc");
                  else if (val === "oldest") updateSort("date", "asc");
                  else if (val === "title") updateSort("title", "asc");
                  else if (val === "collection:desc") updateSort("collection", "desc");
                  else if (val === "duration:desc") updateSort("duration", "desc");
                }}
              >
                <option value="newest">{t("Newest first")}</option>
                <option value="oldest">{t("Oldest first")}</option>
                <option value="title">{t("Title A-Z")}</option>
                <option value="collection:desc">{t("In collection first")}</option>
                <option value="duration:desc">{t("Longest first")}</option>
                {!["newest", "oldest", "title", "collection:desc", "duration:desc"].includes(sortSelectValue) && (
                  <option value={sortSelectValue}>{t("Custom sort")}</option>
                )}
              </select>
              {view === "list" && (
                <DropdownMenu.Root>
                  <DropdownMenu.Trigger asChild>
                    <button
                      type="button"
                      className="studio-control"
                      title={t("Show or hide columns")}
                      aria-label={t("Columns")}
                    >
                      <Columns3 />
                      <span>{t("Columns")}</span>
                    </button>
                  </DropdownMenu.Trigger>
                  <DropdownMenu.Portal>
                    <DropdownMenu.Content className="action-menu" align="end" sideOffset={6}>
                      {(
                        [
                          ["collection", t("Collection")],
                          ["tags", t("Tags")],
                          ["date", t("Date")],
                          ["duration", t("Duration")],
                        ] as const
                      ).map(([colId, colLabel]) => (
                        <DropdownMenu.CheckboxItem
                          key={colId}
                          checked={visibleColumns[colId]}
                          onSelect={(e) => e.preventDefault()}
                          onCheckedChange={() => toggleColumn(colId)}
                        >
                          <span className="menu-check-slot">
                            {visibleColumns[colId] ? <Check /> : null}
                          </span>
                          {colLabel}
                        </DropdownMenu.CheckboxItem>
                      ))}
                    </DropdownMenu.Content>
                  </DropdownMenu.Portal>
                </DropdownMenu.Root>
              )}
              <div className="studio-view-toggle">
                <button
                  aria-label={t("List view")}
                  aria-pressed={view === "list"}
                  onClick={() => setView("list")}
                >
                  <List />
                </button>
                <button
                  aria-label={t("Grid view")}
                  aria-pressed={view === "grid"}
                  onClick={() => setView("grid")}
                >
                  <LayoutGrid />
                </button>
              </div>
            </div>
          </div>
          {error && (
            <div className="studio-error" role="alert">
              <AlertCircle />
              <p>{error}</p>
              <Button variant="ghost" onClick={() => void load()}>
                <RefreshCw />
                {t("Retry")}
              </Button>
            </div>
          )}
          {loading && !recordings.length ? (
            <div className="preview-empty">
              <Loader2 className="animate-spin" />
            </div>
          ) : !filtered.length && !error ? (
            <div className="studio-empty">
              <FileAudio />
              <h2>
                {search || source !== "all" || status !== "all"
                  ? t("No matching recordings")
                  : retention === "trash"
                    ? t("Trash is empty")
                    : collectionId
                      ? t("No recordings in this collection")
                      : t("No recordings yet")}
              </h2>
              {retention === "trash" ? (
                <p>{t("Deleted recordings remain recoverable for 30 days.")}</p>
              ) : collectionId ? (
                <p>{t("Right-click a recording, or use its actions menu, and choose Add to collection.")}</p>
              ) : (
                <Button asChild variant="outline">
                  <Link to="/record">
                    <Mic />
                    {t("New recording")}
                  </Link>
                </Button>
              )}
            </div>
          ) : (
            <div
              className={`studio-recordings ${view === "grid" ? "studio-grid" : ""}`}
              style={
                view === "list"
                  ? ({ "--studio-row-columns": gridTemplateColumns } as CSSProperties)
                  : undefined
              }
            >
              {view === "list" && (
                <div className="studio-table-head" role="row">
                  <button
                    type="button"
                    className={`studio-col-sort ${sortState.column === "title" ? "is-active" : ""}`}
                    onClick={() => updateSort("title")}
                  >
                    <span>{t("Title")}</span>
                    {sortState.column === "title" &&
                      (sortState.dir === "asc" ? <ArrowUp /> : <ArrowDown />)}
                  </button>
                  {visibleColumns.collection && (
                    <div className="studio-col-cell">
                      <span
                        className={`studio-col-resizer ${resizingCol === "collection" ? "is-active" : ""}`}
                        role="separator"
                        aria-orientation="vertical"
                        aria-label={t("Resize column")}
                        title={t("Drag to resize column, double-click to reset")}
                        onPointerDown={(e) => startColumnResize(e, "collection")}
                        onDoubleClick={() => resetColumnWidth("collection")}
                      />
                      <button
                        type="button"
                        className={`studio-col-sort is-center ${sortState.column === "collection" ? "is-active" : ""}`}
                        onClick={() => updateSort("collection")}
                        title={t("Collection")}
                        aria-label={t("Sort by collection")}
                      >
                        <Folder />
                        {sortState.column === "collection" &&
                          (sortState.dir === "asc" ? <ArrowUp /> : <ArrowDown />)}
                      </button>
                    </div>
                  )}
                  {visibleColumns.tags && (
                    <div className="studio-col-cell">
                      <span
                        className={`studio-col-resizer ${resizingCol === "tags" ? "is-active" : ""}`}
                        role="separator"
                        aria-orientation="vertical"
                        aria-label={t("Resize column")}
                        title={t("Drag to resize column, double-click to reset")}
                        onPointerDown={(e) => startColumnResize(e, "tags")}
                        onDoubleClick={() => resetColumnWidth("tags")}
                      />
                      <button
                        type="button"
                        className={`studio-col-sort ${sortState.column === "tags" ? "is-active" : ""}`}
                        onClick={() => updateSort("tags")}
                      >
                        <span>{t("Tags")}</span>
                        {sortState.column === "tags" &&
                          (sortState.dir === "asc" ? <ArrowUp /> : <ArrowDown />)}
                      </button>
                    </div>
                  )}
                  {visibleColumns.date && (
                    <div className="studio-col-cell">
                      <span
                        className={`studio-col-resizer ${resizingCol === "date" ? "is-active" : ""}`}
                        role="separator"
                        aria-orientation="vertical"
                        aria-label={t("Resize column")}
                        title={t("Drag to resize column, double-click to reset")}
                        onPointerDown={(e) => startColumnResize(e, "date")}
                        onDoubleClick={() => resetColumnWidth("date")}
                      />
                      <button
                        type="button"
                        className={`studio-col-sort ${sortState.column === "date" ? "is-active" : ""}`}
                        onClick={() => updateSort("date")}
                      >
                        <span>{t("Date")}</span>
                        {sortState.column === "date" &&
                          (sortState.dir === "asc" ? <ArrowUp /> : <ArrowDown />)}
                      </button>
                    </div>
                  )}
                  {visibleColumns.duration && (
                    <div className="studio-col-cell">
                      <span
                        className={`studio-col-resizer ${resizingCol === "duration" ? "is-active" : ""}`}
                        role="separator"
                        aria-orientation="vertical"
                        aria-label={t("Resize column")}
                        title={t("Drag to resize column, double-click to reset")}
                        onPointerDown={(e) => startColumnResize(e, "duration")}
                        onDoubleClick={() => resetColumnWidth("duration")}
                      />
                      <button
                        type="button"
                        className={`studio-col-sort is-right ${sortState.column === "duration" ? "is-active" : ""}`}
                        onClick={() => updateSort("duration")}
                      >
                        <span>{t("Duration")}</span>
                        {sortState.column === "duration" &&
                          (sortState.dir === "asc" ? <ArrowUp /> : <ArrowDown />)}
                      </button>
                    </div>
                  )}
                  <span aria-hidden="true" />
                </div>
              )}
              {filtered.map((row) => {
                const assignedNames = (row.collectionIds ?? [])
                  .map((cid) => collectionNamesById.get(cid))
                  .filter((name): name is string => Boolean(name));
                const inCollection = (row.collectionIds?.length ?? 0) > 0;
                return (
                <ContextMenu.Root key={row.id}>
                <ContextMenu.Trigger asChild disabled={retention === "trash"}>
                <article
                  data-recording-id={row.id}
                  onPointerDown={(e) => startRecordingDrag(e, row)}
                  className={`studio-recording ${activeId === row.id && retention === "active" ? "selected" : ""}`}
                >
                  {renamingId === row.id ? (
                    <div className="studio-row-main studio-row-renaming">
                      <span className="studio-source-icon">
                        {row.sourceProvider === "plaud" ? (
                          <FileAudio />
                        ) : ["opennotes", "mobile", "microphone"].includes(
                            row.sourceProvider || "",
                          ) ? (
                          <Mic />
                        ) : (
                          <Play />
                        )}
                      </span>
                      <input
                        className="studio-rename-input"
                        autoFocus
                        value={renameDraft}
                        maxLength={200}
                        disabled={renamingBusy}
                        aria-label={t("Rename recording")}
                        onFocus={(e) => e.currentTarget.select()}
                        onChange={(e) => setRenameDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            void commitRename(row);
                          } else if (e.key === "Escape") {
                            e.preventDefault();
                            cancelRename();
                          }
                        }}
                        onBlur={() => void commitRename(row)}
                        onClick={(e) => e.stopPropagation()}
                      />
                    </div>
                  ) : (
                    <button
                      id={`recording-open-${row.id}`}
                      className="studio-row-main"
                      onClick={() => {
                        if (suppressRowClickRef.current) return;
                        choose(row.id);
                      }}
                      onDoubleClick={(e) => {
                        if (retention === "active") {
                          e.preventDefault();
                          e.stopPropagation();
                          startRename(row);
                        }
                      }}
                      title={retention === "active" ? t("Double-click to rename") : undefined}
                      aria-label={t("Open {title}", { title: row.title })}
                      aria-pressed={activeId === row.id}
                    >
                      <span className="studio-source-icon">
                        {row.sourceProvider === "plaud" ? (
                          <FileAudio />
                        ) : ["opennotes", "mobile", "microphone"].includes(
                            row.sourceProvider || "",
                          ) ? (
                          <Mic />
                        ) : (
                          <Play />
                        )}
                      </span>
                      <strong>{row.title}</strong>
                    </button>
                  )}
                  {(view === "grid" || visibleColumns.collection) && (
                    <div
                      className="studio-row-collection"
                      title={
                        inCollection
                          ? assignedNames.length
                            ? t("In collection: {names}", { names: assignedNames.join(", ") })
                            : t("Assigned to a collection")
                          : t("Not in a collection")
                      }
                    >
                      <span
                        className={`collection-dot ${inCollection ? "is-assigned" : ""}`}
                        aria-label={
                          inCollection
                            ? t("Assigned to a collection")
                            : t("Not in a collection")
                        }
                      />
                    </div>
                  )}
                  {(view === "grid" || visibleColumns.tags) && (
                    <div className="studio-row-tags">
                      {(row.tags.filter((tag) => tag !== "Starred").length
                        ? row.tags.filter((tag) => tag !== "Starred")
                        : [
                            row.sourceProvider === "plaud"
                              ? "Plaud"
                              : row.recordingType === 'other' ? t('Imported') : row.recordingType,
                          ]
                      )
                        .slice(0, 2)
                        .map((tag) => (
                          <span key={tag}>{tag}</span>
                        ))}
                    </div>
                  )}
                  {(view === "grid" || visibleColumns.date) && (
                    <time dateTime={row.recordedAt}>
                      {formatDate(row.recordedAt, {
                        month: "short",
                        day: "numeric",
                        year: "numeric",
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </time>
                  )}
                  {(view === "grid" || visibleColumns.duration) && (
                    <span className="studio-row-duration">
                      {formatDuration(row.duration)}
                    </span>
                  )}
                  <div className="studio-row-actions">
                    {retention === "trash" ? (
                      <>
                        <button
                          title={t("Restore recording")}
                          aria-label={t("Restore {title}", { title: row.title })}
                          onClick={() => void restore(row.id)}
                        >
                          <RotateCcw />
                        </button>
                        <button
                          title={t("Permanently delete")}
                          aria-label={t("Permanently delete {title}", { title: row.title })}
                          onClick={() => void purge(row.id)}
                        >
                          <Trash2 />
                        </button>
                      </>
                    ) : (
                      <DropdownMenu.Root>
                        <DropdownMenu.Trigger
                          aria-label={t("Actions for {title}", { title: row.title })}
                          title={t("Recording actions")}
                        >
                          <MoreHorizontal />
                        </DropdownMenu.Trigger>
                        <DropdownMenu.Portal>
                          <DropdownMenu.Content className="action-menu" align="end" sideOffset={6} onCloseAutoFocus={event => { if (tagEditorOpen.current || renamingId) event.preventDefault(); }}>
                            <DropdownMenu.Item onSelect={() => choose(row.id)}>
                              <Play />{t("Open preview")}
                            </DropdownMenu.Item>
                            <DropdownMenu.Item onSelect={() => startRename(row)}>
                              <Pencil />{t("Rename")}
                            </DropdownMenu.Item>
                            <DropdownMenu.Item onSelect={() => editTags(row)}>
                              <Tags />{t("Edit tags")}
                            </DropdownMenu.Item>
                            <CollectionDropdownSubmenu {...collectionMenu(row)} />
                            <DropdownMenu.Item asChild>
                              <Link to={`/recording/${row.id}`}>
                                <Pencil />{t("Edit recording")}
                              </Link>
                            </DropdownMenu.Item>
                            <DropdownMenu.Item
                              onSelect={() =>
                                navigate(`/ai?recording=${row.id}`)
                              }
                            >
                              <MessageSquare />{t("Ask AI")}
                            </DropdownMenu.Item>
                            <DropdownMenu.Separator />
                            <DropdownMenu.Item
                              className="destructive"
                              onSelect={() => void trash(row)}
                            >
                              <Trash2 />{t("Move to Trash")}
                            </DropdownMenu.Item>
                          </DropdownMenu.Content>
                        </DropdownMenu.Portal>
                      </DropdownMenu.Root>
                    )}
                  </div>
                </article>
                </ContextMenu.Trigger>
                <ContextMenu.Portal>
                  <ContextMenu.Content className="action-menu" onCloseAutoFocus={event => { if (tagEditorOpen.current || renamingId) event.preventDefault(); }}>
                    <ContextMenu.Item onSelect={() => choose(row.id)}><Play />{t("Open preview")}</ContextMenu.Item>
                    <ContextMenu.Item onSelect={() => startRename(row)}><Pencil />{t("Rename")}</ContextMenu.Item>
                    <ContextMenu.Item onSelect={() => editTags(row)}><Tags />{t("Edit tags")}</ContextMenu.Item>
                    <CollectionContextSubmenu {...collectionMenu(row)} />
                    <ContextMenu.Item onSelect={() => navigate(`/recording/${row.id}`)}><Pencil />{t("Edit recording")}</ContextMenu.Item>
                    <ContextMenu.Item onSelect={() => navigate(`/ai?recording=${row.id}`)}><MessageSquare />{t("Ask AI")}</ContextMenu.Item>
                    <ContextMenu.Separator />
                    <ContextMenu.Item className="destructive" onSelect={() => void trash(row)}><Trash2 />{t("Move to Trash")}</ContextMenu.Item>
                  </ContextMenu.Content>
                </ContextMenu.Portal>
                </ContextMenu.Root>
                );
              })}
            </div>
          )}
          {more && (
            <Button
              className="studio-load-more"
              variant="ghost"
              disabled={loading}
              onClick={() => void moreRows()}
            >
              <ChevronDown />{t("Load more recordings")}
            </Button>
          )}
        </section>
        {wide && retention === "active" && (
          <div className="studio-preview-pane">
            <ResizeHandle
              width={previewPane.width}
              onChange={previewPane.setWidth}
              onReset={previewPane.reset}
              min={previewPane.min}
              max={previewPane.max}
              label={t("Resize preview panel")}
              edge="left"
            />
            {activeId ? (
              <RecordingPreview
                key={activeId}
                id={activeId}
                metadataRefresh={tagRefresh}
                onUpdated={() => void load()}
              />
            ) : (
              <div className="studio-preview-empty">
                <FileAudio />
                <p>{t("Select a recording")}</p>
              </div>
            )}
          </div>
        )}
      </div>
      {tagRecording && <RecordingTagsDialog recording={tagRecording} onClose={closeTags} onSaved={updated => {
        invalidate();
        setRecordings(current => current.map(row => row.id === updated.id ? { ...row, ...updated } : row));
        setLoading(false);
        setTagRefresh(value => value + 1);
      }} />}
      {naming && (
        <CollectionNameDialog
          title={naming.mode === "rename" ? t("Rename collection") : t("New collection")}
          initial={naming.mode === "rename" ? naming.collection.name : ""}
          onClose={() => setNaming(null)}
          onSubmit={async (name) => {
            if (naming.mode === "rename") {
              await knowledgeApi.updateCollection(naming.collection.id, { name, revision: naming.collection.revision });
            } else {
              const created = await knowledgeApi.createCollection(name);
              if (naming.recordingId) {
                const recordingId = naming.recordingId;
                await knowledgeApi.addToCollection(created.id, [recordingId], created.revision);
                setRecordings((current) => current.map((item) => item.id === recordingId ? { ...item, collectionIds: [...(item.collectionIds ?? []), created.id] } : item));
              }
            }
            collectionsChanged();
          }}
        />
      )}
      <Dialog.Root open={filtersOpen} onOpenChange={setFiltersOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="mobile-filter-overlay" />
          <Dialog.Content
            className="mobile-filter-sheet"
            aria-describedby={undefined}
          >
            <div className="flex items-center justify-between">
              <Dialog.Title>{t("Filter recordings")}</Dialog.Title>
              <Dialog.Close aria-label={t("Close filters")}>
                <X />
              </Dialog.Close>
            </div>
            <label className="studio-filter-label">
              {t("Title or tag")}
              <input
                aria-label={t("Filter by title or tag")}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            <label className="studio-filter-label">
              {t("Processing status")}
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value)}
              >
                {([["all", t("All")], ["complete", t("Complete")], ["pending", t("Pending")], ["transcribing", t("Transcribing")], ["failed", t("Failed")]] as const).map(
                  ([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ),
                )}
              </select>
            </label>
            <Dialog.Close asChild>
              <Button><Check />{t("Show recordings")}</Button>
            </Dialog.Close>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      {dragGhost && (
        <div
          className={`recording-drag-ghost ${dragGhost.targetName ? "has-target" : ""}`}
          style={{ left: `${dragGhost.x + 14}px`, top: `${dragGhost.y + 14}px` }}
          aria-hidden="true"
        >
          <Folder />
          <span className="recording-drag-ghost-title">{dragGhost.title}</span>
          {dragGhost.targetName && (
            <span className="recording-drag-ghost-target">→ {dragGhost.targetName}</span>
          )}
        </div>
      )}
    </div>
  );
}
