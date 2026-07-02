export type StatusFilter = "all" | "unread" | "read";

/** Which inbox view is active: the inbox itself or the archive. */
export type InboxView = "inbox" | "archived";

export type InboxPage = "inbox" | "rules";

const LS_KEY_STATUS_FILTER = "inbox-status-filter";
const LS_KEY_INBOX_VIEW = "inbox-view-filter";

export function loadStatusFilter(): StatusFilter {
  try {
    const saved = localStorage.getItem(LS_KEY_STATUS_FILTER);
    if (saved === "unread" || saved === "read") return saved;
  } catch {
    /* ignore */
  }
  return "all";
}

export function saveStatusFilter(filter: StatusFilter): void {
  try {
    localStorage.setItem(LS_KEY_STATUS_FILTER, filter);
  } catch {
    /* ignore */
  }
}

export function loadInboxView(): InboxView {
  try {
    const saved = localStorage.getItem(LS_KEY_INBOX_VIEW);
    if (saved === "archived") return "archived";
  } catch {
    /* ignore */
  }
  return "inbox";
}

export function saveInboxView(view: InboxView): void {
  try {
    localStorage.setItem(LS_KEY_INBOX_VIEW, view);
  } catch {
    /* ignore */
  }
}

export interface PaginationConfig {
  currentPage: number;
  pageSize: number;
  total: number;
}

export function computePaginationInfo(cfg: PaginationConfig): {
  totalPages: number;
  hasPrev: boolean;
  hasNext: boolean;
  firstItem: number;
  lastItem: number;
} {
  const totalPages = Math.max(1, Math.ceil(cfg.total / cfg.pageSize));
  const hasPrev = cfg.currentPage > 0;
  const hasNext = cfg.currentPage < totalPages - 1;
  const firstItem = cfg.currentPage * cfg.pageSize + 1;
  const lastItem = Math.min((cfg.currentPage + 1) * cfg.pageSize, cfg.total);
  return { totalPages, hasPrev, hasNext, firstItem, lastItem };
}
