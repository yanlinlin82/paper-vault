import type { View } from "./urlState";

export type InboxArchivedView = "inbox" | "archived";

export function inboxArchivedViewFor(view: View): InboxArchivedView {
  return view === "inbox-archived" ? "archived" : "inbox";
}

export function viewForInboxArchivedView(v: InboxArchivedView): View {
  return v === "archived" ? "inbox-archived" : "inbox";
}

export function isInboxView(view: View): boolean {
  return view === "inbox" || view === "inbox-archived";
}
