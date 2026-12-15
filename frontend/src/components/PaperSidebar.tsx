import { useEffect, type ReactNode } from "react";
import ResizableHandle from "./ResizableHandle";
import PanelIcon from "./PanelIcon";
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
  children?: ReactNode | ((navAction: ReactNode) => ReactNode);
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
  const toggleButton = (
    <button
      type="button"
      className="paper-sidebar-toggle"
      aria-label="Hide sidebar"
      title="Hide sidebar"
      onClick={handleClose}
    >
      <PanelIcon collapsed={false} />
    </button>
  );
  const content =
    typeof children === "function" ? children(toggleButton) : children;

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
          {content}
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
        {content}
      </div>
    </>
  );
}
