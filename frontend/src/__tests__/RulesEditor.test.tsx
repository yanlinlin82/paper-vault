import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import RulesEditor from "../components/RulesEditor";
import type { InboxRule } from "../types";

vi.mock("../api", () => ({
  fetchInboxRules: vi.fn(),
  createInboxRule: vi.fn(),
  updateInboxRule: vi.fn(),
  deleteInboxRule: vi.fn(),
}));

import {
  fetchInboxRules,
  createInboxRule,
  updateInboxRule,
  deleteInboxRule,
} from "../api";

const mockRules: InboxRule[] = [
  {
    id: 1,
    type: "keyword",
    value: "deep learning",
    label_name: "DL",
    memo: "Main topic",
    created_at: "2025-01-01T00:00:00Z",
    updated_at: "2025-01-10T00:00:00Z",
  },
  {
    id: 2,
    type: "keyword",
    value: "CRISPR",
    label_name: "",
    memo: "",
    created_at: "2025-02-01T00:00:00Z",
    updated_at: "",
  },
  {
    id: 3,
    type: "author",
    value: "Zhang Wei",
    label_name: "ZW",
    memo: "Collaborator",
    created_at: "2025-03-01T00:00:00Z",
    updated_at: "",
  },
  {
    id: 4,
    type: "journal",
    value: "Nature",
    label_name: "",
    memo: "",
    created_at: "2025-04-01T00:00:00Z",
    updated_at: "",
  },
];

