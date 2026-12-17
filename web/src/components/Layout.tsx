import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactElement } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import {
  Bell,
  Bluetooth,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FileText,
  Folder,
  FolderHeart,
  FolderPlus,
  GripVertical,
  HardDrive,
  Home,
  Mic,
  Moon,
  NotebookPen,
  Plus,
  Settings,
  Smartphone,
  Star,
  Sun,
  Trash2,
  Upload,
  UserRound,
  MessageSquare,
  Workflow,
  Wand2,
} from "@/components/icons";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { WorkspaceSearch } from "./WorkspaceSearch";
import { OnboardingGate } from "./Onboarding";
import { Brand } from "@/components/Brand";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { api } from "@/lib/api";
import { getRuntime, apiUrl, authenticatedHeaders } from "@/lib/runtime";
import { invoke } from "@tauri-apps/api/core";
import { useTheme } from "@/hooks/useTheme";
import { buildInfo, buildLabel } from "@/lib/build-info";
import { knowledgeApi, type RecordingCollection } from "@/lib/knowledge";
import { CollectionNameDialog, COLLECTIONS_EVENT } from "./RecordingCollections";
import { ResizeHandle } from "./ResizeHandle";
import { useResizableWidth } from "@/hooks/useResizableWidth";
import { t } from "@/i18n";

// Functions, not constants, so the labels follow the current language.
type DesktopNavItem = {
  id: string;
  to: string;
  icon: typeof Home;
  label: string;
  end?: boolean;
};

const desktopNav = (): DesktopNavItem[] => [
  { id: "home", to: "/", icon: Home, label: t("Home"), end: true },
  { id: "recordings", to: "/recordings", icon: FolderHeart, label: t("Recordings") },
  { id: "transcripts", to: "/transcripts", icon: FileText, label: t("Transcripts") },
  { id: "notes", to: "/notes", icon: NotebookPen, label: t("Documents") },
  { id: "ai", to: "/ai", icon: MessageSquare, label: t("AI Chat") },
  { id: "automations", to: "/automations", icon: Wand2, label: t("Automations") },
  { id: "import", to: "/import", icon: Upload, label: t("Import") },
  { id: "devices", to: "/devices", icon: Bluetooth, label: t("Plaud Device") },
  { id: "android", to: "/android", icon: Smartphone, label: "Android" },
  { id: "developer", to: "/developer", icon: Workflow, label: "API & MCP" },
];

type SidebarGroupId = "main" | "library" | "collections";

const SIDEBAR_ORDER_KEY = "openplod.sidebar.order";
const SIDEBAR_GROUPS_KEY = "openplod.sidebar.groups";
const SIDEBAR_LIBRARY_ORDER_KEY = "openplod.sidebar.libraryOrder";
const SIDEBAR_COLLECTIONS_ORDER_KEY = "openplod.sidebar.collectionsOrder";
const SIDEBAR_COLLAPSED_KEY = "openplod.sidebar.collapsed";
const DEFAULT_SIDEBAR_GROUPS: SidebarGroupId[] = ["main", "library", "collections"];

function loadStringOrder(key: string): string[] {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

function loadSidebarGroups(): SidebarGroupId[] {
  const saved = loadStringOrder(SIDEBAR_GROUPS_KEY);
  const valid = saved.filter((id): id is SidebarGroupId =>
    DEFAULT_SIDEBAR_GROUPS.includes(id as SidebarGroupId),
  );
  const missing = DEFAULT_SIDEBAR_GROUPS.filter((id) => !valid.includes(id));
  return [...valid, ...missing];
}

function saveOrder(key: string, ids: string[]) {
  try {
    localStorage.setItem(key, JSON.stringify(ids));
  } catch {
    /* ignore unavailable storage */
  }
}

function applyOrder<T extends { id: string }>(items: T[], order: string[]): T[] {
  if (!order.length) return items;
  const byId = new Map(items.map((item) => [item.id, item]));
  const result: T[] = [];
  for (const id of order) {
    const found = byId.get(id);
    if (found) {
      result.push(found);
      byId.delete(id);
    }
  }
  for (const remaining of byId.values()) result.push(remaining);
  return result;
}

function moveInList(ids: string[], sourceId: string, targetId: string): string[] | null {
  if (!sourceId || sourceId === targetId) return null;
  const next = [...ids];
  const from = next.indexOf(sourceId);
  const to = next.indexOf(targetId);
  if (from === -1 || to === -1) return null;
  next.splice(from, 1);
  next.splice(to, 0, sourceId);
  return next;
}

function loadSidebarCollapsed(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "1";
  } catch {
    return false;
  }
}

