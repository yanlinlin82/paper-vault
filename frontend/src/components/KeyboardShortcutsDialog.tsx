import { useEffect } from "react";

interface Props {
  onClose: () => void;
}

export default function KeyboardShortcutsDialog({ onClose }: Props) {
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [onClose]);
  return (
    <div className="dialog-overlay" onClick={onClose}>
      <div
        className="dialog shortcuts-dialog"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="dialog-header">
          <h2>Keyboard shortcuts</h2>
          <button className="dialog-close" onClick={onClose}>
            &times;
          </button>
        </div>
        <div className="dialog-body" style={{ display: "flex", gap: "24px" }}>
          {/* Left column */}
          <div style={{ flex: 1, minWidth: 0 }}>
            <table className="shortcuts-table">
              <tbody>
                <tr className="shortcuts-section-row">
                  <td colSpan={2} className="shortcuts-section">
                    Navigation
                  </td>
                </tr>
                <tr>
                  <td>
                    <kbd>Ctrl</kbd>+<kbd>1</kbd>
                  </td>
                  <td>All Papers</td>
                </tr>
                <tr>
                  <td>
                    <kbd>g</kbd> then <kbd>i</kbd>
                  </td>
                  <td>Inbox</td>
                </tr>
                <tr>
                  <td>
                    <kbd>g</kbd> then <kbd>h</kbd>
                  </td>
                  <td>Archived</td>
                </tr>
                <tr>
                  <td>
                    <kbd>g</kbd> then <kbd>a</kbd>
                  </td>
                  <td>All Papers</td>
                </tr>
                <tr>
                  <td>
                    <kbd>g</kbd> then <kbd>s</kbd>
                  </td>
                  <td>Starred</td>
                </tr>
                <tr>
                  <td>
                    <kbd>g</kbd> then <kbd>r</kbd>
                  </td>
                  <td>Recent Added</td>
                </tr>
                <tr>
                  <td>
                    <kbd>g</kbd> then <kbd>d</kbd>
                  </td>
                  <td>Recent Read</td>
                </tr>
                <tr>
                  <td>
                    <kbd>g</kbd> then <kbd>c</kbd>
                  </td>
                  <td>Calendar</td>
                </tr>
                <tr>
                  <td>
                    <kbd>g</kbd> then <kbd>t</kbd>
                  </td>
                  <td>Trash</td>
                </tr>
                <tr>
                  <td>
                    <kbd>g</kbd> then <kbd>u</kbd>
                  </td>
                  <td>Unlabeled</td>
                </tr>

                <tr className="shortcuts-section-row">
                  <td colSpan={2} className="shortcuts-section">
                    Actions
                  </td>
                </tr>
                <tr>
                  <td>
                    <kbd>Ctrl</kbd>+<kbd>W</kbd>
                  </td>
                  <td>Close current tab</td>
                </tr>
                <tr>
                  <td>
                    <kbd>Ctrl</kbd>+<kbd>J</kbd>
                  </td>
                  <td>Show / hide the agent panel</td>
                </tr>
                <tr>
                  <td>
                    <kbd>Ctrl</kbd>+<kbd>Q</kbd>
                  </td>
                  <td>Quit app</td>
                </tr>
                <tr>
                  <td>
                    <kbd>Ctrl</kbd>+<kbd>=</kbd> / <kbd>Ctrl</kbd>+<kbd>-</kbd>
                  </td>
                  <td>Zoom in / out</td>
                </tr>
                <tr>
                  <td>
                    <kbd>Ctrl</kbd>+<kbd>0</kbd>
                  </td>
                  <td>Reset zoom</td>
                </tr>
                <tr>
                  <td>
                    <kbd>s</kbd>
                  </td>
                  <td>Toggle star on selected paper</td>
                </tr>
                <tr>
                  <td>
                    <kbd>r</kbd>
                  </td>
                  <td>Refresh current view</td>
                </tr>
                <tr>
                  <td>
                    <kbd>c</kbd>
                  </td>
                  <td>Add paper dialog</td>
                </tr>
                <tr>
                  <td>
                    <kbd>v</kbd>
                  </td>
                  <td>Toggle preview panel</td>
                </tr>
              </tbody>
            </table>
          </div>

          {/* Right column */}
          <div style={{ flex: 1, minWidth: 0 }}>
            <table className="shortcuts-table">
              <tbody>
                <tr className="shortcuts-section-row">
                  <td colSpan={2} className="shortcuts-section">
                    Search &amp; Labels
                  </td>
                </tr>
                <tr>
                  <td>
                    <kbd>g</kbd> then <kbd>l</kbd>
                  </td>
                  <td>Label search dialog</td>
                </tr>
                <tr>
                  <td>
                    <kbd>/</kbd>
                  </td>
                  <td>Focus search box (library / inbox)</td>
                </tr>

                <tr className="shortcuts-section-row">
                  <td colSpan={2} className="shortcuts-section">
                    Page Navigation
                  </td>
                </tr>
                <tr>
                  <td>
                    <kbd>g</kbd> then <kbd>n</kbd>
                  </td>
                  <td>Next page</td>
                </tr>
                <tr>
                  <td>
                    <kbd>g</kbd> then <kbd>p</kbd>
                  </td>
                  <td>Previous page</td>
                </tr>

                <tr className="shortcuts-section-row">
                  <td colSpan={2} className="shortcuts-section">
                    Inbox (when focused on inbox list)
                  </td>
                </tr>
                <tr>
                  <td>
                    <kbd>j</kbd> or <kbd>&darr;</kbd>
                  </td>
                  <td>Move focus down</td>
                </tr>
                <tr>
                  <td>
                    <kbd>k</kbd> or <kbd>&uarr;</kbd>
                  </td>
                  <td>Move focus up</td>
                </tr>
                <tr>
                  <td>
                    <kbd>Enter</kbd> or <kbd>o</kbd>
                  </td>
                  <td>Open entry detail</td>
                </tr>
                <tr>
                  <td>
                    <kbd>a</kbd>
                  </td>
                  <td>Add focused/selected to library</td>
                </tr>
                <tr>
                  <td>
                    <kbd>e</kbd>
                  </td>
                  <td>Archive focused/selected</td>
                </tr>
                <tr>
                  <td>
                    <kbd>x</kbd>
                  </td>
                  <td>Toggle select focused entry</td>
                </tr>
                <tr>
                  <td>
                    <kbd>r</kbd>
                  </td>
                  <td>Toggle read/unread</td>
                </tr>
                <tr>
                  <td>
                    <kbd>*</kbd> then <kbd>a</kbd>
                  </td>
                  <td>Select all</td>
                </tr>
                <tr>
                  <td>
                    <kbd>*</kbd> then <kbd>n</kbd>
                  </td>
                  <td>Deselect all</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