describe("RulesEditor", () => {
  const user = userEvent.setup();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(fetchInboxRules).mockResolvedValue({ items: mockRules });
  });

  it('shows "Loading rules..." initially', () => {
    // Keep loading unresolved so we see the loading state
    vi.mocked(fetchInboxRules).mockImplementationOnce(
      () => new Promise(() => {}),
    );
    render(<RulesEditor />);
    expect(screen.getByText("Loading rules...")).toBeInTheDocument();
  });

  it("renders tab bar with all 5 rule types", async () => {
    render(<RulesEditor />);
    await waitFor(() =>
      expect(screen.getByText("Keyword")).toBeInTheDocument(),
    );

    expect(screen.getByText("Keyword")).toBeInTheDocument();
    expect(screen.getByText("Author")).toBeInTheDocument();
    expect(screen.getByText("Affiliation")).toBeInTheDocument();
    expect(screen.getByText("Journal")).toBeInTheDocument();
    expect(screen.getByText("Citation")).toBeInTheDocument();
  });

  it("shows rules from API, filtered by active tab", async () => {
    render(<RulesEditor />);

    // Default tab is "keyword" — should see keyword rules only
    await waitFor(() => {
      expect(screen.getByText("deep learning")).toBeInTheDocument();
    });
    expect(screen.getByText("CRISPR")).toBeInTheDocument();
    // Author rule (Zhang Wei) should NOT appear on keyword tab
    expect(screen.queryByText("Zhang Wei")).not.toBeInTheDocument();
    // Journal rule should not appear either
    expect(screen.queryByText("Nature")).not.toBeInTheDocument();
  });

  it("clicking a tab switches visible rules", async () => {
    render(<RulesEditor />);

    // Wait for load
    await waitFor(() => {
      expect(screen.getByText("deep learning")).toBeInTheDocument();
    });

    // Click Author tab
    await user.click(screen.getByText("Author"));

    await waitFor(() => {
      expect(screen.getByText("Zhang Wei")).toBeInTheDocument();
    });
    expect(screen.queryByText("deep learning")).not.toBeInTheDocument();
  });

  it('shows "+ New Rule" button that opens create form', async () => {
    render(<RulesEditor />);

    await waitFor(() => {
      expect(screen.getByText("Keyword")).toBeInTheDocument();
    });

    const newRuleBtn = screen.getByText("+ New Rule");
    await user.click(newRuleBtn);

    // Create form should now be visible
    expect(screen.getByPlaceholderText(/e\.g\./)).toBeInTheDocument();
    expect(screen.getByText("Add Rule")).toBeInTheDocument();
  });

  it("create form validates required value", async () => {
    render(<RulesEditor />);

    await waitFor(() => {
      expect(screen.getByText("Keyword")).toBeInTheDocument();
    });

    // Open create form
    await user.click(screen.getByText("+ New Rule"));
    const addBtn = screen.getByText("Add Rule");

    // Submit without value
    await user.click(addBtn);

    expect(screen.getByText("Value is required.")).toBeInTheDocument();
  });

  it("creating a rule calls createInboxRule then reloads", async () => {
    vi.mocked(createInboxRule).mockResolvedValue({ success: true, id: 99 });
    render(<RulesEditor />);

    await waitFor(() => {
      expect(screen.getByText("Keyword")).toBeInTheDocument();
    });

    // Open create form
    await user.click(screen.getByText("+ New Rule"));

    const valueInput = screen.getByPlaceholderText(/e\.g\./);
    await user.type(valueInput, "machine learning");

    const addBtn = screen.getByText("Add Rule");
    await user.click(addBtn);

    await waitFor(() => {
      expect(createInboxRule).toHaveBeenCalledWith({
        type: "keyword",
        value: "machine learning",
        label_name: "",
        memo: "",
      });
    });

    // Should reload rules
    expect(fetchInboxRules).toHaveBeenCalledTimes(2);
  });

  it("clicking Edit on a rule switches to edit mode", async () => {
    render(<RulesEditor />);

    await waitFor(() => {
      expect(screen.getByText("deep learning")).toBeInTheDocument();
    });

    const editButtons = screen.getAllByText("Edit");
    await user.click(editButtons[0]);

    // Should show Save / Cancel and inputs
    expect(screen.getByText("Save")).toBeInTheDocument();
    expect(screen.getByText("Cancel")).toBeInTheDocument();

    // The value input should contain the rule value
    const valueInput = screen.getByDisplayValue("deep learning");
    expect(valueInput).toBeInTheDocument();
  });

  it("saving edit calls updateInboxRule", async () => {
    vi.mocked(updateInboxRule).mockResolvedValue({ success: true });
    render(<RulesEditor />);

    await waitFor(() => {
      expect(screen.getByText("deep learning")).toBeInTheDocument();
    });

    // Click Edit on first rule
    const editButtons = screen.getAllByText("Edit");
    await user.click(editButtons[0]);

    // Modify the value
    const valueInput = screen.getByDisplayValue("deep learning");
    await user.clear(valueInput);
    await user.type(valueInput, "deep learning v2");

    // Click Save
    await user.click(screen.getByText("Save"));

    await waitFor(() => {
      expect(updateInboxRule).toHaveBeenCalledWith(1, {
        type: "keyword",
        value: "deep learning v2",
        label_name: "DL",
        memo: "Main topic",
      });
    });

    // Should reload rules after save
    expect(fetchInboxRules).toHaveBeenCalledTimes(2);
  });

  it("delete with confirm calls deleteInboxRule", async () => {
    vi.mocked(deleteInboxRule).mockResolvedValue({ success: true });
    vi.spyOn(window, "confirm").mockImplementation(() => true);

    render(<RulesEditor />);

    await waitFor(() => {
      expect(screen.getByText("deep learning")).toBeInTheDocument();
    });

    const deleteButtons = screen.getAllByText("Delete");
    await user.click(deleteButtons[0]);

    await waitFor(() => {
      expect(deleteInboxRule).toHaveBeenCalledWith(1);
    });
  });

  it("shows empty state when no rules for tab", async () => {
    // Only load with no keyword rules by returning only author rules
    const authorOnlyRules = mockRules.filter((r) => r.type === "author");
    vi.mocked(fetchInboxRules).mockResolvedValue({ items: authorOnlyRules });

    render(<RulesEditor />);

    await waitFor(() => {
      expect(screen.getByText("No keyword rules defined")).toBeInTheDocument();
    });

    expect(
      screen.getByText('Click "+ New Rule" to add one'),
    ).toBeInTheDocument();
  });

  it("back button calls onBack callback", async () => {
    const onBack = vi.fn();
    render(<RulesEditor onBack={onBack} />);

    await waitFor(() => {
      expect(screen.getByText("Keyword")).toBeInTheDocument();
    });

    await user.click(screen.getByText(/Back to Inbox/));

    expect(onBack).toHaveBeenCalledTimes(1);
  });
});
