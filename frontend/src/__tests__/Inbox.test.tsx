import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import Inbox from "../components/Inbox";
import type { InboxEntry } from "../types";

// ---------------------------------------------------------------------------
// API mocks
// ---------------------------------------------------------------------------
vi.mock("../api", () => ({
  fetchConfig: vi.fn(),
  fetchInboxRules: vi.fn(),
  fetchInboxEntries: vi.fn(),
  addInboxEntryToLibrary: vi.fn(),
  fetchInboxEntryLabels: vi.fn(),
  markInboxEntryRead: vi.fn(),
  restoreInboxEntry: vi.fn(),
  archiveInboxEntry: vi.fn(),
  unarchiveInboxEntry: vi.fn(),
  translateInboxTitle: vi.fn(),
  translateInboxAbstract: vi.fn(),
}));

import {
  fetchConfig,
  fetchInboxRules,
  fetchInboxEntries,
  markInboxEntryRead,
  restoreInboxEntry,
  addInboxEntryToLibrary,
  fetchInboxEntryLabels,
  unarchiveInboxEntry,
} from "../api";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeEntry(overrides: Partial<InboxEntry> = {}): InboxEntry {
  const id = overrides.id ?? Math.floor(Math.random() * 100000);
  return {
    id,
    pmid: String(id),
    doi: "",
    title: "Test Title",
    journal: "Test Journal",
    pub_year: 2024,
    authors: "Doe J",
    published_date: "2024-01-15",
    abstract: "An interesting abstract.",
    keywords: "test",
    urls: "",
    source: "PubMed",
    source_seq: 1,
    matched_rule_ids: "[]",
    is_read: 0,
    added_to_library: 0,
    library_key: "",
    created_at: "2024-01-15T12:00:00Z",
    read_at: null,
    translated_title: "",
    translated_abstract: "",
    archived_at: null,
    ...overrides,
  };
}

function renderInbox(props: Partial<React.ComponentProps<typeof Inbox>> = {}) {
  return render(<Inbox pageSize={10} onPageSizeChange={vi.fn()} {...props} />);
}

