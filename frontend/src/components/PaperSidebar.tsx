import { useEffect, type ReactNode } from "react";
import ResizableHandle from "./ResizableHandle";
import { useNarrowPaperLayout } from "../useNarrowPaperLayout";

interface Props {
  /** Whether the sidebar is expanded. */
  open?: boolean;
  /** Width of the docked sidebar in pixels. */
  width?: number;
  onResize?: (delta: number) => void;
  onOpen?: () => void;
  onClose?: () => void;
  onToggle?: () => void;
  children?: ReactNode;
}

function PanelIcon({ collapsed }: { collapsed: boolean }) {
  return (
    <svg
      className="paper-sidebar-icon"
      viewBox="0 0 16 16"
      width="16"
      height="16"
      aria-hidden="true"
      focusable="false"
    >
      <rect
        x="1.5"
        y="2"
        width="13"
        height="12"
        rx="1.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.25"
      />
      <line
        x1={collapsed ? "6" : "10"}
        y1="2"
        x2={collapsed ? "6" : "10"}
        y2="14"
        stroke="currentColor"
        strokeWidth="1.25"
      />
      <path
        d={
          collapsed
            ? "M8.5 6 L10.5 8 L8.5 10"
            : "M8.75 6 L6.75 8 L8.75 10"
        }
        fill="none"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * Presentational shell for the paper-detail sidebar. It owns the resize
 * handle, the sidebar header/toggle, and the closed-state reopen button, while
 * open state and width are controlled by the parent.
 */
export default function PaperSidebar({
  open = true,
  width = 380,
  onResize,
  onOpen,
  onClose,
  onToggle,
  children,
}: Props) {
  const isNarrow = useNarrowPaperLayout();
  const handleClose = onClose ?? onToggle;
  const handleOpen = onOpen ?? onToggle;

  // Only listen for Escape while the narrow drawer is actually open so other
  // keyboard shortcuts keep working in wide/closed layouts.
  useEffect(() => {
    if (!isNarrow || !open || !handleClose) return;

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
      handleClose();
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isNarrow, open, handleClose]);

  if (!open) {
    return (
      <button
        type="button"
        className="paper-sidebar-reopen"
        aria-label="Show sidebar"
        title="Show sidebar"
        onClick={handleOpen}
      >
        <PanelIcon collapsed />
      </button>
    );
  }

  if (isNarrow) {
    return (
      <>
        <button
          type="button"
          className="paper-sidebar-backdrop"
          aria-label="Dismiss sidebar"
          title="Dismiss sidebar"
          onClick={handleClose}
        />
        <div
          className="paper-tab-sidebar paper-tab-sidebar--drawer"
          data-layout="drawer"
          style={{ width, maxWidth: "100%" }}
        >
          <div className="paper-tab-sidebar-header">
            <button
              type="button"
              className="paper-sidebar-toggle"
              aria-label="Hide sidebar"
              title="Hide sidebar"
              onClick={handleClose}
            >
              <PanelIcon collapsed={false} />
            </button>
          </div>
          {children}
        </div>
      </>
    );
  }

  return (
    <>
      <ResizableHandle
        onResize={onResize ?? (() => {})}
        onDblClick={onToggle ?? handleClose}
      />
      <div className="paper-tab-sidebar" style={{ width }}>
        <div className="paper-tab-sidebar-header">
          <button
            type="button"
            className="paper-sidebar-toggle"
            aria-label="Hide sidebar"
            title="Hide sidebar"
            onClick={handleClose}
          >
            <PanelIcon collapsed={false} />
          </button>
        </div>
        {children}
      </div>
    </>
  );
}
