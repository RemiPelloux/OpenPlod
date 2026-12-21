import { useEffect, useLayoutEffect, useRef, useState, type ReactElement } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ChevronDown, ChevronRight, Folder, FolderPlus, Plus } from "@/components/icons";
import { knowledgeApi, type RecordingCollection } from "@/lib/knowledge";
import { CollectionNameDialog, COLLECTIONS_EVENT } from "./RecordingCollections";
import { t } from "@/i18n";

const COLLAPSED_FOLDERS_KEY = "openplod.sidebar.collapsedFolders";

function loadCollapsed(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(COLLAPSED_FOLDERS_KEY);
    return raw ? (JSON.parse(raw) as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}

export function SidebarCollectionsTree({
  collections,
  activeCollection,
}: {
  collections: RecordingCollection[];
  activeCollection: string | null;
}) {
  const navigate = useNavigate();
  const [creating, setCreating] = useState<{ parentId: string | null; parentName?: string } | null>(null);
  const [collapsedFolders, setCollapsedFolders] = useState<Record<string, boolean>>(loadCollapsed);
  const [sectionCollapsed, setSectionCollapsed] = useState(false);
  const [dragState, setDragState] = useState<{ id: string; overId: string | null } | null>(null);
  const pointerDragRef = useRef<{ id: string; startY: number; active: boolean; overId: string | null } | null>(null);
  const suppressClickRef = useRef(false);
  const navRef = useRef<HTMLElement>(null);

  const toggleFolder = (id: string) => {
    setCollapsedFolders((prev) => {
      const next = { ...prev, [id]: !prev[id] };
      try { localStorage.setItem(COLLAPSED_FOLDERS_KEY, JSON.stringify(next)); } catch { /* ignore */ }
      return next;
    });
  };

  const ids = new Set(collections.map((c) => c.id));
  const childrenMap = new Map<string | null, RecordingCollection[]>();
  for (const col of collections) {
    const key = col.parentId && ids.has(col.parentId) ? col.parentId : null;
    const list = childrenMap.get(key) ?? [];
    list.push(col);
    childrenMap.set(key, list);
  }
  const parentFolderIds = Array.from(childrenMap.keys()).filter((k): k is string => k !== null);
  const anyCollapsed = parentFolderIds.some((id) => Boolean(collapsedFolders[id]));

  const toggleAll = () => {
    const nextCollapsed = !anyCollapsed;
    const next: Record<string, boolean> = {};
    for (const id of parentFolderIds) next[id] = nextCollapsed;
    setCollapsedFolders(next);
    try { localStorage.setItem(COLLAPSED_FOLDERS_KEY, JSON.stringify(next)); } catch { /* ignore */ }
  };

  const commitNestRef = useRef<(sourceId: string, targetId: string) => void>(() => {});
  useLayoutEffect(() => {
    commitNestRef.current = (sourceId, targetId) => {
      const byId = new Map(collections.map((c) => [c.id, c]));
      const source = byId.get(sourceId);
      if (!source) return;
      const newParentId = targetId === "__root__" ? null : targetId;
      if (source.parentId === newParentId) return;
      let cursor = newParentId;
      let guard = 0;
      while (cursor && guard++ < 50) {
        if (cursor === source.id) return;
        cursor = byId.get(cursor)?.parentId ?? null;
      }
      void knowledgeApi
        .updateCollection(source.id, { parentId: newParentId, revision: source.revision })
        .then(() => {
          if (newParentId) setCollapsedFolders((prev) => ({ ...prev, [newParentId]: false }));
          window.dispatchEvent(new Event(COLLECTIONS_EVENT));
        })
        .catch(() => window.dispatchEvent(new Event(COLLECTIONS_EVENT)));
    };
  });

  useEffect(() => {
    const onMove = (event: PointerEvent) => {
      const cur = pointerDragRef.current;
      if (!cur) return;
      if (!cur.active) {
        if (Math.abs(event.clientY - cur.startY) < 6) return;
        cur.active = true;
        document.body.classList.add("is-reordering-sidebar");
      }
      event.preventDefault();
      const root = navRef.current;
      if (!root) return;
      let overId: string | null = null;
      const head = root.querySelector<HTMLElement>("[data-collections-root]");
      if (head) {
        const r = head.getBoundingClientRect();
        if (event.clientY >= r.top && event.clientY <= r.bottom) overId = "__root__";
      }
      if (!overId) {
        for (const node of Array.from(root.querySelectorAll<HTMLElement>("[data-collection-node]"))) {
          const r = node.getBoundingClientRect();
          if (event.clientY >= r.top && event.clientY <= r.bottom) {
            overId = node.dataset.collectionNode ?? null;
            break;
          }
        }
      }
      cur.overId = overId && overId !== cur.id ? overId : null;
      setDragState({ id: cur.id, overId: cur.overId });
    };
    const onUp = () => {
      const cur = pointerDragRef.current;
      if (!cur) return;
      pointerDragRef.current = null;
      document.body.classList.remove("is-reordering-sidebar");
      if (cur.active) {
        suppressClickRef.current = true;
        window.setTimeout(() => { suppressClickRef.current = false; }, 0);
        if (cur.overId && cur.overId !== cur.id) commitNestRef.current(cur.id, cur.overId);
      }
      setDragState(null);
    };
    window.addEventListener("pointermove", onMove, { passive: false });
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      document.body.classList.remove("is-reordering-sidebar");
    };
  }, []);

  const renderNodes = (parentId: string | null, depth: number): ReactElement[] => {
    const out: ReactElement[] = [];
    for (const col of childrenMap.get(parentId) ?? []) {
      const children = childrenMap.get(col.id) ?? [];
      const hasChildren = children.length > 0;
      const expanded = !collapsedFolders[col.id];
      const isDragging = dragState?.id === col.id;
      const isDrop = dragState?.overId === col.id;
      out.push(
        <div key={col.id} className="sidebar-collection-row" style={depth > 0 ? { paddingLeft: `${Math.min(depth, 5) * 14}px` } : undefined}>
          {hasChildren && (
            <button
              type="button"
              className="sidebar-tree-toggle"
              aria-label={expanded ? t("Collapse folder") : t("Expand folder")}
              aria-expanded={expanded}
              onClick={() => toggleFolder(col.id)}
            >
              {expanded ? <ChevronDown /> : <ChevronRight />}
            </button>
          )}
          <Link
            to={`/recordings?collection=${col.id}`}
            draggable={false}
            data-collection-node={col.id}
            aria-current={activeCollection === col.id ? "page" : undefined}
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              pointerDragRef.current = { id: col.id, startY: e.clientY, active: false, overId: null };
            }}
            onClick={(e) => {
              if (suppressClickRef.current) { e.preventDefault(); e.stopPropagation(); }
            }}
            className={`nav-item ${activeCollection === col.id ? "active" : ""} ${isDragging ? "is-dragging" : ""} ${isDrop ? "is-drag-over-into" : ""}`}
            title={col.name}
          >
            <Folder aria-hidden="true" />
            <span>{col.name}</span>
            <small className="nav-count">{col.recordingCount}</small>
          </Link>
          <button
            type="button"
            className="sidebar-subfolder-add"
            title={t('New subfolder in "{name}"', { name: col.name })}
            aria-label={t('New subfolder in "{name}"', { name: col.name })}
            onClick={() => setCreating({ parentId: col.id, parentName: col.name })}
          >
            <FolderPlus />
          </button>
        </div>,
      );
      if (hasChildren && expanded && depth < 6) {
        out.push(...renderNodes(col.id, depth + 1));
      }
    }
    return out;
  };

  return (
    <>
      <nav ref={navRef} className="sidebar-collections" aria-label={t("Recording collections")}>
        <div
          data-collections-root="true"
          className={`sidebar-collections-head ${dragState?.overId === "__root__" ? "is-drag-over-into" : ""}`}
        >
          <button
            type="button"
            className="sidebar-tree-toggle"
            aria-label={sectionCollapsed ? t("Expand section") : t("Collapse section")}
            aria-expanded={!sectionCollapsed}
            onClick={() => setSectionCollapsed((v) => !v)}
          >
            {sectionCollapsed ? <ChevronRight /> : <ChevronDown />}
          </button>
          <small>{t("Collections")}</small>
          <span className="sidebar-group-actions">
            {parentFolderIds.length > 0 && (
              <button
                type="button"
                className="sidebar-group-action"
                title={anyCollapsed ? t("Expand all folders") : t("Collapse all folders")}
                aria-label={anyCollapsed ? t("Expand all folders") : t("Collapse all folders")}
                onClick={() => { setSectionCollapsed(false); toggleAll(); }}
              >
                {anyCollapsed ? <ChevronRight /> : <ChevronDown />}
              </button>
            )}
            <button
              type="button"
              className="sidebar-group-action"
              title={t("New collection")}
              aria-label={t("New collection")}
              onClick={() => setCreating({ parentId: null })}
            >
              <Plus />
            </button>
          </span>
        </div>
        {!sectionCollapsed &&
          (collections.length > 0 ? (
            renderNodes(null, 0)
          ) : (
            <button
              type="button"
              className="sidebar-collections-empty"
              onClick={() => setCreating({ parentId: null })}
            >
              <FolderPlus aria-hidden="true" />
              <span>{t("New collection")}</span>
            </button>
          ))}
      </nav>
      {creating && (
        <CollectionNameDialog
          title={creating.parentName ? t('New subfolder in "{name}"', { name: creating.parentName }) : t("New collection")}
          onClose={() => setCreating(null)}
          onSubmit={async (name) => {
            const created = await knowledgeApi.createCollection(name, "", creating.parentId);
            if (creating.parentId) setCollapsedFolders((prev) => ({ ...prev, [creating.parentId!]: false }));
            window.dispatchEvent(new Event(COLLECTIONS_EVENT));
            navigate(`/recordings?collection=${created.id}`);
          }}
        />
      )}
    </>
  );
}