/** Default mocks that let the component mount without hanging. */
function applyDefaultMocks() {
  vi.mocked(fetchConfig).mockResolvedValue({
    pubmedDataDir: "",
    canOpenFolder: false,
  });
  vi.mocked(fetchInboxRules).mockResolvedValue({ items: [] });
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("Inbox", () => {
  const user = userEvent.setup();

  beforeEach(() => {
    vi.clearAllMocks();
    // Clear localStorage so status filter always starts as "all"
    localStorage.clear();
    applyDefaultMocks();
  });

  // -----------------------------------------------------------------------
  // 1. Renders the inbox table with entries after loading
  // -----------------------------------------------------------------------
  it("renders the inbox table with entries after loading", async () => {
    const entries = [
      makeEntry({
        id: 1,
        title: "Deep Learning in Medicine",
        authors: "Smith A\nJones B",
        journal: "Nature Medicine",
      }),
      makeEntry({
        id: 2,
        title: "CRISPR Gene Editing",
        authors: "Wang L",
        journal: "Science",
      }),
    ];

    vi.mocked(fetchInboxEntries).mockResolvedValue({
      items: entries,
      total: 2,
      all_total: 2,
      unread_total: 2,
      read_total: 0,
      limit: 10,
      offset: 0,
    });

    renderInbox();

    // Wait for the table to appear
    await waitFor(() => {
      expect(screen.getByText("Deep Learning in Medicine")).toBeInTheDocument();
    });

    expect(screen.getByText("CRISPR Gene Editing")).toBeInTheDocument();
    expect(screen.getByText("Smith A")).toBeInTheDocument();
    expect(screen.getByText("Wang L")).toBeInTheDocument();
    expect(screen.getByText("Nature Medicine")).toBeInTheDocument();
    expect(screen.getByText("Science")).toBeInTheDocument();
  });

  // -----------------------------------------------------------------------
  // 2. Shows "Loading inbox data..." initially
  // -----------------------------------------------------------------------
  it('shows "Loading inbox data..." initially', async () => {
    // Keep fetchInboxEntries pending forever so loading never clears
    vi.mocked(fetchInboxEntries).mockImplementationOnce(
      () => new Promise<never>(() => {}),
    );

    renderInbox();
    await waitFor(() => {});

    // The loading text should be visible immediately
    expect(screen.getByText("Loading inbox data...")).toBeInTheDocument();
  });

  // -----------------------------------------------------------------------
  // 3. Shows an error state with Retry after the initial load fails
  // -----------------------------------------------------------------------
  it("shows error + Retry instead of an empty list when loading fails", async () => {
    vi.mocked(fetchInboxEntries).mockRejectedValue(new Error("HTTP 500"));

    renderInbox();

    // The error panel appears right after the first failed attempt (auto
    // retries with backoff keep running in the background, so the panel is
    // visible between attempts).
    await waitFor(
      () => {
        expect(screen.getByText("Failed to load inbox data")).toBeInTheDocument();
      },
      { timeout: 2000 },
    );
    expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();
    // A failed load must not be presented as an empty inbox
    expect(screen.queryByText("No papers in inbox")).not.toBeInTheDocument();
  });

  // -----------------------------------------------------------------------
  // 3b. Auto-retry recovers from a transient initial failure
  // -----------------------------------------------------------------------
  it("auto-recovers from a transient initial failure", async () => {
    vi.mocked(fetchInboxEntries)
      .mockRejectedValueOnce(new Error("HTTP 500"))
      .mockResolvedValue({
        items: [makeEntry({ id: 1, title: "Recovered" })],
        total: 1,
        all_total: 1,
        unread_total: 1,
        read_total: 0,
        limit: 10,
        offset: 0,
      });

    renderInbox();

    // First attempt fails; the 500ms backoff retry succeeds.
    expect(
      await screen.findByText("Recovered", {}, { timeout: 3000 }),
    ).toBeInTheDocument();
  });

  // -----------------------------------------------------------------------
  // 3c. Retry button triggers a new fetch attempt
  // -----------------------------------------------------------------------
  it("Retry button triggers a new fetch attempt", async () => {
    vi.mocked(fetchInboxEntries).mockRejectedValue(new Error("HTTP 500"));

    renderInbox();

    const retryButton = await screen.findByRole(
      "button",
      { name: /retry/i },
      { timeout: 2000 },
    );

    const callsBefore = vi.mocked(fetchInboxEntries).mock.calls.length;
    await user.click(retryButton);

    await waitFor(() => {
      expect(vi.mocked(fetchInboxEntries).mock.calls.length).toBeGreaterThan(
        callsBefore,
      );
    });
  });

  // -----------------------------------------------------------------------
  // 4. Search input exists and accepts text
  // -----------------------------------------------------------------------
  it("search input has the correct placeholder and accepts text", async () => {
    vi.mocked(fetchInboxEntries).mockResolvedValue({
      items: [makeEntry({ id: 1 })],
      total: 1,
      all_total: 1,
      unread_total: 1,
      read_total: 0,
      limit: 10,
      offset: 0,
    });

    renderInbox();

    const searchInput = screen.getByPlaceholderText("Search inbox...");
    expect(searchInput).toBeInTheDocument();

    await user.type(searchInput, "CRISPR");

    expect(searchInput).toHaveValue("CRISPR");
  });

  // -----------------------------------------------------------------------
  // 5. Shows "No papers in inbox" when entries array is empty
  // -----------------------------------------------------------------------
  it('shows "No papers in inbox" when there are no entries', async () => {
    vi.mocked(fetchInboxEntries).mockResolvedValue({
      items: [],
      total: 0,
      all_total: 0,
      unread_total: 0,
      read_total: 0,
      limit: 10,
      offset: 0,
    });

    renderInbox();

    await waitFor(() => {
      expect(screen.getByText("No papers in inbox")).toBeInTheDocument();
    });
  });

  // -----------------------------------------------------------------------
  // 6. Pagination shows page info (1–10 of 25 with pageSize=10)
  // -----------------------------------------------------------------------
  it("pagination shows correct page info", async () => {
    const entries = Array.from({ length: 25 }, (_, i) =>
      makeEntry({
        id: i + 1,
        title: `Entry ${i + 1}`,
      }),
    );

    vi.mocked(fetchInboxEntries).mockResolvedValue({
      items: entries.slice(0, 10),
      total: 25,
      all_total: 25,
      unread_total: 25,
      read_total: 0,
      limit: 10,
      offset: 0,
    });

    renderInbox();

    // Wait for the pagination text "1–10 of 25"
    await waitFor(() => {
      expect(screen.getByText("1–10 of 25")).toBeInTheDocument();
    });
  });

  // -----------------------------------------------------------------------
  // 7. Rules dialog via showRulesDialog prop
  // -----------------------------------------------------------------------
  it("renders RulesEditor inside a dialog when showRulesDialog is true", async () => {
    vi.mocked(fetchInboxEntries).mockResolvedValue({
      items: [makeEntry({ id: 1 })],
      total: 1,
      all_total: 1,
      unread_total: 1,
      read_total: 0,
      limit: 10,
      offset: 0,
    });

    renderInbox({ showRulesDialog: true });

    // The dialog header should say "Inbox Rules" (appears in both the dialog
    // header and the RulesEditor component header)
    await waitFor(() => {
      expect(screen.getAllByText("Inbox Rules").length).toBeGreaterThanOrEqual(
        1,
      );
    });
    // Verify the dialog overlay is present
    expect(document.querySelector(".dialog-overlay")).toBeInTheDocument();
  });

  // -----------------------------------------------------------------------
  // 7b. rulesRefreshKey refetches the rules list
  // -----------------------------------------------------------------------
  it("refetches the rules when rulesRefreshKey changes", async () => {
    vi.mocked(fetchInboxEntries).mockResolvedValue({
      items: [makeEntry({ id: 1 })],
      total: 1,
      all_total: 1,
      unread_total: 1,
      read_total: 0,
      limit: 10,
      offset: 0,
    });

    const { rerender } = renderInbox({ rulesRefreshKey: 0 });

    await waitFor(() => {
      expect(fetchInboxRules).toHaveBeenCalledTimes(1);
    });

    // A label rename or delete bumps the key; the new names must show up.
    rerender(
      <Inbox pageSize={10} onPageSizeChange={vi.fn()} rulesRefreshKey={1} />,
    );

    await waitFor(() => {
      expect(fetchInboxRules).toHaveBeenCalledTimes(2);
    });
  });

  // -----------------------------------------------------------------------
  // 8. More button (with selected entries) opens a dropdown
  // -----------------------------------------------------------------------
  it("More button shows dropdown with Mark as Read / Mark as Unread when entries are selected", async () => {
    const entries = [
      makeEntry({ id: 10, title: "Alpha" }),
      makeEntry({ id: 11, title: "Beta" }),
    ];

    vi.mocked(fetchInboxEntries).mockResolvedValue({
      items: entries,
      total: 2,
      all_total: 2,
      unread_total: 2,
      read_total: 0,
      limit: 10,
      offset: 0,
    });

    renderInbox();

    // Wait for entries to load
    await waitFor(() => {
      expect(screen.getByText("Alpha")).toBeInTheDocument();
    });

    // The "More" button is only visible when at least one entry is selected.
    // Click the checkbox for the first entry to select it.
    const checkboxes = screen.getAllByRole("checkbox");
    // The first checkbox is the "select all" checkbox; the second is for the first entry.
    await user.click(checkboxes[1]);

    // Now the "More" button should be visible
    const moreButton = screen.getByRole("button", { name: /more actions/i });
    expect(moreButton).toBeInTheDocument();

    // Click the "More" button to reveal the dropdown
    await user.click(moreButton);

    await waitFor(() => {
      expect(screen.getByText("Mark as Read")).toBeInTheDocument();
    });
    expect(screen.getByText("Mark as Unread")).toBeInTheDocument();
  });

  // -----------------------------------------------------------------------
  // 9. Refresh button triggers a reload (fetchInboxEntries called again)
  // -----------------------------------------------------------------------
  it("Refresh button triggers a re-fetch of entries", async () => {
    vi.mocked(fetchInboxEntries).mockResolvedValue({
      items: [makeEntry({ id: 1, title: "Entry One" })],
      total: 1,
      all_total: 1,
      unread_total: 1,
      read_total: 0,
      limit: 10,
      offset: 0,
    });

    renderInbox();

    // Wait for initial load to complete
    await waitFor(() => {
      expect(screen.getByText("Entry One")).toBeInTheDocument();
    });

    const initialCallCount = vi.mocked(fetchInboxEntries).mock.calls.length;

    // Click Refresh
    await user.click(screen.getByText("Refresh"));

    // Wait for another fetch to happen
    await waitFor(() => {
      expect(vi.mocked(fetchInboxEntries).mock.calls.length).toBeGreaterThan(
        initialCallCount,
      );
    });
  });

  // -----------------------------------------------------------------------
  // 10. Clicking an unread row marks it read without refetching the list
  // -----------------------------------------------------------------------
  it("clicking an unread row marks it read without refetching the list", async () => {
    const entries = [makeEntry({ id: 1, title: "Unread Entry" })];
    vi.mocked(fetchInboxEntries).mockResolvedValue({
      items: entries,
      total: 1,
      all_total: 1,
      unread_total: 1,
      read_total: 0,
      limit: 10,
      offset: 0,
    });

    renderInbox();

    await waitFor(() => {
      expect(screen.getByText("Unread Entry")).toBeInTheDocument();
    });

    const initialCallCount = vi.mocked(fetchInboxEntries).mock.calls.length;

    // Click the row
    await user.click(screen.getByText("Unread Entry"));

    // The entry is persisted as read...
    await waitFor(() => {
      expect(markInboxEntryRead).toHaveBeenCalledWith(1);
    });

    // ...but the list must NOT be refetched (no full-list refresh on click).
    expect(vi.mocked(fetchInboxEntries).mock.calls.length).toBe(
      initialCallCount,
    );
  });

  // -----------------------------------------------------------------------
  // 11. Mark as Unread keeps the row and flips it back to unread
  // -----------------------------------------------------------------------
  it("Mark as Unread keeps the row and flips it back to unread", async () => {
    const entries = [makeEntry({ id: 10, title: "Alpha", is_read: 1 })];
    vi.mocked(fetchInboxEntries).mockResolvedValue({
      items: entries,
      total: 1,
      all_total: 1,
      unread_total: 0,
      read_total: 1,
      limit: 10,
      offset: 0,
    });

    renderInbox();

    await waitFor(() => {
      expect(screen.getByText("Alpha")).toBeInTheDocument();
    });

    // Select the entry and open the More menu
    const checkboxes = screen.getAllByRole("checkbox");
    await user.click(checkboxes[1]);
    await user.click(screen.getByRole("button", { name: /more actions/i }));

    await user.click(await screen.findByText("Mark as Unread"));

    await waitFor(() => {
      expect(restoreInboxEntry).toHaveBeenCalledWith(10);
    });

    // The row must stay in the list and show the unread dot again.
    expect(screen.getByText("Alpha")).toBeInTheDocument();
    expect(screen.getAllByTitle("Unread")).toHaveLength(1);
  });

  // -----------------------------------------------------------------------
  // 12. Marking an entry read notifies the parent (sidebar badge sync)
  // -----------------------------------------------------------------------
  it("notifies onStatsChanged when an entry is marked read", async () => {
    vi.mocked(fetchInboxEntries).mockResolvedValue({
      items: [makeEntry({ id: 1, title: "Unread Entry" })],
      total: 1,
      all_total: 1,
      unread_total: 1,
      read_total: 0,
      limit: 10,
      offset: 0,
    });

    const onStatsChanged = vi.fn();
    renderInbox({ onStatsChanged });

    await waitFor(() => {
      expect(screen.getByText("Unread Entry")).toBeInTheDocument();
    });

    await user.click(screen.getByText("Unread Entry"));

    await waitFor(() => {
      expect(markInboxEntryRead).toHaveBeenCalledWith(1);
    });
    expect(onStatsChanged).toHaveBeenCalled();
  });

  // -----------------------------------------------------------------------
  // 13. Add-to-library dialog: reason input confirmed with Enter
  // -----------------------------------------------------------------------
  it("shows the add-to-library dialog and confirms the note with Enter", async () => {
    const entry = makeEntry({
      id: 1,
      title: "Deep Learning in Medicine",
      authors: "Smith A",
      journal: "Nature Medicine",
      pub_year: 2024,
      pmid: "12345",
    });
    vi.mocked(fetchInboxEntries).mockResolvedValue({
      items: [entry],
      total: 1,
      all_total: 1,
      unread_total: 1,
      read_total: 0,
      limit: 10,
      offset: 0,
    });
    vi.mocked(fetchInboxEntryLabels).mockResolvedValue(["rule-label"]);
    vi.mocked(addInboxEntryToLibrary).mockResolvedValue({
      success: true,
      key: "smith_2024_deep_learning_medicine",
    });

    renderInbox();
    await waitFor(() => {
      expect(screen.getByText("Deep Learning in Medicine")).toBeInTheDocument();
    });

    // Focus the row, then press the add-to-library shortcut
    await user.click(screen.getByText("Deep Learning in Medicine"));
    await waitFor(() => {
      expect(markInboxEntryRead).toHaveBeenCalledWith(1);
    });
    await user.keyboard("a");

    // Dialog shows paper info and the carried-over labels
    await waitFor(() => {
      expect(screen.getByText("Add to Library")).toBeInTheDocument();
    });
    expect(screen.getByText("rule-label")).toBeInTheDocument();
    expect(screen.getByText("PMID: 12345")).toBeInTheDocument();

    // Type the reason and confirm with Enter
    await user.type(
      screen.getByLabelText("Reason for adding (saved as Notes)"),
      "Key reference",
    );
    await user.keyboard("{Enter}");

    await waitFor(() => {
      expect(addInboxEntryToLibrary).toHaveBeenCalledWith(1, "Key reference");
    });
    // Dialog closes after a successful add
    await waitFor(() => {
      expect(
        screen.queryByText("Add to Library"),
      ).not.toBeInTheDocument();
    });
  });

  it("reports skipped labels once for a batch add", async () => {
    const entries = [
      makeEntry({ id: 20, title: "Alpha Paper" }),
      makeEntry({ id: 21, title: "Beta Paper" }),
    ];
    vi.mocked(fetchInboxEntries).mockResolvedValue({
      items: entries,
      total: 2,
      all_total: 2,
      unread_total: 2,
      read_total: 0,
      limit: 10,
      offset: 0,
    });
    vi.mocked(addInboxEntryToLibrary)
      .mockResolvedValueOnce({
        success: true,
        key: "alpha_2024_paper",
        skipped_labels: ["keyword-legacy"],
      })
      .mockResolvedValueOnce({
        success: true,
        key: "beta_2024_paper",
        skipped_labels: ["keyword-legacy"],
      });
    const alertSpy = vi.spyOn(window, "alert").mockImplementation(() => {});

    renderInbox();
    await waitFor(() => {
      expect(screen.getByText("Alpha Paper")).toBeInTheDocument();
    });

    // Select both rows (the first checkbox is "select all").
    const checkboxes = screen.getAllByRole("checkbox");
    await user.click(checkboxes[0]);

    const addButton = await screen.findByRole("button", { name: /library/i });
    await user.click(addButton);

    await waitFor(() => {
      expect(addInboxEntryToLibrary).toHaveBeenCalledTimes(2);
    });
    await waitFor(() => {
      expect(alertSpy).toHaveBeenCalledTimes(1);
    });
    expect(alertSpy.mock.calls[0][0]).toContain("keyword-legacy");
    alertSpy.mockRestore();
  });

  // -----------------------------------------------------------------------
  // 14. Toolbar mode switch (Unread / Archived)
  // -----------------------------------------------------------------------
  it("switches between unread and archived views from the toolbar", async () => {
    vi.mocked(fetchInboxEntries).mockResolvedValue({
      items: [makeEntry({ id: 1, title: "Entry One" })],
      total: 1,
      all_total: 1,
      unread_total: 1,
      read_total: 0,
      limit: 10,
      offset: 0,
    });

    const onArchivedViewChange = vi.fn();
    const { rerender } = renderInbox({
      archivedView: "inbox",
      onArchivedViewChange,
    });

    await waitFor(() => {
      expect(screen.getByText("Entry One")).toBeInTheDocument();
    });
    expect(
      screen.getByRole("button", { name: /^unread$/i }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(
      screen.getByRole("button", { name: /^archived$/i }),
    ).toHaveAttribute("aria-pressed", "false");

    await user.click(screen.getByRole("button", { name: /^archived$/i }));
    expect(onArchivedViewChange).toHaveBeenCalledWith("archived");

    vi.mocked(fetchInboxEntries).mockClear();
    rerender(
      <Inbox
        pageSize={10}
        onPageSizeChange={vi.fn()}
        archivedView="archived"
        onArchivedViewChange={onArchivedViewChange}
      />,
    );

    await waitFor(() => {
      expect(vi.mocked(fetchInboxEntries)).toHaveBeenCalledWith(
        expect.objectContaining({
          archived: "true",
          sort_by: "archived_at",
        }),
      );
    });
    expect(
      screen.getByRole("button", { name: /^archived$/i }),
    ).toHaveAttribute("aria-pressed", "true");

    await user.click(screen.getByRole("button", { name: /^unread$/i }));
    expect(onArchivedViewChange).toHaveBeenCalledWith("inbox");

    vi.mocked(fetchInboxEntries).mockClear();
    rerender(
      <Inbox
        pageSize={10}
        onPageSizeChange={vi.fn()}
        archivedView="inbox"
        onArchivedViewChange={onArchivedViewChange}
      />,
    );

    await waitFor(() => {
      expect(vi.mocked(fetchInboxEntries)).toHaveBeenCalledWith(
        expect.objectContaining({
          archived: "false",
          sort_by: "default",
        }),
      );
    });
  });

  it("shows unread and archived counts on the mode switch", async () => {
    vi.mocked(fetchInboxEntries).mockResolvedValue({
      items: [makeEntry({ id: 1, title: "Entry One" })],
      total: 1,
      all_total: 1,
      unread_total: 1,
      read_total: 0,
      limit: 10,
      offset: 0,
    });

    const { rerender } = renderInbox({
      archivedView: "inbox",
      unreadCount: 7,
      archivedCount: 4,
    });

    await waitFor(() => {
      expect(fetchInboxEntries).toHaveBeenCalled();
    });

    const unreadButton = screen.getByRole("button", { name: /unread/i });
    const archivedButton = screen.getByRole("button", { name: /archived/i });
    expect(unreadButton).toHaveTextContent("7");
    expect(archivedButton).toHaveTextContent("4");
    expect(
      unreadButton.querySelector(".inbox-mode-badge"),
    ).toHaveTextContent("7");
    expect(
      archivedButton.querySelector(".inbox-mode-badge"),
    ).toHaveTextContent("4");

    rerender(
      <Inbox
        pageSize={10}
        onPageSizeChange={vi.fn()}
        archivedView="inbox"
        unreadCount={0}
        archivedCount={0}
      />,
    );

    expect(
      screen
        .getByRole("button", { name: /^unread$/i })
        .querySelector(".inbox-mode-badge"),
    ).toBeNull();
    expect(
      screen
        .getByRole("button", { name: /^archived$/i })
        .querySelector(".inbox-mode-badge"),
    ).toBeNull();
  });

  it("keeps archived entries and their unarchive action in archived view", async () => {
    const archivedEntry = makeEntry({
      id: 42,
      title: "Archived Paper",
      archived_at: "2024-02-01T00:00:00Z",
    });
    vi.mocked(fetchInboxEntries).mockResolvedValue({
      items: [archivedEntry],
      total: 1,
      all_total: 1,
      unread_total: 1,
      read_total: 0,
      limit: 10,
      offset: 0,
    });
    vi.mocked(unarchiveInboxEntry).mockResolvedValue({
      success: true,
      id: 42,
    });

    renderInbox({ archivedView: "archived" });

    await waitFor(() => {
      expect(screen.getByText("Archived Paper")).toBeInTheDocument();
    });
    expect(vi.mocked(fetchInboxEntries)).toHaveBeenCalledWith(
      expect.objectContaining({ archived: "true", sort_by: "archived_at" }),
    );

    fireEvent.contextMenu(screen.getByText("Archived Paper"));
    await user.click(await screen.findByText("Unarchive"));

    await waitFor(() => {
      expect(unarchiveInboxEntry).toHaveBeenCalledWith(42);
    });
  });

  it("warns about labels that were skipped because they no longer exist", async () => {
    const entry = makeEntry({ id: 2, title: "Paper With Stale Rule" });
    vi.mocked(fetchInboxEntries).mockResolvedValue({
      items: [entry],
      total: 1,
      all_total: 1,
      unread_total: 1,
      read_total: 0,
      limit: 10,
      offset: 0,
    });
    vi.mocked(fetchInboxEntryLabels).mockResolvedValue(["keyword-legacy"]);
    vi.mocked(addInboxEntryToLibrary).mockResolvedValue({
      success: true,
      key: "smith_2024_paper",
      labels: [],
      skipped_labels: ["keyword-legacy"],
    });
    const alertSpy = vi.spyOn(window, "alert").mockImplementation(() => {});

    renderInbox();
    await waitFor(() => {
      expect(screen.getByText("Paper With Stale Rule")).toBeInTheDocument();
    });

    await user.click(screen.getByText("Paper With Stale Rule"));
    await waitFor(() => {
      expect(markInboxEntryRead).toHaveBeenCalledWith(2);
    });
    await user.keyboard("a");
    await waitFor(() => {
      expect(screen.getByText("Add to Library")).toBeInTheDocument();
    });
    await user.keyboard("{Enter}");

    await waitFor(() => {
      expect(alertSpy).toHaveBeenCalledTimes(1);
    });
    expect(alertSpy.mock.calls[0][0]).toContain("keyword-legacy");
    alertSpy.mockRestore();
  });

  it("refetches entries when entriesRefreshKey changes", async () => {
    vi.mocked(fetchInboxEntries).mockResolvedValue({
      items: [],
      total: 0,
      all_total: 0,
      unread_total: 0,
      read_total: 0,
      limit: 10,
      offset: 0,
    });

    const { rerender } = renderInbox({ entriesRefreshKey: 0 });

    await waitFor(() => {
      expect(vi.mocked(fetchInboxEntries)).toHaveBeenCalledTimes(1);
    });

    rerender(
      <Inbox
        pageSize={10}
        onPageSizeChange={vi.fn()}
        detailVisible={false}
        onToggleDetail={vi.fn()}
        entriesRefreshKey={1}
      />,
    );

    await waitFor(() => {
      expect(vi.mocked(fetchInboxEntries)).toHaveBeenCalledTimes(2);
    });
  });
});
