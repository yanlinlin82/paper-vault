interface Props {
  active: boolean;
  unreadCount: number;
  onClick: () => void;
}

export default function InboxNavButton({
  active,
  unreadCount,
  onClick,
}: Props) {
  return (
    <div className={`app-tab-wrap app-tab-inbox ${active ? "active" : ""}`}>
      <button
        className="app-tab app-tab-inbox-btn"
        onClick={onClick}
        aria-current={active ? "page" : undefined}
        aria-label="Inbox"
        title="Inbox"
      >
        Inbox
        {unreadCount > 0 && (
          <span className="app-tab-badge" aria-label={`${unreadCount} unread`}>
            {unreadCount}
          </span>
        )}
      </button>
    </div>
  );
}
