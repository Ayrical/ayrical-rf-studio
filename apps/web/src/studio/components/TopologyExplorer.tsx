import {
  Box,
  ChevronDown,
  ChevronRight,
  CircleDot,
  EthernetPort,
  Layers3,
  Network,
  Plus,
  Radio,
  Router,
  TowerControl,
} from "lucide-react";
import {
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { nodeStatusLabel } from "../domain/enumLabels";
import {
  buildTreeNodes,
  type EquipmentSummary,
  type IpPrefixSummary,
  type LinkSort,
  type SectionId,
  type SiteSort,
  type TreeNode,
} from "../domain/topologyTree";
import type { UnitSystem } from "../domain/units";
import type { PlannedLink, Selection, Site } from "../types";
import "./TopologyExplorer.css";

interface TopologyExplorerProps {
  sites: Site[];
  links: PlannedLink[];
  selection: Selection;
  unitSystem?: UnitSystem;
  search: string;
  onSelect: (selection: Selection) => void;
  onAddSite?: () => void;
  onPlanLink?: () => void;
  onManageNetworks?: () => void;
  onManageInventory?: () => void;
  ipNetworkCount?: number;
  inventoryCount?: number;
  rfLinkCount?: number;
  ipPrefixes?: IpPrefixSummary[];
  equipment?: EquipmentSummary[];
  documentSaved?: boolean;
  /** Footer persistence summary; defaults to the cloud wording derived from `documentSaved`. */
  documentStatus?: string;
  scenarioName?: string;
  scenarioState?: "draft" | "in-review" | "approved" | "archived";
}

// Uniform row geometry keeps windowing math and scrollbar height exact and keeps
// keyboard navigation aligned to the scroll offset. MUST match --tx-row-h in the
// stylesheet.
const ROW_HEIGHT = 34;
const OVERSCAN = 6;
// Below this many visible rows the whole tree renders; above it we window. The
// threshold also keeps the common (small-project) case free of windowing edge
// cases and fully present for assistive tech that ignores our roving model.
const VIRTUALIZE_THRESHOLD = 200;
// Fallback used before the container is measured and in non-layout test
// environments so navigation and windowing stay deterministic.
const FALLBACK_VIEWPORT = 480;
const TYPEAHEAD_RESET_MS = 600;

const EXPANDED_STORAGE_KEY = "rfstudio.explorer.expanded";
const SITE_SORT_STORAGE_KEY = "rfstudio.explorer.siteSort";
const LINK_SORT_STORAGE_KEY = "rfstudio.explorer.linkSort";

function readSession<T>(key: string, fallback: T, guard: (value: unknown) => value is T): T {
  try {
    const raw = sessionStorage.getItem(key);
    if (raw === null) return fallback;
    const parsed = JSON.parse(raw);
    return guard(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function writeSession(key: string, value: unknown): void {
  try {
    sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Session storage is a nice-to-have; ignore quota/availability failures.
  }
}

const isExpandedMap = (value: unknown): value is Record<string, boolean> =>
  typeof value === "object" &&
  value !== null &&
  Object.values(value).every((entry) => typeof entry === "boolean");
const isSiteSort = (value: unknown): value is SiteSort =>
  value === "name" || value === "code" || value === "status";
const isLinkSort = (value: unknown): value is LinkSort =>
  value === "name" || value === "frequency" || value === "distance";

function scenarioStateLabel(state: "draft" | "in-review" | "approved" | "archived"): string {
  return state === "in-review" ? "In review" : `${state[0]?.toUpperCase() ?? ""}${state.slice(1)}`;
}

function StatusDot({ status }: { status: "online" | "planned" }) {
  return (
    <span
      className={`status-dot status-dot--${status}`}
      role="img"
      // #124: announce the display label, not the stored discriminant — "online status"
      // both leaked an internal value and claimed reachability the app never checks.
      aria-label={`${nodeStatusLabel(status)} site`}
    />
  );
}

const SITE_SORT_OPTIONS: ReadonlyArray<{ value: SiteSort; label: string }> = [
  { value: "name", label: "Name" },
  { value: "code", label: "Code" },
  { value: "status", label: "Status" },
];
const LINK_SORT_OPTIONS: ReadonlyArray<{ value: LinkSort; label: string }> = [
  { value: "name", label: "Name" },
  { value: "frequency", label: "Frequency" },
  { value: "distance", label: "Distance" },
];

function SectionGlyph({ section }: { section: SectionId }) {
  const size = 15;
  if (section === "sites") return <TowerControl size={size} />;
  if (section === "links") return <EthernetPort size={size} />;
  if (section === "ipNetworks") return <Network size={size} />;
  return <Box size={size} />;
}

export function TopologyExplorer({
  sites,
  links,
  selection,
  unitSystem = "metric",
  search,
  onSelect,
  onAddSite,
  onPlanLink,
  onManageNetworks,
  onManageInventory,
  ipNetworkCount = 0,
  inventoryCount = 0,
  rfLinkCount = links.length,
  ipPrefixes = [],
  equipment = [],
  documentSaved = false,
  documentStatus,
  scenarioName = "Planning scenario",
  scenarioState = "draft",
}: TopologyExplorerProps) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>(() =>
    readSession(EXPANDED_STORAGE_KEY, {}, isExpandedMap),
  );
  const [siteSort, setSiteSort] = useState<SiteSort>(() =>
    readSession(SITE_SORT_STORAGE_KEY, "name", isSiteSort),
  );
  const [linkSort, setLinkSort] = useState<LinkSort>(() =>
    readSession(LINK_SORT_STORAGE_KEY, "name", isLinkSort),
  );
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewport, setViewport] = useState(FALLBACK_VIEWPORT);

  const scrollRef = useRef<HTMLDivElement>(null);
  const scrollTopRef = useRef(0);
  const shouldFocusRef = useRef(false);
  const revealedSelectionRef = useRef<string | undefined>(undefined);
  const typeaheadRef = useRef<{ buffer: string; timer: number }>({ buffer: "", timer: 0 });

  const nodes = useMemo(
    () =>
      finalizeSets(
        buildTreeNodes({
          sites,
          links,
          ipPrefixes,
          equipment,
          linkTotal: rfLinkCount,
          ipNetworkTotal: ipNetworkCount,
          inventoryTotal: inventoryCount,
          search,
          siteSort,
          linkSort,
          expanded,
          unitSystem,
        }),
      ),
    [
      sites,
      links,
      ipPrefixes,
      equipment,
      rfLinkCount,
      ipNetworkCount,
      inventoryCount,
      search,
      siteSort,
      linkSort,
      expanded,
      unitSystem,
    ],
  );
  const nodesRef = useRef(nodes);
  nodesRef.current = nodes;

  const navNodes = useMemo(() => nodes.filter((node) => node.focusable), [nodes]);

  // Measure the viewport so windowing tracks real layout; falls back when the
  // environment reports no layout (e.g. jsdom).
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => setViewport(el.clientHeight || FALLBACK_VIEWPORT);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const total = nodes.length;
  const virtualize = total > VIRTUALIZE_THRESHOLD;
  const startIndex = virtualize ? Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN) : 0;
  const endIndex = virtualize
    ? Math.min(total, Math.ceil((scrollTop + viewport) / ROW_HEIGHT) + OVERSCAN)
    : total;
  const windowNodes = nodes.slice(startIndex, endIndex);

  // Reveal a node (adjusting the window when virtualized) and mark it active.
  const revealNode = useCallback((key: string) => {
    const idx = nodesRef.current.findIndex((node) => node.key === key);
    if (idx < 0) return;
    const el = scrollRef.current;
    const view = el?.clientHeight || FALLBACK_VIEWPORT;
    const rowTop = idx * ROW_HEIGHT;
    const rowBottom = rowTop + ROW_HEIGHT;
    let next = scrollTopRef.current;
    if (rowTop < next) next = rowTop;
    else if (rowBottom > next + view) next = rowBottom - view;
    if (next !== scrollTopRef.current) {
      scrollTopRef.current = next;
      setScrollTop(next);
    }
    setActiveKey(key);
  }, []);

  // After the active node changes (and its window slice renders), sync the DOM
  // scroll offset and move focus if the change came from keyboard/type-ahead.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !activeKey) return;
    if (Math.abs(el.scrollTop - scrollTop) > 0.5) el.scrollTop = scrollTop;
    if (shouldFocusRef.current) {
      const target = el.querySelector(`[data-node-key="${CSS.escape(activeKey)}"]`);
      if (target instanceof HTMLElement) target.focus();
      shouldFocusRef.current = false;
    }
  }, [activeKey, scrollTop]);

  const toggleExpand = useCallback((key: string, open: boolean) => {
    setExpanded((prev) => {
      const next = { ...prev, [key]: open };
      writeSession(EXPANDED_STORAGE_KEY, next);
      return next;
    });
  }, []);

  const changeSiteSort = useCallback((value: SiteSort) => {
    setSiteSort(value);
    writeSession(SITE_SORT_STORAGE_KEY, value);
  }, []);
  const changeLinkSort = useCallback((value: LinkSort) => {
    setLinkSort(value);
    writeSession(LINK_SORT_STORAGE_KEY, value);
  }, []);

  // A selection made on the map or in another panel must be visible here too.
  // Large imports window most rows out of the DOM, so changing aria-selected is
  // insufficient: reveal the row and update the virtualized slice around it.
  useEffect(() => {
    const selectionKey = `${selection.kind}:${selection.id}`;
    const selectionChanged = revealedSelectionRef.current !== selectionKey;
    revealedSelectionRef.current = selectionKey;
    const selectedSection =
      selection.kind === "site"
        ? "section:sites"
        : selection.kind === "link"
          ? "section:links"
          : undefined;
    if (selectionChanged && selectedSection && expanded[selectedSection] === false) {
      toggleExpand(selectedSection, true);
      return;
    }
    const selected = navNodes.find((node) => node.selection && node.selection.id === selection.id);
    if (selected) {
      revealNode(selected.key);
      return;
    }
    setActiveKey((current) => {
      if (current && navNodes.some((node) => node.key === current)) return current;
      return navNodes.find((node) => node.selection)?.key ?? navNodes[0]?.key ?? null;
    });
  }, [expanded, navNodes, revealNode, selection.id, selection.kind, toggleExpand]);

  const activate = useCallback(
    (node: TreeNode) => {
      if (node.kind === "section" && node.sectionId) {
        toggleExpand(node.key, !node.expanded);
        return;
      }
      if (node.kind === "manage") {
        if (node.sectionId === "ipNetworks") onManageNetworks?.();
        else if (node.sectionId === "inventory") onManageInventory?.();
        return;
      }
      if (node.kind === "action" && node.key === "action:plan-link") {
        onPlanLink?.();
        return;
      }
      if (node.selection) onSelect(node.selection);
    },
    [onManageNetworks, onManageInventory, onPlanLink, onSelect, toggleExpand],
  );

  const focusByKey = useCallback(
    (key: string) => {
      shouldFocusRef.current = true;
      revealNode(key);
    },
    [revealNode],
  );

  const handleTypeahead = useCallback(
    (char: string) => {
      const state = typeaheadRef.current;
      window.clearTimeout(state.timer);
      state.buffer += char.toLowerCase();
      state.timer = window.setTimeout(() => {
        state.buffer = "";
      }, TYPEAHEAD_RESET_MS);

      const list = navNodes;
      const startAt = Math.max(
        0,
        list.findIndex((node) => node.key === activeKey),
      );
      // Search from just after the active node, wrapping around, so repeated
      // presses cycle through matches — even ones outside the current window.
      const order =
        state.buffer.length === 1
          ? [...list.slice(startAt + 1), ...list.slice(0, startAt + 1)]
          : [...list.slice(startAt), ...list.slice(0, startAt)];
      const match = order.find((node) => node.label.toLowerCase().startsWith(state.buffer));
      if (match) focusByKey(match.key);
    },
    [activeKey, focusByKey, navNodes],
  );

  const onKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      const currentIndex = navNodes.findIndex((node) => node.key === activeKey);
      const current = currentIndex >= 0 ? navNodes[currentIndex] : undefined;

      switch (event.key) {
        case "ArrowDown": {
          event.preventDefault();
          const next = navNodes[Math.min(navNodes.length - 1, currentIndex + 1)];
          if (next) focusByKey(next.key);
          return;
        }
        case "ArrowUp": {
          event.preventDefault();
          const prev = navNodes[Math.max(0, currentIndex - 1)];
          if (prev) focusByKey(prev.key);
          return;
        }
        case "Home": {
          event.preventDefault();
          const first = navNodes[0];
          if (first) focusByKey(first.key);
          return;
        }
        case "End": {
          event.preventDefault();
          const last = navNodes[navNodes.length - 1];
          if (last) focusByKey(last.key);
          return;
        }
        case "ArrowRight": {
          event.preventDefault();
          if (!current) return;
          if (current.expandable && !current.expanded) {
            toggleExpand(current.key, true);
          } else if (current.expandable && current.expanded) {
            const child = navNodes[currentIndex + 1];
            if (child && child.parentKey === current.key) focusByKey(child.key);
          }
          return;
        }
        case "ArrowLeft": {
          event.preventDefault();
          if (!current) return;
          if (current.expandable && current.expanded) {
            toggleExpand(current.key, false);
          } else if (current.parentKey) {
            focusByKey(current.parentKey);
          }
          return;
        }
        case "Enter":
        case " ": {
          event.preventDefault();
          if (current) activate(current);
          return;
        }
        default: {
          if (
            event.key.length === 1 &&
            !event.ctrlKey &&
            !event.metaKey &&
            !event.altKey &&
            /\S/.test(event.key)
          ) {
            event.preventDefault();
            handleTypeahead(event.key);
          }
        }
      }
    },
    [activate, activeKey, focusByKey, handleTypeahead, navNodes, toggleExpand],
  );

  // Click and focus are delegated to the role=tree container (mirroring the
  // keyboard delegation), so individual rows carry no interactive handlers and
  // stay pure presentation within the roving-tabindex model.
  const nodeFromEvent = useCallback((target: EventTarget | null): TreeNode | undefined => {
    if (!(target instanceof HTMLElement)) return undefined;
    const key = target.closest("[data-node-key]")?.getAttribute("data-node-key");
    return key ? nodesRef.current.find((node) => node.key === key) : undefined;
  }, []);

  const onTreeClick = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      const node = nodeFromEvent(event.target);
      if (node && node.kind !== "empty") activate(node);
    },
    [activate, nodeFromEvent],
  );

  const onTreeFocus = useCallback(
    (event: ReactFocusEvent<HTMLDivElement>) => {
      const node = nodeFromEvent(event.target);
      if (!node?.focusable) return;
      scrollTopRef.current = scrollRef.current?.scrollTop ?? scrollTopRef.current;
      setActiveKey(node.key);
    },
    [nodeFromEvent],
  );

  const selectedKey = useMemo(() => {
    const node = nodes.find((entry) => entry.selection && entry.selection.id === selection.id);
    return node?.key ?? null;
  }, [nodes, selection.id]);

  const filterActive = search.trim().length > 0;

  return (
    <aside className="topology-panel" aria-label="Network topology explorer">
      <div className="panel-heading">
        <div>
          <span className="eyebrow">Network</span>
          <h2>Topology</h2>
        </div>
        <div className="panel-heading__actions">
          <button
            type="button"
            className="icon-button"
            aria-label="Add network object"
            onClick={onAddSite}
          >
            <Plus size={16} />
          </button>
        </div>
      </div>

      {filterActive ? (
        <p className="tx-filter-summary" aria-live="polite">
          {matchSummary(nodes)}
        </p>
      ) : null}

      <div
        ref={scrollRef}
        className="tx-scroll"
        role="tree"
        aria-label="Project objects"
        aria-multiselectable="false"
        onScroll={(event) => {
          const value = event.currentTarget.scrollTop;
          scrollTopRef.current = value;
          setScrollTop(value);
        }}
        onKeyDown={onKeyDown}
        onClick={onTreeClick}
        onFocus={onTreeFocus}
      >
        <div className="tx-sizer" style={{ height: total * ROW_HEIGHT }}>
          {windowNodes.map((node, offset) => {
            const index = startIndex + offset;
            return (
              <TreeRow
                key={node.key}
                node={node}
                index={index}
                isActive={node.key === activeKey}
                isSelected={node.key === selectedKey}
                siteSort={siteSort}
                linkSort={linkSort}
                onSiteSort={changeSiteSort}
                onLinkSort={changeLinkSort}
                onToggle={toggleExpand}
              />
            );
          })}
        </div>
      </div>

      <div className="topology-summary">
        <div className="topology-summary__icon">
          <Layers3 size={16} />
        </div>
        <div>
          <strong>{scenarioName}</strong>
          <span>
            <CircleDot size={11} /> {scenarioStateLabel(scenarioState)} ·{" "}
            {documentStatus ?? (documentSaved ? "saved to cloud" : "cloud save pending")}
          </span>
        </div>
      </div>
    </aside>
  );
}

