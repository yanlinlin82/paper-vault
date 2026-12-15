import { useEffect, useState, type ComponentProps } from "react";
import Sidebar from "./Sidebar";
import ResizableHandle from "./ResizableHandle";
import PanelIcon from "./PanelIcon";
import { useAutoHideLibrarySidebar } from "../useAutoHideLibrarySidebar";

type SidebarProps = ComponentProps<typeof Sidebar>;

interface Props {
  sidebarProps: SidebarProps;
  /** Docked width of the sidebar in pixels. */
  width: number;
  /** When given, the docked sidebar gets a drag handle to resize it. */
  onResize?: (delta: number) => void;
}

/**
 * Hosts the Library sidebar. In a narrow window it leaves the flow instead of
 * squeezing the paper table: a small button on the left edge reopens it as an
 * overlay drawer, dismissed by the backdrop, Escape, or picking an item.
 */
export default function LibrarySidebar({
  sidebarProps,
  width,
  onResize,
}: Props) {
  const autoHide = useAutoHideLibrarySidebar(width);
  const [drawerOpen, setDrawerOpen] = useState(false);

  // Widening the window docks the sidebar again; drop the stale drawer state.
  useEffect(() => {
    if (!autoHide) setDrawerOpen(false);
  }, [autoHide]);

  useEffect(() => {
    if (!autoHide || !drawerOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      const tagName = target?.tagName?.toLowerCase();
      if (
        tagName === "input" ||
        tagName === "textarea" ||
        tagName === "select" ||
        target?.isContentEditable
      ) {
        return;
      }
      event.preventDefault();
      setDrawerOpen(false);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [autoHide, drawerOpen]);

  if (autoHide) {
    if (!drawerOpen) {
      return (
        <button
          type="button"
          className="library-sidebar-reopen"
          aria-label="Show sidebar"
          title="Show sidebar"
          onClick={() => setDrawerOpen(true)}
        >
          <PanelIcon collapsed />
        </button>
      );
    }
    return (
      <>
        <button
          type="button"
          className="library-sidebar-backdrop"
          aria-label="Dismiss sidebar"
          title="Dismiss sidebar"
          onClick={() => setDrawerOpen(false)}
        />
        <div
          className="library-sidebar-drawer"
          style={{ width }}
          onClick={(event) => {
            const target = event.target as HTMLElement | null;
            if (target?.closest(".sidebar-item")) setDrawerOpen(false);
          }}
        >
          <Sidebar {...sidebarProps} style={{ width: "100%" }} />
        </div>
      </>
    );
  }

  return (
    <>
      <Sidebar {...sidebarProps} style={{ width }} />
      {onResize && <ResizableHandle onResize={onResize} />}
    </>
  );
}
