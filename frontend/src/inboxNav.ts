import type { View } from "./urlState";

export type InboxArchivedView = "inbox" | "archived";

export function inboxArchivedViewFor(view: View): InboxArchivedView {
  return view === "inbox-archived" ? "archived" : "inbox";
}

export function viewForInboxArchivedView(v: InboxArchivedView): View {
  return v === "archived" ? "inbox-archived" : "inbox";
}