interface TreeRowProps {
  node: TreeNode;
  index: number;
  isActive: boolean;
  isSelected: boolean;
  siteSort: SiteSort;
  linkSort: LinkSort;
  onSiteSort: (value: SiteSort) => void;
  onLinkSort: (value: LinkSort) => void;
  onToggle: (key: string, open: boolean) => void;
}

function TreeRow({
  node,
  index,
  isActive,
  isSelected,
  siteSort,
  linkSort,
  onSiteSort,
  onLinkSort,
  onToggle,
}: TreeRowProps) {
  const isEmpty = node.kind === "empty";
  const indent = 8 + (node.level - 1) * 15;
  // Sections carry an explicit accessible name so the trailing sort <select>'s
  // value does not leak into it — keeping the name a stable "Sites 2".
  const ariaLabel =
    node.kind === "section" && node.matchCount !== undefined
      ? node.totalCount !== undefined && node.matchCount !== node.totalCount
        ? `${node.label} ${node.matchCount} of ${node.totalCount}`
        : `${node.label} ${node.matchCount}`
      : undefined;

  return (
    <div
      role="treeitem"
      data-node-key={node.key}
      aria-label={ariaLabel}
      aria-level={node.level}
      aria-setsize={node.setSize}
      aria-posinset={node.posInSet}
      aria-expanded={node.expandable ? node.expanded : undefined}
      aria-selected={node.selection ? isSelected : undefined}
      aria-disabled={isEmpty ? true : undefined}
      tabIndex={isEmpty ? undefined : isActive ? 0 : -1}
      className={rowClassName(node, isSelected)}
      style={{ top: index * ROW_HEIGHT, paddingLeft: indent }}
    >
      <span className="tx-row__lead">
        {node.expandable ? (
          <button
            type="button"
            className="tx-twisty"
            tabIndex={-1}
            aria-hidden="true"
            onClick={(event) => {
              event.stopPropagation();
              onToggle(node.key, !node.expanded);
            }}
          >
            {node.expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          </button>
        ) : (
          <span className="tx-twisty tx-twisty--empty" aria-hidden="true" />
        )}
        <RowGlyph node={node} />
      </span>

      <span className="tx-row__label">
        <span className="tx-row__title" title={node.label}>
          {node.label}
        </span>
        {node.detail ? <span className="tx-row__detail">{node.detail}</span> : null}
      </span>

      {node.kind === "section" && node.matchCount !== undefined ? (
        <span className="tx-row__count">
          {node.totalCount !== undefined && node.matchCount !== node.totalCount
            ? `${node.matchCount}/${node.totalCount}`
            : node.matchCount}
        </span>
      ) : null}

      {node.sectionId === "sites" ? (
        <SortSelect
          label="Sort sites"
          value={siteSort}
          options={SITE_SORT_OPTIONS}
          onChange={onSiteSort}
        />
      ) : null}
      {node.sectionId === "links" ? (
        <SortSelect
          label="Sort links"
          value={linkSort}
          options={LINK_SORT_OPTIONS}
          onChange={onLinkSort}
        />
      ) : null}
    </div>
  );
}

function RowGlyph({ node }: { node: TreeNode }) {
  switch (node.kind) {
    case "section":
      return node.sectionId ? <SectionGlyph section={node.sectionId} /> : null;
    case "site":
      return <StatusDot status={(node.status as "online" | "planned") ?? "planned"} />;
    case "device":
      return node.deviceIndex === 0 ? <Radio size={14} /> : <Router size={14} />;
    case "link":
      return <span className="link-swatch" />;
    case "ipPrefix":
      return <Network size={14} />;
    case "equipment":
      return <Box size={14} />;
    case "action":
      return <Plus size={14} />;
    default:
      return <span className="tx-glyph--spacer" aria-hidden="true" />;
  }
}

function SortSelect<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: ReadonlyArray<{ value: T; label: string }>;
  onChange: (value: T) => void;
}) {
  return (
    <select
      className="tx-sort"
      tabIndex={-1}
      aria-label={label}
      value={value}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
      onChange={(event) => onChange(event.target.value as T)}
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
}

function rowClassName(node: TreeNode, isSelected: boolean): string {
  const classes = ["tx-row", `tx-row--${node.kind}`];
  if (isSelected) classes.push("is-selected");
  return classes.join(" ");
}

function matchSummary(nodes: TreeNode[]): string {
  const parts: string[] = [];
  for (const node of nodes) {
    if (node.kind !== "section") continue;
    if (node.sectionId === "sites") {
      parts.push(`${node.matchCount} of ${node.totalCount} sites`);
    } else if (node.sectionId === "links") {
      parts.push(`${node.matchCount} of ${node.totalCount} links`);
    }
  }
  return parts.join(" · ");
}

/** Populate aria-posinset/aria-setsize within each parent group (root = sections). */
function finalizeSets(nodes: TreeNode[]): TreeNode[] {
  const counts = new Map<string, number>();
  for (const node of nodes) {
    const parent = node.parentKey ?? "root";
    counts.set(parent, (counts.get(parent) ?? 0) + 1);
  }
  const seen = new Map<string, number>();
  return nodes.map((node) => {
    const parent = node.parentKey ?? "root";
    const pos = (seen.get(parent) ?? 0) + 1;
    seen.set(parent, pos);
    return { ...node, posInSet: pos, setSize: counts.get(parent) ?? 1 };
  });
}
