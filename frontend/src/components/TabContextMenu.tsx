interface Props {
  x: number;
  y: number;
  /** True when the menu was opened on the fixed home (library) tab. */
  isHome: boolean;
  /** True when the tab has no tabs to its right. */
  isLastTab: boolean;
  onCloseTab: () => void;
  onCloseOthers: () => void;
  onCloseToRight: () => void;
  onCloseAll: () => void;
  onLocateInLibrary: () => void;
  onOpenDirectory: () => void;
}

export default function TabContextMenu({
  x,
  y,
  isHome,
  isLastTab,
  onCloseTab,
  onCloseOthers,
  onCloseToRight,
  onCloseAll,
  onLocateInLibrary,
  onOpenDirectory,
}: Props) {
  // Adjust position to avoid going off-screen
  const menuX = Math.min(x, Math.max(0, window.innerWidth - 220));
  const menuY = Math.min(y, Math.max(0, window.innerHeight - 300));

  return (
    <div
      className="context-menu"
      style={{ left: menuX, top: menuY }}
      onClick={(e) => e.stopPropagation()}
    >
      {!isHome && (
        <>
          <div className="context-menu-item" onClick={onCloseTab}>
            <span className="context-menu-icon">{"\u2715"}</span>
            Close Tab
          </div>
          <div className="context-menu-divider" />
        </>
      )}

      <div className="context-menu-item" onClick={onCloseOthers}>
        <span className="context-menu-icon">{"\u229E"}</span>
        Close Others
      </div>

      <div
        className={`context-menu-item ${isLastTab ? "context-menu-item-disabled" : ""}`}
        onClick={isLastTab ? undefined : onCloseToRight}
      >
        <span className="context-menu-icon">{"\u25B8"}</span>
        Close to the Right
      </div>

      <div className="context-menu-item" onClick={onCloseAll}>
        <span className="context-menu-icon">{"\u2297"}</span>
        Close All
      </div>

      {!isHome && (
        <>
          <div className="context-menu-divider" />
          <div className="context-menu-item" onClick={onLocateInLibrary}>
            <span className="context-menu-icon">{"\uD83D\uDD0D"}</span>
            Locate in Library
          </div>
          <div className="context-menu-item" onClick={onOpenDirectory}>
            <span className="context-menu-icon">{"\uD83D\uDCC1"}</span>
            Open Directory
          </div>
        </>
      )}
    </div>
  );
}
