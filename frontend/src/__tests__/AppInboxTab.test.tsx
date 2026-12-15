import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

// The App module reads the URL hash at import time, so load it only after the
// test environment has been prepared.
let App: (typeof import("../App"))["default"];

vi.mock("../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api")>();
  return {
    ...actual,
    fetchPapers: vi.fn().mockResolvedValue({ items: [], total: 0 }),
    fetchPaper: vi.fn().mockResolvedValue(null),
    fetchPaperPosition: vi.fn().mockResolvedValue(null),
    paperExists: vi.fn().mockResolvedValue(true),
    fetchStats: vi.fn().mockResolvedValue({
      total: 0,
      by_type: {},
      by_year: {},
      starred: 0,
      unlabeled: 0,
      recent_added: 0,
      recent_read: 0,
    }),
    fetchTrashedPapers: vi.fn().mockResolvedValue([]),
    fetchTrashStats: vi.fn().mockResolvedValue({ total: 0 }),
    fetchInboxStats: vi.fn().mockResolvedValue({
      total: 0,
      unread: 3,
      inbox_total: 0,
      archived_total: 2,
    }),
    fetchConfig: vi.fn().mockResolvedValue({
      pubmedDataDir: "",
      canOpenFolder: false,
      version: "test",
    }),
    fetchReindexProgress: vi.fn().mockResolvedValue({ status: "idle" }),
    fetchCitationRefreshProgress: vi
      .fn()
      .mockResolvedValue({ status: "idle" }),
    fetchLabels: vi.fn().mockResolvedValue([]),
    fetchCalendarCounts: vi.fn().mockResolvedValue({}),
    fetchInboxEntries: vi.fn().mockResolvedValue({ items: [], total: 0 }),
    fetchInboxRules: vi.fn().mockResolvedValue({ items: [] }),
    fetchExtensionState: vi.fn().mockResolvedValue({
      renderer_connected: false,
      view: "library",
      label: "",
      version: "test",
    }),
    fetchAiConfig: vi
      .fn()
      .mockResolvedValue({ configured: false, source: null }),
    touchPaper: vi.fn().mockResolvedValue(undefined),
    trashPaper: vi.fn().mockResolvedValue({ key: "" }),
    restorePaper: vi.fn().mockResolvedValue({ key: "" }),
    deletePaperPermanently: vi.fn().mockResolvedValue(undefined),
    emptyTrash: vi.fn().mockResolvedValue(undefined),
    translatePaper: vi.fn().mockResolvedValue({}),
    updatePaper: vi.fn().mockResolvedValue({}),
    setStar: vi.fn().mockResolvedValue(undefined),
    removeStar: vi.fn().mockResolvedValue(undefined),
    startReindex: vi.fn().mockResolvedValue({ status: "idle" }),
    startCitationRefresh: vi.fn().mockResolvedValue({ status: "idle" }),
    cancelCitationRefresh: vi.fn().mockResolvedValue({ status: "idle" }),
    addPaperLabel: vi.fn().mockResolvedValue(undefined),
    importPdfFile: vi.fn().mockResolvedValue({}),
    reportUiState: vi.fn().mockResolvedValue(undefined),
    pollUiCommand: vi.fn(() => new Promise(() => {})),
    completeUiCommand: vi.fn().mockResolvedValue(undefined),
  };
});

vi.mock("../useUiCommandChannel", () => ({
  useUiCommandChannel: vi.fn(),
}));

vi.mock("../components/Sidebar", () => ({
  default: () => (
    <aside className="sidebar" data-testid="library-sidebar">
      Library sidebar
    </aside>
  ),
}));

vi.mock("../components/Inbox", () => ({
  default: (props: {
    archivedView?: string;
    unreadCount?: number;
    archivedCount?: number;
    detailVisible?: boolean;
    onArchivedViewChange?: (v: "inbox" | "archived") => void;
    onCalendarToggle?: () => void;
    onToggleDetail?: () => void;
  }) => (
    <div className="inbox-page">
      <div data-testid="inbox-view">{props.archivedView ?? ""}</div>
      <div data-testid="inbox-unread-count">{props.unreadCount ?? 0}</div>
      <div data-testid="inbox-archived-count">{props.archivedCount ?? 0}</div>
      <div data-testid="inbox-detail-visible">
        {String(props.detailVisible)}
      </div>
      <button onClick={() => props.onArchivedViewChange?.("archived")}>
        Archived view
      </button>
      <button onClick={() => props.onCalendarToggle?.()}>
        Toggle calendar
      </button>
      <button onClick={() => props.onToggleDetail?.()}>Toggle preview</button>
    </div>
  ),
}));

vi.mock("../components/CalendarView", () => ({
  default: (props: { onViewPapers?: () => void }) => (
    <div className="calendar-view">
      <button onClick={() => props.onViewPapers?.()}>Back to Inbox</button>
    </div>
  ),
}));

vi.mock("../components/PaperList", () => ({
  default: () => <div className="library-table" data-testid="library-list" />,
}));

vi.mock("../components/PaperDetail", () => ({
  default: () => <div className="paper-tab-pane-stub" />,
}));

const originalHash = window.location.hash;
const originalElectronAPI = window.electronAPI;
const originalMatchMedia = window.matchMedia;

beforeAll(async () => {
  window.location.hash = "#all";
  const mod = await import("../App");
  App = mod.default;
});

