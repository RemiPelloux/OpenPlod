import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactElement } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import {
  Bell,
  Bluetooth,
  ChevronLeft,
  ChevronRight,
  FileText,
  Folder,
  FolderHeart,
  HardDrive,
  Home,
  Mic,
  Moon,
  NotebookPen,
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
import { COLLECTIONS_EVENT } from "./RecordingCollections";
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

const SIDEBAR_ORDER_KEY = "openplod.sidebar.order";
const SIDEBAR_COLLAPSED_KEY = "openplod.sidebar.collapsed";

function loadSidebarOrder(): string[] {
  try {
    const raw = localStorage.getItem(SIDEBAR_ORDER_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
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
  const sidebarPane = useResizableWidth("sidebar", 230, 170, 420);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(loadSidebarCollapsed);
  const [navOrder, setNavOrder] = useState<string[]>(loadSidebarOrder);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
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
  const orderedDesktopNav = (() => {
    const items = desktopNav();
    if (!navOrder.length) return items;
    const byId = new Map(items.map((item) => [item.id, item]));
    const result: DesktopNavItem[] = [];
    for (const id of navOrder) {
      const found = byId.get(id);
      if (found) {
        result.push(found);
        byId.delete(id);
      }
    }
    for (const remaining of byId.values()) result.push(remaining);
    return result;
  })();
  const reorderNav = (sourceId: string, targetId: string) => {
    if (!sourceId || sourceId === targetId) return;
    const ids = orderedDesktopNav.map((item) => item.id);
    const from = ids.indexOf(sourceId);
    const to = ids.indexOf(targetId);
    if (from === -1 || to === -1) return;
    ids.splice(from, 1);
    ids.splice(to, 0, sourceId);
    setNavOrder(ids);
    try {
      localStorage.setItem(SIDEBAR_ORDER_KEY, JSON.stringify(ids));
    } catch {
      /* ignore unavailable storage */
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
          <nav className="sidebar-nav" aria-label={t("Main navigation")}>
            {orderedDesktopNav.map(({ id, to, icon: Icon, label, end }) => {
              const isActive = end
                ? location.pathname === to
                : location.pathname === to || location.pathname.startsWith(`${to}/`);
              const active = isActive && !(to === "/recordings" && libraryView);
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
                  aria-current={active ? "page" : undefined}
                  draggable
                  onDragStart={(event) => {
                    setDraggingId(id);
                    event.dataTransfer.effectAllowed = "move";
                    event.dataTransfer.setData("text/plain", id);
                  }}
                  onDragOver={(event) => {
                    if (!draggingId || draggingId === id) return;
                    event.preventDefault();
                    event.dataTransfer.dropEffect = "move";
                    if (dragOverId !== id) setDragOverId(id);
                  }}
                  onDragLeave={() => {
                    if (dragOverId === id) setDragOverId(null);
                  }}
                  onDrop={(event) => {
                    event.preventDefault();
                    const sourceId = draggingId || event.dataTransfer.getData("text/plain");
                    reorderNav(sourceId, id);
                    setDraggingId(null);
                    setDragOverId(null);
                  }}
                  onDragEnd={() => {
                    setDraggingId(null);
                    setDragOverId(null);
                  }}
                  className={`nav-item ${active ? "active" : ""} ${draggingId === id ? "is-dragging" : ""} ${dragOverId === id ? "is-drag-over" : ""}`}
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
          <div className="sidebar-actions">
            <SidebarTip collapsed={sidebarCollapsed} label={t("Starred")}>
              <Link
                to="/recordings?view=starred"
                aria-current={libraryView === 'starred' ? 'page' : undefined}
                className={`nav-item ${libraryView === "starred" ? "active" : ""}`}
              >
                <Star />
                <span>{t("Starred")}</span>
              </Link>
            </SidebarTip>
            <SidebarTip collapsed={sidebarCollapsed} label={t("Trash")}>
              <Link
                to="/recordings?view=trash"
                aria-current={libraryView === 'trash' ? 'page' : undefined}
                className={`nav-item ${libraryView === "trash" ? "active" : ""}`}
              >
                <Trash2 />
                <span>{t("Trash")}</span>
              </Link>
            </SidebarTip>
            {collections.length > 0 && (
              <nav className="sidebar-collections" aria-label={t("Recording collections")}>
                <small>{t("Collections")}</small>
                {collections.slice(0, 30).map(collection => (
                  <SidebarTip
                    key={collection.id}
                    collapsed={sidebarCollapsed}
                    label={`${collection.name} (${collection.recordingCount})`}
                  >
                    <Link
                      to={`/recordings?collection=${collection.id}`}
                      aria-current={activeCollection === collection.id ? "page" : undefined}
                      className={`nav-item ${activeCollection === collection.id ? "active" : ""}`}
                      title={sidebarCollapsed ? undefined : collection.name}
                    >
                      <Folder />
                      <span>{collection.name}</span>
                      <small className="nav-count">{collection.recordingCount}</small>
                    </Link>
                  </SidebarTip>
                ))}
              </nav>
            )}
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
    </TooltipProvider>
  );
}
