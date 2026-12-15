import { describe, it, expect } from "vitest";
import {
  inboxArchivedViewFor,
  isInboxView,
  viewForInboxArchivedView,
} from "../inboxNav";
import type { View } from "../urlState";

describe("inboxNav", () => {
  it("maps between inbox views and hash views", () => {
    expect(inboxArchivedViewFor("inbox-archived")).toBe("archived");
    expect(inboxArchivedViewFor("inbox")).toBe("inbox");
    expect(inboxArchivedViewFor("library")).toBe("inbox");
    expect(inboxArchivedViewFor("trash")).toBe("inbox");
    expect(inboxArchivedViewFor("calendar")).toBe("inbox");

    expect(viewForInboxArchivedView("archived")).toBe("inbox-archived");
    expect(viewForInboxArchivedView("inbox")).toBe("inbox");

    const views: View[] = [
      "library",
      "trash",
      "calendar",
      "inbox",
      "inbox-archived",
    ];
    for (const view of views) {
      expect(
        viewForInboxArchivedView(inboxArchivedViewFor(view)),
      ).toBe(view === "inbox-archived" ? "inbox-archived" : "inbox");
    }
  });

  it("treats only inbox and inbox-archived as inbox views", () => {
    const views: View[] = [
      "library",
      "trash",
      "calendar",
      "inbox",
      "inbox-archived",
    ];
    for (const view of views) {
      expect(isInboxView(view)).toBe(
        view === "inbox" || view === "inbox-archived",
      );
    }
  });
});
