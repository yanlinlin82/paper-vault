import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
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
  inboxLoadProgress: vi.fn(),
  addInboxEntryToLibrary: vi.fn(),
  markInboxEntryRead: vi.fn(),
  restoreInboxEntry: vi.fn(),
  translateInboxTitle: vi.fn(),
  translateInboxAbstract: vi.fn(),
}));

import {
  fetchConfig,
  fetchInboxRules,
  fetchInboxEntries,
  inboxLoadProgress,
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
  vi.mocked(inboxLoadProgress).mockResolvedValue({ loaded: true });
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
  // 3. Status filter buttons work ("All", "Unread", "Read")
  // -----------------------------------------------------------------------
  it("status filter buttons re-fetch entries with the correct status", async () => {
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

    // Wait for initial load
    await waitFor(() => {
      expect(fetchInboxEntries).toHaveBeenCalled();
    });

    // Click "Unread"
    await user.click(screen.getByText("Unread"));

    await waitFor(() => {
      expect(fetchInboxEntries).toHaveBeenCalledWith(
        expect.objectContaining({ status: "unread" }),
      );
    });

    // Click "Read"
    await user.click(screen.getByText("Read"));

    await waitFor(() => {
      expect(fetchInboxEntries).toHaveBeenCalledWith(
        expect.objectContaining({ status: "read" }),
      );
    });

    // Click "All"
    await user.click(screen.getByText("All"));

    await waitFor(() => {
      expect(fetchInboxEntries).toHaveBeenCalledWith(
        expect.objectContaining({ status: "all" }),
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
});