function SidebarTip({
  collapsed,
  label,
  children,
}: {
  collapsed: boolean;
  label: string;
  children: ReactElement;
}) {
  if (!collapsed) return children;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="right" sideOffset={10}>
        {label}
      </TooltipContent>
    </Tooltip>
  );
}

const mobileNav = () => [
  { to: "/", icon: FolderHeart, label: t("Recordings") },
  { to: "/notes", icon: NotebookPen, label: t("Documents") },
];

export function Layout() {
  const { dark, toggle } = useTheme();
  const location = useLocation();
  const navigate = useNavigate();
  const runtime = getRuntime();
  const [syncMessage, setSyncMessage] = useState("");
  const [recordingCount, setRecordingCount] = useState<number | null>(null);
  const clearMessageTimer = useRef<number | null>(null);
  const pageScrollRef = useRef<HTMLElement>(null);
  const captureMode = location.pathname === "/record";
  const libraryParams = location.pathname === "/recordings" ? new URLSearchParams(location.search) : null;
  const activeCollection = libraryParams?.get("collection") ?? null;
  const libraryView = libraryParams ? libraryParams.get("view") ?? (activeCollection ? "collection" : null) : null;
  const [collections, setCollections] = useState<RecordingCollection[]>([]);
  const [creatingCollection, setCreatingCollection] = useState<{ parentId: string | null; parentName?: string } | null>(null);
  const [collapsedFolders, setCollapsedFolders] = useState<Record<string, boolean>>(() => {
    try {
      const raw = localStorage.getItem("openplod.sidebar.collapsedFolders");
      return raw ? (JSON.parse(raw) as Record<string, boolean>) : {};
    } catch {
      return {};
    }
  });
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>(() => {
    try {
      const raw = localStorage.getItem("openplod.sidebar.collapsedGroups");
      return raw ? (JSON.parse(raw) as Record<string, boolean>) : {};
    } catch {
      return {};
    }
  });
  const toggleGroupOpen = (groupId: SidebarGroupId) => {
    setCollapsedGroups((prev) => {
      const next = { ...prev, [groupId]: !prev[groupId] };
      try {
        localStorage.setItem("openplod.sidebar.collapsedGroups", JSON.stringify(next));
      } catch {
        /* ignore unavailable storage */
      }
      return next;
    });
  };
  const toggleFolderOpen = (id: string) => {
    setCollapsedFolders((prev) => {
      const next = { ...prev, [id]: !prev[id] };
      try {
        localStorage.setItem("openplod.sidebar.collapsedFolders", JSON.stringify(next));
      } catch {
        /* ignore unavailable storage */
      }
      return next;
    });
  };
  const sidebarPane = useResizableWidth("sidebar", 230, 170, 420);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(loadSidebarCollapsed);
  const [groupOrder, setGroupOrder] = useState<SidebarGroupId[]>(loadSidebarGroups);
  const [navOrder, setNavOrder] = useState<string[]>(() => loadStringOrder(SIDEBAR_ORDER_KEY));
  const [libraryOrder, setLibraryOrder] = useState<string[]>(() => loadStringOrder(SIDEBAR_LIBRARY_ORDER_KEY));
  const [collectionsOrder, setCollectionsOrder] = useState<string[]>(() => loadStringOrder(SIDEBAR_COLLECTIONS_ORDER_KEY));
  const [dragState, setDragState] = useState<{
    kind: "item" | "group";
    groupId: SidebarGroupId;
    id: string;
    overId: string | null;
    dropMode: "before" | "into" | "after";
  } | null>(null);
  const pointerDragRef = useRef<{
    kind: "item" | "group";
    groupId: SidebarGroupId;
    id: string;
    startY: number;
    active: boolean;
    overId: string | null;
    dropMode: "before" | "into" | "after";
  } | null>(null);
  const suppressClickRef = useRef(false);
  const sidebarRef = useRef<HTMLElement>(null);
  const toggleSidebar = () => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(SIDEBAR_COLLAPSED_KEY, next ? "1" : "0");
      } catch {
        /* ignore unavailable storage */
      }
      return next;
    });
  };
  const orderedDesktopNav = applyOrder(desktopNav(), navOrder);
  const libraryItems = applyOrder(
    [
      { id: "starred", to: "/recordings?view=starred", icon: Star, label: t("Starred"), active: libraryView === "starred" },
      { id: "trash", to: "/recordings?view=trash", icon: Trash2, label: t("Trash"), active: libraryView === "trash" },
    ],
    libraryOrder,
  );
  const orderedCollections = applyOrder(collections, collectionsOrder);
  const collectionChildrenMap = (() => {
    const ids = new Set(orderedCollections.map((c) => c.id));
    const map = new Map<string | null, RecordingCollection[]>();
    for (const col of orderedCollections) {
      const key = col.parentId && ids.has(col.parentId) ? col.parentId : null;
      const list = map.get(key) ?? [];
      list.push(col);
      map.set(key, list);
    }
    return map;
  })();
  const parentFolderIds = Array.from(collectionChildrenMap.keys()).filter((k): k is string => k !== null);
  const anyFolderCollapsed = parentFolderIds.some((id) => Boolean(collapsedFolders[id]));
  const toggleAllFolders = () => {
    const nextCollapsed = !anyFolderCollapsed;
    const next: Record<string, boolean> = {};
    for (const id of parentFolderIds) next[id] = nextCollapsed;
    setCollapsedFolders(next);
    try {
      localStorage.setItem("openplod.sidebar.collapsedFolders", JSON.stringify(next));
    } catch {
      /* ignore unavailable storage */
    }
  };
  const renderCollectionNodes = (parentId: string | null, depth: number): ReactElement[] => {
    const siblings = collectionChildrenMap.get(parentId) ?? [];
    const nodes: ReactElement[] = [];
    for (const collection of siblings) {
      const children = collectionChildrenMap.get(collection.id) ?? [];
      const hasChildren = children.length > 0;
      const isExpanded = !collapsedFolders[collection.id];
      const isDragging = dragState?.kind === "item" && dragState.groupId === "collections" && dragState.id === collection.id;
      const isDragOver = dragState?.kind === "item" && dragState.groupId === "collections" && dragState.overId === collection.id;
      const dropClass = isDragOver
        ? dragState.dropMode === "into"
          ? "is-drag-over-into"
          : dragState.dropMode === "after"
            ? "is-drag-over-after"
            : "is-drag-over-before"
        : "";
      nodes.push(
        <div
          key={collection.id}
          className="sidebar-collection-row"
          style={!sidebarCollapsed && depth > 0 ? { paddingLeft: `${Math.min(depth, 5) * 14}px` } : undefined}
        >
          {!sidebarCollapsed && hasChildren && (
            <button
              type="button"
              className="sidebar-tree-toggle"
              aria-label={isExpanded ? t("Collapse folder") : t("Expand folder")}
              aria-expanded={isExpanded}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                toggleFolderOpen(collection.id);
              }}
            >
              {isExpanded ? <ChevronDown /> : <ChevronRight />}
            </button>
          )}
          <SidebarTip
            collapsed={sidebarCollapsed}
            label={`${collection.name} (${collection.recordingCount})`}
          >
            <Link
              to={`/recordings?collection=${collection.id}`}
              draggable={false}
              data-sidebar-item-group="collections"
              data-sidebar-item-id={collection.id}
              data-sidebar-collection-id={collection.id}
              aria-current={activeCollection === collection.id ? "page" : undefined}
              onPointerDown={(e) => startPointerDrag(e, "item", "collections", collection.id)}
              onClick={onSortableClick}
              className={`nav-item ${activeCollection === collection.id ? "active" : ""} ${isDragging ? "is-dragging" : ""} ${dropClass}`}
              title={sidebarCollapsed ? undefined : collection.name}
            >
              <Folder aria-hidden="true" />
              <span>{collection.name}</span>
              <small className="nav-count">{collection.recordingCount}</small>
            </Link>
          </SidebarTip>
          {!sidebarCollapsed && (
            <button
              type="button"
              className="sidebar-subfolder-add"
              title={t('New subfolder in "{name}"', { name: collection.name })}
              aria-label={t('New subfolder in "{name}"', { name: collection.name })}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setCreatingCollection({ parentId: collection.id, parentName: collection.name });
              }}
            >
              <FolderPlus />
            </button>
          )}
        </div>,
      );
      if (hasChildren && (sidebarCollapsed || isExpanded) && depth < 6) {
        nodes.push(...renderCollectionNodes(collection.id, depth + 1));
      }
    }
    return nodes;
  };
  const commitReorderRef = useRef<(kind: "item" | "group", groupId: SidebarGroupId, sourceId: string, targetId: string, dropMode: "before" | "into" | "after") => void>(() => {});
  useLayoutEffect(() => {
    commitReorderRef.current = (kind, groupId, sourceId, targetId, dropMode) => {
      if (kind === "group") {
        const next = moveInList(groupOrder, sourceId, targetId) as SidebarGroupId[] | null;
        if (next) {
          setGroupOrder(next);
          saveOrder(SIDEBAR_GROUPS_KEY, next);
        }
        return;
      }
      if (groupId === "main") {
        const next = moveInList(orderedDesktopNav.map((i) => i.id), sourceId, targetId);
        if (next) {
          setNavOrder(next);
          saveOrder(SIDEBAR_ORDER_KEY, next);
        }
      } else if (groupId === "library") {
        const next = moveInList(libraryItems.map((i) => i.id), sourceId, targetId);
        if (next) {
          setLibraryOrder(next);
          saveOrder(SIDEBAR_LIBRARY_ORDER_KEY, next);
        }
      } else if (groupId === "collections") {
        const byId = new Map(orderedCollections.map((c) => [c.id, c]));
        const source = byId.get(sourceId);
        if (!source) return;
        const isDescendant = (candidateId: string | null, ancestorId: string): boolean => {
          let cursor = candidateId;
          let guard = 0;
          while (cursor && guard++ < 50) {
            if (cursor === ancestorId) return true;
            cursor = byId.get(cursor)?.parentId ?? null;
          }
          return false;
        };
        const moveParent = (newParentId: string | null) => {
          if (source.parentId === newParentId) return;
          if (isDescendant(newParentId, source.id)) return;
          void knowledgeApi
            .updateCollection(source.id, { parentId: newParentId, revision: source.revision })
            .then(() => {
              if (newParentId) {
                setCollapsedFolders((prev) => ({ ...prev, [newParentId]: false }));
              }
              window.dispatchEvent(new Event(COLLECTIONS_EVENT));
            })
            .catch(() => {
              window.dispatchEvent(new Event(COLLECTIONS_EVENT));
            });
        };
        if (targetId === "__root__") {
          moveParent(null);
          return;
        }
        const target = byId.get(targetId);
        if (!target) return;
        if (dropMode === "into") {
          moveParent(target.id);
          return;
        }
        // Reorder before/after target (and match target's parent level if different).
        const ids = orderedCollections.map((c) => c.id).filter((cid) => cid !== sourceId);
        const targetIndex = ids.indexOf(targetId);
        if (targetIndex !== -1) {
          ids.splice(dropMode === "after" ? targetIndex + 1 : targetIndex, 0, sourceId);
          setCollectionsOrder(ids);
          saveOrder(SIDEBAR_COLLECTIONS_ORDER_KEY, ids);
        }
        if (source.parentId !== target.parentId) {
          moveParent(target.parentId);
        }
      }
    };
  });
  useEffect(() => {
    const onPointerMove = (event: PointerEvent) => {
      const current = pointerDragRef.current;
      if (!current) return;
      if (!current.active) {
        if (Math.abs(event.clientY - current.startY) < 6) return;
        current.active = true;
        document.body.classList.add("is-reordering-sidebar");
      }
      event.preventDefault();
      const root = sidebarRef.current;
      if (!root) return;
      let overId: string | null = null;
      let dropMode: "before" | "into" | "after" = "before";

      if (current.kind === "item" && current.groupId === "collections") {
        const rootHead = root.querySelector<HTMLElement>("[data-sidebar-collections-root]");
        if (rootHead) {
          const r = rootHead.getBoundingClientRect();
          if (event.clientY >= r.top && event.clientY <= r.bottom) {
            overId = "__root__";
            dropMode = "into";
          }
        }
      }

      if (!overId) {
        const selector =
          current.kind === "group"
            ? "[data-sidebar-group]"
            : `[data-sidebar-item-group="${current.groupId}"][data-sidebar-item-id]`;
        const nodes = Array.from(root.querySelectorAll<HTMLElement>(selector));
        for (const node of nodes) {
          const rect = node.getBoundingClientRect();
          if (event.clientY >= rect.top && event.clientY <= rect.bottom) {
            overId =
              current.kind === "group"
                ? node.dataset.sidebarGroup ?? null
                : node.dataset.sidebarItemId ?? null;
            if (current.kind === "item" && current.groupId === "collections") {
              const relY = (event.clientY - rect.top) / Math.max(1, rect.height);
              dropMode = relY < 0.25 ? "before" : relY > 0.75 ? "after" : "into";
            }
            break;
          }
        }
      }

      current.overId = overId && overId !== current.id ? overId : null;
      current.dropMode = dropMode;
      setDragState({
        kind: current.kind,
        groupId: current.groupId,
        id: current.id,
        overId: current.overId,
        dropMode: current.dropMode,
      });
    };
    const finishDrag = () => {
      const current = pointerDragRef.current;
      if (!current) return;
      pointerDragRef.current = null;
      document.body.classList.remove("is-reordering-sidebar");
      if (current.active) {
        suppressClickRef.current = true;
        window.setTimeout(() => {
          suppressClickRef.current = false;
        }, 0);
        if (current.overId && current.overId !== current.id) {
          commitReorderRef.current(current.kind, current.groupId, current.id, current.overId, current.dropMode);
        }
      }
      setDragState(null);
    };
    window.addEventListener("pointermove", onPointerMove, { passive: false });
    window.addEventListener("pointerup", finishDrag);
    window.addEventListener("pointercancel", finishDrag);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", finishDrag);
      window.removeEventListener("pointercancel", finishDrag);
      document.body.classList.remove("is-reordering-sidebar");
    };
  }, []);
  const startPointerDrag = (
    event: React.PointerEvent,
    kind: "item" | "group",
    groupId: SidebarGroupId,
    id: string,
  ) => {
    if (event.button !== 0) return;
    pointerDragRef.current = {
      kind,
      groupId,
      id,
      startY: event.clientY,
      active: false,
      overId: null,
      dropMode: "before",
    };
  };
  const onSortableClick = (event: React.MouseEvent) => {
    if (suppressClickRef.current) {
      event.preventDefault();
      event.stopPropagation();
    }
  };
  useEffect(() => {
    let disposed = false;
    const load = () => knowledgeApi.collections().then(rows => { if (!disposed) setCollections(rows); }).catch(() => {});
    void load();
    window.addEventListener(COLLECTIONS_EVENT, load);
    return () => { disposed = true; window.removeEventListener(COLLECTIONS_EVENT, load); };
  }, []);
  useEffect(() => {
    let disposed = false;
    const load = () =>
      api
        .getStats()
        .then((stats) => {
          if (!disposed) setRecordingCount(stats.totalRecordings);
        })
        .catch(() => {});
    void load();
    window.addEventListener("plaud:sync-complete", load);
    return () => {
      disposed = true;
      window.removeEventListener("plaud:sync-complete", load);
    };
  }, []);

  useLayoutEffect(() => {
    pageScrollRef.current?.scrollTo({ top: 0 });
  }, [location.pathname]);

  useEffect(
    () => () => {
      if (clearMessageTimer.current)
        window.clearTimeout(clearMessageTimer.current);
    },
    [],
  );

  useEffect(() => {
    if (runtime.mode === "mobile") return;
    let stopped = false,
      lastId: number | null = null;
    const poll = async () => {
      try {
        const response = await fetch(apiUrl("/plaud/auto-import"), {
          headers: authenticatedHeaders(),
          signal: AbortSignal.timeout(5000),
        });
        if (!response.ok) return;
        const result = await response.json(),
          newest = result.data?.events?.[0]?.id ?? 0;
        if (!stopped && lastId !== null && newest > lastId) {
          setSyncMessage(t("Plaud recording safely stored in your vault"));
          window.dispatchEvent(new CustomEvent("plaud:sync-complete"));
          if (clearMessageTimer.current)
            clearTimeout(clearMessageTimer.current);
          clearMessageTimer.current = window.setTimeout(
            () => setSyncMessage(""),
            6000,
          );
        }
        lastId = newest;
      } catch {
        /* Import errors remain visible in device settings. */
      }
    };
    void poll();
    const timer = setInterval(() => void poll(), 15000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [runtime.mode]);

  const handleSync = () => navigate("/devices");

  return (
    <TooltipProvider delayDuration={120}>
      {!captureMode && <OnboardingGate />}
      <div className="app-shell">
        <aside
          ref={sidebarRef}
          className={`desktop-sidebar ${sidebarCollapsed ? "is-collapsed" : ""}`}
          style={{ "--sidebar-width": `${sidebarPane.width}px` } as CSSProperties}
        >
          <div className="sidebar-brand">
            <Brand />
            <SidebarTip
              collapsed={sidebarCollapsed}
              label={sidebarCollapsed ? t("Expand sidebar") : t("Collapse sidebar")}
            >
              <button
                type="button"
                className="sidebar-toggle"
                onClick={toggleSidebar}
                aria-label={sidebarCollapsed ? t("Expand sidebar") : t("Collapse sidebar")}
                aria-expanded={!sidebarCollapsed}
              >
                {sidebarCollapsed ? <ChevronRight /> : <ChevronLeft />}
              </button>
            </SidebarTip>
          </div>
          <div className="sidebar-scroll">
            {groupOrder.map((groupId) => {
              const groupDragging = dragState?.kind === "group" && dragState.id === groupId;
              const groupOver = dragState?.kind === "group" && dragState.overId === groupId;
              const groupTitle =
                groupId === "main"
                  ? t("Workspace")
                  : groupId === "library"
                    ? t("Library")
                    : t("Collections");

              return (
                <section
                  key={groupId}
                  data-sidebar-group={groupId}
                  className={`sidebar-group ${groupDragging ? "is-dragging" : ""} ${groupOver ? "is-drag-over" : ""}`}
                >
                  <div
                    className={`sidebar-group-head ${groupId === "collections" && dragState?.kind === "item" && dragState.groupId === "collections" && dragState.overId === "__root__" ? "is-drag-over-into" : ""}`}
                    data-sidebar-collections-root={groupId === "collections" ? "true" : undefined}
                    onPointerDown={(e) => {
                      if ((e.target as HTMLElement | null)?.closest("button")) return;
                      startPointerDrag(e, "group", groupId, groupId);
                    }}
                    title={t("Drag to reorder group")}
                  >
                    <GripVertical className="sidebar-grip" aria-hidden="true" />
                    {!sidebarCollapsed && (
                      <button
                        type="button"
                        className="sidebar-tree-toggle"
                        aria-label={collapsedGroups[groupId] ? t("Expand section") : t("Collapse section")}
                        aria-expanded={!collapsedGroups[groupId]}
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleGroupOpen(groupId);
                        }}
                      >
                        {collapsedGroups[groupId] ? <ChevronRight /> : <ChevronDown />}
                      </button>
                    )}
                    <span>{groupTitle}</span>
                    {groupId === "collections" && !sidebarCollapsed && (
                      <span className="sidebar-group-actions">
                        {parentFolderIds.length > 0 && (
                          <button
                            type="button"
                            className="sidebar-group-action"
                            title={anyFolderCollapsed ? t("Expand all folders") : t("Collapse all folders")}
                            aria-label={anyFolderCollapsed ? t("Expand all folders") : t("Collapse all folders")}
                            onClick={(e) => {
                              e.stopPropagation();
                              if (collapsedGroups.collections) toggleGroupOpen("collections");
                              toggleAllFolders();
                            }}
                          >
                            {anyFolderCollapsed ? <ChevronRight /> : <ChevronDown />}
                          </button>
                        )}
                        <button
                          type="button"
                          className="sidebar-group-action"
                          title={t("New collection")}
                          aria-label={t("New collection")}
                          onClick={(e) => {
                            e.stopPropagation();
                            setCreatingCollection({ parentId: null });
                          }}
                        >
                          <Plus />
                        </button>
                      </span>
                    )}
                  </div>
                  {(sidebarCollapsed || !collapsedGroups[groupId]) && groupId === "main" && (
                    <nav className="sidebar-nav" aria-label={t("Main navigation")}>
                      {orderedDesktopNav.map(({ id, to, icon: Icon, label, end }) => {
                        const isActive = end
                          ? location.pathname === to
                          : location.pathname === to || location.pathname.startsWith(`${to}/`);
                        const active = isActive && !(to === "/recordings" && libraryView);
                        const isDragging = dragState?.kind === "item" && dragState.groupId === "main" && dragState.id === id;
                        const isDragOver = dragState?.kind === "item" && dragState.groupId === "main" && dragState.overId === id;
                        return (
                          <SidebarTip
                            key={id}
                            collapsed={sidebarCollapsed}
                            label={
                              to === "/recordings" && recordingCount !== null
                                ? `${label} (${recordingCount})`
                                : label
                            }
                          >
                            <Link
                              to={to}
                              draggable={false}
                              data-sidebar-item-group="main"
                              data-sidebar-item-id={id}
                              aria-current={active ? "page" : undefined}
                              onPointerDown={(e) => startPointerDrag(e, "item", "main", id)}
                              onClick={onSortableClick}
                              className={`nav-item ${active ? "active" : ""} ${isDragging ? "is-dragging" : ""} ${isDragOver ? "is-drag-over" : ""}`}
                            >
                              <Icon aria-hidden="true" />
                              <span>{label}</span>
                              {to === "/recordings" && recordingCount !== null && (
                                <small className="nav-count">{recordingCount}</small>
                              )}
                            </Link>
                          </SidebarTip>
                        );
                      })}
                    </nav>
                  )}
                  {(sidebarCollapsed || !collapsedGroups[groupId]) && groupId === "library" && (
                    <nav className="sidebar-nav" aria-label={t("Library")}>
                      {libraryItems.map(({ id, to, icon: Icon, label, active }) => {
                        const isDragging = dragState?.kind === "item" && dragState.groupId === "library" && dragState.id === id;
                        const isDragOver = dragState?.kind === "item" && dragState.groupId === "library" && dragState.overId === id;
                        return (
                          <SidebarTip key={id} collapsed={sidebarCollapsed} label={label}>
                            <Link
                              to={to}
                              draggable={false}
                              data-sidebar-item-group="library"
                              data-sidebar-item-id={id}
                              aria-current={active ? "page" : undefined}
                              onPointerDown={(e) => startPointerDrag(e, "item", "library", id)}
                              onClick={onSortableClick}
                              className={`nav-item ${active ? "active" : ""} ${isDragging ? "is-dragging" : ""} ${isDragOver ? "is-drag-over" : ""}`}
                            >
                              <Icon aria-hidden="true" />
                              <span>{label}</span>
                            </Link>
                          </SidebarTip>
                        );
                      })}
                    </nav>
                  )}
                  {(sidebarCollapsed || !collapsedGroups[groupId]) && groupId === "collections" && (
                    <nav className="sidebar-collections" aria-label={t("Recording collections")}>
                      {orderedCollections.length > 0 ? (
                        renderCollectionNodes(null, 0)
                      ) : (
                        !sidebarCollapsed && (
                          <button
                            type="button"
                            className="sidebar-collections-empty"
                            onClick={() => setCreatingCollection({ parentId: null })}
                          >
                            <FolderPlus aria-hidden="true" />
                            <span>{t("New collection")}</span>
                          </button>
                        )
                      )}
                    </nav>
                  )}
                </section>
              );
            })}
          </div>
          <div className="sidebar-actions">
            <div className="vault-state">
              <HardDrive />
              <span>
                {runtime.mode === "desktop"
                  ? t("Local recording vault")
                  : t("OpenPlod workspace")}
              </span>
            </div>
            <SidebarTip collapsed={sidebarCollapsed} label={t("Settings")}>
              <NavLink to="/settings" className="workspace-profile">
                <span className="profile-avatar">
                  <UserRound />
                </span>
                <span className="workspace-profile-copy">
                  {t("Local workspace")}<small>{t("Settings")}</small>
                </span>
                <ChevronRight />
              </NavLink>
            </SidebarTip>
          </div>
          {!sidebarCollapsed && (
            <ResizeHandle
              width={sidebarPane.width}
              onChange={sidebarPane.setWidth}
              onReset={sidebarPane.reset}
              min={sidebarPane.min}
              max={sidebarPane.max}
              label={t("Resize sidebar")}
            />
          )}
        </aside>

        <div className="app-content">
          {!captureMode && (
            <header className="workspace-bar">
              <WorkspaceSearch />
              <div className="workspace-bar-actions">
                <Button
                  className="workspace-new"
                  size="sm"
                  onClick={() => navigate("/record")}
                >
                  <Mic />
                  {t("New recording")}
                </Button>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon"
                      onClick={toggle}
                      aria-label={dark ? t("Use light mode") : t("Use dark mode")}
                    >
                      {dark ? <Sun /> : <Moon />}
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>
                    {dark ? t("Light mode") : t("Dark mode")}
                  </TooltipContent>
                </Tooltip>
                <DropdownMenu.Root>
                  <DropdownMenu.Trigger asChild>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={t("Notifications")}
                      title={t("Notifications")}
                    >
                      <Bell />
                    </Button>
                  </DropdownMenu.Trigger>
                  <DropdownMenu.Portal>
                    <DropdownMenu.Content
                      className="action-menu notification-menu"
                      align="end"
                    >
                      <DropdownMenu.Label>{t("Notifications")}</DropdownMenu.Label>
                      <p>
                        {syncMessage || t("No new notifications this session.")}
                      </p>
                      <DropdownMenu.Item onSelect={() => navigate("/devices")}>
                        {t("Device activity")}
                      </DropdownMenu.Item>
                    </DropdownMenu.Content>
                  </DropdownMenu.Portal>
                </DropdownMenu.Root>
              </div>
            </header>
          )}
          {!captureMode && (
            <header className="mobile-header">
              <Brand />
              <div className="flex items-center gap-1">
                <Button asChild variant="ghost" size="icon" className="h-9 w-9">
                  <NavLink
                    to="/settings"
                    aria-label={t("Settings")}
                    title={t("Settings")}
                  >
                    <Settings className="h-4 w-4" />
                  </NavLink>
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-9 w-9"
                  onClick={handleSync}
                  aria-label={t("Open Plaud")}
                  title={t("Open Plaud")}
                >
                  <Bluetooth className="h-4 w-4" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-9 w-9"
                  onClick={toggle}
                  aria-label={dark ? t("Use light mode") : t("Use dark mode")}
                  title={dark ? t("Use light mode") : t("Use dark mode")}
                >
                  {dark ? (
                    <Sun className="h-4 w-4" />
                  ) : (
                    <Moon className="h-4 w-4" />
                  )}
                </Button>
              </div>
            </header>
          )}

          {syncMessage && (
            <div className="sync-toast" role="status">
              {syncMessage}
            </div>
          )}
          <main
            ref={pageScrollRef}
            className={
              captureMode ? "page-scroll capture-scroll" : "page-scroll"
            }
          >
            <Outlet />
          </main>
          {!captureMode && (
            <footer className="workspace-footer">
              <div>
                <Brand />
              </div>
              <div className="workspace-footer-links">
                <span title={`OpenPlod ${buildInfo.version} / ${buildInfo.builtAt}`}>
                  <i />
                  {t("Build {label}", { label: buildLabel })}
                </span>
                <Link to="/android" aria-label="Android" title="Android">
                  <Smartphone />
                </Link>
                <Link to="/developer">API</Link>
                <Link to="/developer">MCP</Link>
                <a
                  href="https://github.com/RemiPelloux/OpenPlod"
                  target="_blank"
                  rel="noreferrer"
                  onClick={(event) => {
                    if (runtime.mode === "desktop") {
                      event.preventDefault();
                      void invoke("open_external_url", {
                        url: "https://github.com/RemiPelloux/OpenPlod",
                      }).catch(() => {});
                    }
                  }}
                >
                  GitHub
                </a>
              </div>
            </footer>
          )}

          {!captureMode && (
            <nav className="mobile-nav" aria-label={t("Main navigation")}>
              {mobileNav().map(({ to, icon: Icon, label }) => (
                <NavLink
                  key={to}
                  to={to}
                  end={to === "/"}
                  className={({ isActive }) =>
                    `mobile-nav-item ${isActive ? "active" : ""}`
                  }
                >
                  <Icon aria-hidden="true" />
                  <span>{label}</span>
                </NavLink>
              ))}
              <button
                className="capture-action"
                type="button"
                onClick={() => navigate("/record")}
                aria-label={t("Record audio")}
                title={t("Record audio")}
              >
                <Mic />
              </button>
              <NavLink
                to="/ai"
                className={({ isActive }) =>
                  `mobile-nav-item mobile-nav-settings ${isActive ? "active" : ""}`
                }
              >
                <MessageSquare aria-hidden="true" />
                <span>{t("AI")}</span>
              </NavLink>
              <NavLink
                to="/devices"
                className={({ isActive }) =>
                  `mobile-nav-item ${isActive ? "active" : ""}`
                }
              >
                <Bluetooth aria-hidden="true" />
                <span>Plaud</span>
              </NavLink>
            </nav>
          )}
        </div>
      </div>
      {creatingCollection && (
        <CollectionNameDialog
          title={
            creatingCollection.parentName
              ? t('New subfolder in "{name}"', { name: creatingCollection.parentName })
              : t("New collection")
          }
          onClose={() => setCreatingCollection(null)}
          onSubmit={async (name) => {
            const created = await knowledgeApi.createCollection(name, "", creatingCollection.parentId);
            if (creatingCollection.parentId) {
              setCollapsedFolders((prev) => ({ ...prev, [creatingCollection.parentId!]: false }));
            }
            window.dispatchEvent(new Event(COLLECTIONS_EVENT));
            navigate(`/recordings?collection=${created.id}`);
          }}
        />
      )}
    </TooltipProvider>
  );
}
