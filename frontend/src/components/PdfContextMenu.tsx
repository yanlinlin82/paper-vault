import type { ReactNode } from "react";

export interface PdfMenuItem {
  key: string;
  label: string;
  icon?: ReactNode;
  danger?: boolean;
  onClick: () => void;
}

interface Props {
  x: number;
  y: number;
  items: PdfMenuItem[];
  onClose: () => void;
}

const MENU_WIDTH = 190;
const ITEM_HEIGHT = 34;
const MENU_PADDING = 12;

/**
 * Floating menu for right-clicks inside the PDF viewer.
 *
 * The viewer runs in an iframe, so its right-clicks arrive as messages; this
 * component renders the menu in the parent where it can use app state and the
 * clipboard. The full-screen overlay dismisses the menu on any click, including
 * one inside the iframe (which never bubbles to the parent document).
 */
export default function PdfContextMenu({ x, y, items, onClose }: Props) {
  const left = Math.max(0, Math.min(x, window.innerWidth - MENU_WIDTH));
  const menuHeight = items.length * ITEM_HEIGHT + MENU_PADDING;
  const top = Math.max(0, Math.min(y, window.innerHeight - menuHeight));

  return (
    <>
      <div
        className="pdf-context-menu-overlay"
        onClick={onClose}
        onContextMenu={(event) => {
          event.preventDefault();
          onClose();
        }}
      />
      <div
        className="pdf-context-menu"
        style={{ position: "fixed", left, top, zIndex: 999, minWidth: MENU_WIDTH }}
        role="menu"
      >
        {items.map((item) => (
          <button
            key={item.key}
            className={`pdf-context-menu-item${item.danger ? " pdf-context-menu-item--danger" : ""}`}
            role="menuitem"
            onClick={() => {
              item.onClick();
              onClose();
            }}
            title={item.label}
          >
            {item.icon !== undefined && (
              <span className="pdf-context-menu-icon">{item.icon}</span>
            )}
            {item.label}
          </button>
        ))}
      </div>
    </>
  );
}
