import {
  useState,
  useRef,
  useCallback,
  useEffect,
  useLayoutEffect,
  type ReactNode,
} from "react";

interface Tab {
  id: string;
  label: string;
  content: ReactNode;
  closable?: boolean;
}

interface Props {
  tabs: Tab[];
  activeTab?: string;
  onTabChange?: (id: string) => void;
  onClose?: (id: string) => void;
  onReorder?: (fromIndex: number, toIndex: number) => void;
  /**
   * When true, all tab contents stay mounted (hidden with CSS)
   * instead of being unmounted when inactive. This avoids
   * aborting async operations (e.g. PDF.js worker tasks).
   *
   * Hidden panes use `visibility: hidden` + `position: absolute`
   * instead of `display: none`, ensuring child components (e.g.
   * PDF viewer canvas elements) retain their dimensions and never
   * trigger resize-triggered re-renders. This also preserves
   * scroll positions across tab switches.
   */
  keepMounted?: boolean;
  /**
   * Optional actions rendered at the right end of the tab nav row,
   * after the horizontal scroll controls.
   */
  navActions?: ReactNode;
}

export default function Tabs({
  tabs,
  activeTab: controlledActiveTab,
  onTabChange,
  onClose,
  onReorder,
  keepMounted,
  navActions,
}: Props) {
  const [internalActiveId, setInternalActiveId] = useState(tabs[0]?.id || "");

  const isControlled = controlledActiveTab !== undefined;
  const activeId = isControlled ? controlledActiveTab : internalActiveId;

  const handleTabClick = useCallback(
    (id: string) => {
      if (isControlled) {
        onTabChange?.(id);
      } else {
        setInternalActiveId(id);
      }
    },
    [isControlled, onTabChange],
  );

  /* ── Horizontal overflow / scroll controls ─────────────────── */
  const navRef = useRef<HTMLElement>(null);
  const [overflow, setOverflow] = useState(false);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);

  const updateScrollState = useCallback(() => {
    const nav = navRef.current;
    if (!nav) return;
    const overflowing = nav.scrollWidth > nav.clientWidth + 1;
    setOverflow(overflowing);
    setCanScrollLeft(overflowing && nav.scrollLeft > 1);
    setCanScrollRight(
      overflowing && nav.scrollLeft + nav.clientWidth < nav.scrollWidth - 1,
    );
  }, []);

  const scrollByTabs = useCallback(
    (dir: number) => {
      const nav = navRef.current;
      if (!nav) return;
      const step = Math.max(80, Math.floor(nav.clientWidth * 0.6));
      const max = Math.max(0, nav.scrollWidth - nav.clientWidth);
      nav.scrollLeft = Math.min(
        max,
        Math.max(0, nav.scrollLeft + dir * step),
      );
      updateScrollState();
    },
    [updateScrollState],
  );

  useLayoutEffect(() => {
    updateScrollState();
  }, [tabs.length, updateScrollState]);

  useEffect(() => {
    const nav = navRef.current;
    if (!nav) return;

    const observer = new ResizeObserver(() => updateScrollState());
    observer.observe(nav);
    window.addEventListener("resize", updateScrollState);
    nav.addEventListener("scroll", updateScrollState);

    return () => {
      observer.disconnect();
      window.removeEventListener("resize", updateScrollState);
      nav.removeEventListener("scroll", updateScrollState);
    };
  }, [updateScrollState]);

  // Convert vertical wheel gestures into horizontal scrolling only while
  // the tab strip actually overflows. Horizontal deltaX falls through to
  // native `overflow-x: auto` behavior.
  useEffect(() => {
    const nav = navRef.current;
    if (!nav || !overflow) return;

    const handleWheel = (e: WheelEvent) => {
      if (
        Math.abs(e.deltaY) >= Math.abs(e.deltaX) &&
        e.deltaY !== 0
      ) {
        e.preventDefault();
        nav.scrollLeft += e.deltaY;
        updateScrollState();
      }
    };

    nav.addEventListener("wheel", handleWheel, { passive: false });
    return () => nav.removeEventListener("wheel", handleWheel);
  }, [overflow, updateScrollState]);

  // Keep the active tab visible on initial restore and on selection changes.
  useEffect(() => {
    if (!overflow) return;
    const nav = navRef.current;
    if (!nav) return;
    const activeTab = nav.querySelector<HTMLElement>(
      ".tabs-tab-wrap.active .tabs-tab",
    );
    activeTab?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [overflow, activeId, tabs.length]);

  /* ── Drag-and-drop reorder ─────────────────────────────────── */
  const dragIndexRef = useRef<number | null>(null);

  const handleDragStart = useCallback((e: React.DragEvent, index: number) => {
    dragIndexRef.current = index;
    e.dataTransfer.effectAllowed = "move";
    // Needed for Firefox
    e.dataTransfer.setData("text/plain", String(index));
  }, []);

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
  }, []);

  const handleDrop = useCallback(
    (e: React.DragEvent, toIndex: number) => {
      e.preventDefault();
      const fromIndex = dragIndexRef.current;
      if (fromIndex !== null && fromIndex !== toIndex && onReorder) {
        onReorder(fromIndex, toIndex);
      }
      dragIndexRef.current = null;
    },
    [onReorder],
  );

  const handleDragEnd = useCallback(() => {
    dragIndexRef.current = null;
  }, []);

  return (
    <div className="tabs">
      <div className="tabs-nav-wrap">
        {overflow && (
          <button
            type="button"
            className="tabs-nav-scroll-btn tabs-nav-scroll-btn--left"
            aria-label="Scroll tabs left"
            title="Scroll tabs left"
            disabled={!canScrollLeft}
            onClick={() => scrollByTabs(-1)}
          >
            &#8249;
          </button>
        )}
        <div
          className={
            "tabs-nav-viewport" +
            (canScrollLeft ? " tabs-nav-viewport--fade-left" : "") +
            (canScrollRight ? " tabs-nav-viewport--fade-right" : "")
          }
        >
          <nav
            ref={navRef}
            className={`tabs-nav ${overflow ? "tabs-nav--scrollable" : ""}`}
          >
            {tabs.map((tab, index) => (
              <div
                key={tab.id}
                className={`tabs-tab-wrap ${activeId === tab.id ? "active" : ""}`}
                draggable={!!onReorder}
                onDragStart={(e) => handleDragStart(e, index)}
                onDragOver={handleDragOver}
                onDrop={(e) => handleDrop(e, index)}
                onDragEnd={handleDragEnd}
              >
                <button
                  className={`tabs-tab ${activeId === tab.id ? "active" : ""}`}
                  onClick={() => handleTabClick(tab.id)}
                  onFocus={(e) => {
                    if (overflow) {
                      e.currentTarget.scrollIntoView({
                        block: "nearest",
                        inline: "nearest",
                      });
                    }
                  }}
                >
                  {tab.label}
                </button>
                {tab.closable && onClose && (
                  <button
                    className="tabs-tab-close"
                    title="Close tab"
                    onClick={(e) => {
                      e.stopPropagation();
                      onClose(tab.id);
                    }}
                  >
                    &times;
                  </button>
                )}
              </div>
            ))}
          </nav>
        </div>
        {overflow && (
          <button
            type="button"
            className="tabs-nav-scroll-btn tabs-nav-scroll-btn--right"
            aria-label="Scroll tabs right"
            title="Scroll tabs right"
            disabled={!canScrollRight}
            onClick={() => scrollByTabs(1)}
          >
            &#8250;
          </button>
        )}
        {navActions != null && (
          <div className="tabs-nav-actions">{navActions}</div>
        )}
      </div>
      <div className="tabs-content">
        {keepMounted
          ? tabs.map((tab) => (
              <div
                key={tab.id}
                className={
                  activeId === tab.id
                    ? "tab-pane tab-pane--active"
                    : "tab-pane tab-pane--hidden"
                }
              >
                {tab.content}
              </div>
            ))
          : tabs.find((t) => t.id === activeId)?.content}
      </div>
    </div>
  );
}