beforeEach(() => {
  localStorage.clear();
  window.location.hash = "#all";
  window.electronAPI = { apiUrl: "/api", scaleFactor: 1 };
  Object.defineProperty(window, "matchMedia", {
    value: vi.fn().mockReturnValue({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }),
    writable: true,
    configurable: true,
  });
});

afterEach(() => {
  cleanup();
  window.location.hash = originalHash;
  window.electronAPI = originalElectronAPI;
  Object.defineProperty(window, "matchMedia", {
    value: originalMatchMedia,
    writable: true,
    configurable: true,
  });
});

describe("App Inbox tab", () => {
  it("activates the Inbox tab and deactivates the Paper Vault tab", async () => {
    const user = userEvent.setup();
    render(<App />);

    const homeTab = document.querySelector(".app-tab-home");
    expect(homeTab).toHaveClass("active");
    expect(document.querySelector(".app-tab-inbox.active")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Inbox" }));

    await waitFor(() => {
      expect(document.querySelector(".app-tab-inbox")).toHaveClass("active");
    });
    expect(screen.getByRole("button", { name: "Inbox" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(document.querySelector(".app-tab-home")).not.toHaveClass("active");
    expect(document.querySelectorAll(".app-tab-wrap.active")).toHaveLength(1);
  });

  it("hides the Library sidebar and gives Inbox the full content width", async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole("button", { name: "Inbox" }));
    await screen.findByTestId("inbox-view");

    expect(screen.queryByTestId("library-sidebar")).not.toBeInTheDocument();
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
    expect(document.querySelector(".resize-handle")).toBeNull();

    const mainArea = document.querySelector(".library-main-area");
    expect(mainArea).not.toBeNull();
    expect(mainArea?.parentElement).toHaveClass("app-body-main");
    expect(document.querySelector(".inbox-page")).toBeInTheDocument();
    await waitFor(() => {
      expect(window.location.hash).toBe("#inbox");
    });
  });

  it("restores the Paper Vault tab and Library sidebar when switching back to Library", async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole("button", { name: "Inbox" }));
    await screen.findByTestId("inbox-view");

    await user.click(screen.getByRole("button", { name: /Paper Vault/i }));

    await waitFor(() => {
      expect(document.querySelector(".app-tab-home")).toHaveClass("active");
    });
    expect(document.querySelector(".app-tab-inbox")).not.toHaveClass("active");
    expect(screen.getByRole("button", { name: "Inbox" })).not.toHaveAttribute(
      "aria-current",
    );
    expect(screen.getByTestId("library-sidebar")).toBeInTheDocument();
    expect(
      document.querySelector(".library-main-area .library-table"),
    ).not.toBeNull();
    expect(document.querySelector(".inbox-page")).toBeNull();
  });

  it("keeps Inbox counts, archived switch, calendar toggle, preview toggle and unread badge wired", async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole("button", { name: "Inbox" }));
    await screen.findByTestId("inbox-view");

    await waitFor(() => {
      const badge = screen
        .getByRole("button", { name: "Inbox" })
        .querySelector(".app-tab-badge");
      expect(badge).not.toBeNull();
      expect(badge).toHaveTextContent("3");
      expect(badge).toHaveAttribute("aria-label", "3 unread");
    });
    await waitFor(() => {
      expect(screen.getByTestId("inbox-unread-count")).toHaveTextContent("3");
      expect(screen.getByTestId("inbox-archived-count")).toHaveTextContent("2");
    });
    expect(screen.getByTestId("inbox-detail-visible")).toHaveTextContent(
      "false",
    );

    await user.click(screen.getByRole("button", { name: "Toggle preview" }));
    await waitFor(() => {
      expect(screen.getByTestId("inbox-detail-visible")).toHaveTextContent(
        "true",
      );
    });

    await user.click(screen.getByRole("button", { name: "Archived view" }));
    await waitFor(() => {
      expect(screen.getByTestId("inbox-view")).toHaveTextContent("archived");
      expect(window.location.hash).toBe("#inbox-archived");
    });
    expect(screen.queryByTestId("library-sidebar")).not.toBeInTheDocument();
    expect(document.querySelector(".app-tab-inbox")).toHaveClass("active");

    await user.click(screen.getByRole("button", { name: "Toggle calendar" }));
    await waitFor(() => {
      expect(document.querySelector(".calendar-view")).toBeInTheDocument();
    });
    expect(screen.queryByTestId("library-sidebar")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Back to Inbox" }));
    await screen.findByTestId("inbox-view");
    expect(document.querySelector(".calendar-view")).toBeNull();
    expect(screen.queryByTestId("library-sidebar")).not.toBeInTheDocument();
  });

  it("leaves Library list and filter controls available after returning from Inbox", async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole("button", { name: "Inbox" }));
    await screen.findByTestId("inbox-view");

    await user.click(screen.getByRole("button", { name: /Paper Vault/i }));

    await waitFor(() => {
      expect(screen.getByTestId("library-sidebar")).toBeInTheDocument();
      expect(screen.getByTestId("library-list")).toBeInTheDocument();
    });
    expect(screen.getByPlaceholderText("Search all papers...")).toBeInTheDocument();
    expect(document.querySelector(".inbox-page")).toBeNull();
  });
});
