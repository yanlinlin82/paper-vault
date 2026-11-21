/**
 * Shared keyboard navigation logic for list views (PaperList, Inbox).
 *
 * Both views trigger a page change when crossing a page boundary. The caller
 * is responsible for handling post-page-load focus via the returned action.
 */

export type PageNavAction =
  | { type: "same-page"; newKey: string | number }
  | { type: "page-up" }
  | { type: "page-down" }
  | { type: "open"; key: string | number }
  | { type: "none" };

export interface ListNavContext<T> {
  items: T[];
  getKey: (item: T) => string | number;
  focusedKey: string | number | null;
  currentPage: number;
  pageSize: number;
  total: number;
}

export function computeListNavAction<T>(
  e: KeyboardEvent,
  ctx: ListNavContext<T>,
): PageNavAction {
  const isUp = e.key === "k" || e.key === "ArrowUp";
  const isDown = e.key === "j" || e.key === "ArrowDown";
  const isOpen = e.key === "Enter" || e.key === "o";

  if (!isUp && !isDown && !isOpen) return { type: "none" };

  const { items, getKey, focusedKey, currentPage, pageSize, total } = ctx;
  const idx = focusedKey
    ? items.findIndex((item) => getKey(item) === focusedKey)
    : -1;
  const maxPage = Math.max(0, Math.ceil(total / pageSize) - 1);

  if (isUp) {
    if (idx > 0) {
      return { type: "same-page", newKey: getKey(items[idx - 1]) };
    }
    if (idx === 0 && currentPage > 0) {
      return { type: "page-up" };
    }
    if (idx === -1 && items.length > 0) {
      return { type: "same-page", newKey: getKey(items[items.length - 1]) };
    }
    return { type: "none" };
  }

  if (isDown) {
    if (idx >= 0 && idx < items.length - 1) {
      return { type: "same-page", newKey: getKey(items[idx + 1]) };
    }
    if (idx === items.length - 1 && currentPage < maxPage) {
      return { type: "page-down" };
    }
    if (idx === -1 && items.length > 0) {
      return { type: "same-page", newKey: getKey(items[0]) };
    }
    return { type: "none" };
  }

  // isOpen
  if (focusedKey) {
    const item = items.find((item) => getKey(item) === focusedKey);
    if (item) {
      return { type: "open", key: focusedKey };
    }
  }
  return { type: "none" };
}

/**
 * The id to focus after removing *removedId* from a flat list: the next item,
 * else the previous one, else null.  Pure so Inbox can use it without reading
 * state inside a `setState` updater.
 */
export function nextIdAfterRemoval<T extends { id: number }>(
  items: T[],
  removedId: number,
): number | null {
  const index = items.findIndex((item) => item.id === removedId);
  if (index < 0) return null;
  if (index < items.length - 1) return items[index + 1].id;
  if (index > 0) return items[index - 1].id;
  return null;
}

/**
 * Resolve a cross-page focus sentinel against a freshly loaded page.
 *
 * ``-1`` focuses the last item (arrived from the next page), ``-2`` focuses
 * the first item (arrived from the previous page), and any other value is a
 * concrete id that is focused only when present on this page.
 */
export function focusIdForPageSentinel<T extends { id: number }>(
  sentinel: number,
  items: T[],
): number | null {
  if (sentinel === -1) {
    return items.length > 0 ? items[items.length - 1].id : null;
  }
  if (sentinel === -2) {
    return items.length > 0 ? items[0].id : null;
  }
  return items.some((item) => item.id === sentinel) ? sentinel : null;
}
