import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import DuplicateView from "../components/DuplicateView";
import type {
  DuplicateGroup,
  DuplicateMergePlan,
  DuplicateScanResult,
  DuplicateVerifyResult,
  Paper,
} from "../types";

vi.mock("../api", () => ({
  fetchDuplicates: vi.fn(),
  fetchDuplicatePlan: vi.fn(),
  mergeDuplicates: vi.fn(),
  mergeDuplicateBatch: vi.fn(),
  lookupPaper: vi.fn(),
  dismissDuplicates: vi.fn(),
  undismissDuplicates: vi.fn(),
  verifyDuplicates: vi.fn(),
  applyIdentifierCorrection: vi.fn(),
}));

import {
  applyIdentifierCorrection,
  dismissDuplicates,
  fetchDuplicates,
  fetchDuplicatePlan,
  lookupPaper,
  mergeDuplicateBatch,
  mergeDuplicates,
  verifyDuplicates,
} from "../api";

const scanResult: DuplicateScanResult = {
  group_count: 1,
  paper_count: 2,
  dismissed_count: 0,
  groups: [
    {
      id: "a+b",
      signature: "a|b",
      dismissed: false,
      confidence: "high",
      reasons: [{ type: "pmid", value: "111" }],
      warnings: [],
      members: [
        {
          key: "a",
          title: "Deep Learning",
          author: "Smith, John",
          year: "2024",
          journal: "Nature",
          pmid: "111",
          doi: "",
          star: null,
          added_at: "2024-01-01",
          has_pdf: true,
          file_count: 1,
          labels: ["nlp"],
        },
        {
          key: "b",
          title: "Deep Learning for Science",
          author: "Smith, John",
          year: "2024",
          journal: "Nature",
          pmid: "111",
          doi: "10.1/x",
          star: null,
          added_at: "2024-02-01",
          has_pdf: false,
          file_count: 0,
          labels: [],
        },
      ],
    },
  ],
};

const secondGroup: DuplicateGroup = {
  ...scanResult.groups[0],
  id: "c+d",
  members: [
    { ...scanResult.groups[0].members[0], key: "c", title: "Second Duplicate" },
    { ...scanResult.groups[0].members[1], key: "d", title: "Second Duplicate Work" },
  ],
};

const emptyAi = {
  translate: false,
  summary: false,
  chat: 0,
  interpret: false,
  annotations: 0,
  pdf_notes: 0,
};

const plan: DuplicateMergePlan = {
  sources: [
    {
      key: "a",
      entry_type: "article",
      fields: { title: "Deep Learning", author: "Smith, John", year: "2024", doi: "10.1/x" },
      authors: [],
      files: [{ name: "a.pdf", size: 1024, display_name: "A paper" }],
      labels: ["nlp"],
      star: null,
      has_notes: false,
      added_at: "2024-01-01",
      ai: { ...emptyAi, translate: true, chat: 2, annotations: 1 },
    },
    {
      key: "b",
      entry_type: "article",
      fields: {
        title: "Deep Learning for Science",
        author: "Smith, John and Lee, Ann",
        year: "2024",
      },
      authors: [],
      files: [],
      labels: [],
      star: null,
      has_notes: false,
      added_at: "2024-02-01",
      ai: emptyAi,
    },
  ],
  suggested: {
    key: "smith_2024_deep_learning_science",
    entry_type: "article",
    fields: {
      title: "Deep Learning for Science",
      author: "Smith, John and Lee, Ann",
      year: "2024",
      doi: "10.1/x",
    },
    authors: [],
  },
};

const twoSuggestionVerify: DuplicateVerifyResult = {
  members: [
    {
      key: "a",
      title: "Deep Learning",
      verdict: "suspect",
      checks: [
        {
          field: "pmid",
          value: "111",
          status: "mismatch",
          resolved_title: "Deep Learning for Science",
          matches_member: "b",
          message: "PMID 111 resolves to another member's paper (b).",
        },
      ],
      suggestions: [
        { field: "pmid", action: "clear", value: "", reason: "wrong PMID" },
        {
          field: "doi",
          action: "set",
          value: "10.9/right",
          reason: "canonical DOI",
        },
      ],
    },
  ],
  mismatch_count: 1,
  unverified_count: 0,
  belongs_to: [{ key: "a", field: "pmid", value: "111", other: "b" }],
  likely_not_duplicates: true,
  summary: "Suggestions available.",
};

async function openGroup(user: ReturnType<typeof userEvent.setup>) {
  vi.mocked(fetchDuplicates).mockResolvedValue(scanResult);
  vi.mocked(fetchDuplicatePlan).mockResolvedValue(plan);
  render(<DuplicateView onClose={() => {}} onChanged={() => {}} />);
  await user.click(await screen.findByRole("button", { name: /Deep Learning/ }));
  await screen.findByDisplayValue("Deep Learning for Science");
}

describe("DuplicateView", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("shows a loading state while scanning", () => {
    vi.mocked(fetchDuplicates).mockReturnValue(new Promise(() => {}));

    render(<DuplicateView onClose={() => {}} onChanged={() => {}} />);

    expect(screen.getByText("Scanning library...")).toBeInTheDocument();
  });

  it("lists duplicate groups with their keys and size", async () => {
    vi.mocked(fetchDuplicates).mockResolvedValue(scanResult);

    render(<DuplicateView onClose={() => {}} onChanged={() => {}} />);

    expect(await screen.findByText("Deep Learning")).toBeInTheDocument();
    expect(screen.getByText("2 papers")).toBeInTheDocument();
    expect(screen.getByText("a · b")).toBeInTheDocument();
  });

  it("filters groups by keyword", async () => {
    const user = userEvent.setup();
    vi.mocked(fetchDuplicates).mockResolvedValue(scanResult);

    render(<DuplicateView onClose={() => {}} onChanged={() => {}} />);
    await screen.findByText("Deep Learning");

    const search = screen.getByRole("searchbox");
    await user.type(search, "10.1/x");
    expect(screen.getByText("Deep Learning")).toBeInTheDocument();

    await user.clear(search);
    await user.type(search, "zzz");
    expect(screen.getByText("No groups match your filter.")).toBeInTheDocument();

    await user.clear(search);
    expect(screen.getByText("Deep Learning")).toBeInTheDocument();
  });

  it("loads the side-by-side comparison for the selected group", async () => {
    const user = userEvent.setup();
    await openGroup(user);

    await waitFor(() => {
      expect(fetchDuplicatePlan).toHaveBeenCalledWith(["a", "b"]);
    });

    // One column per source, plus the merged column and the differing field.
    expect(screen.getByRole("columnheader", { name: /^a/ })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: /^b/ })).toBeInTheDocument();
    expect(screen.getByText(/a\.pdf/)).toBeInTheDocument();
    // The title and author rows differ between the two sources.
    expect(screen.getAllByTitle("Values differ").length).toBeGreaterThan(0);
  });

  it("can hide identical fields with the differences filter", async () => {
    const user = userEvent.setup();
    await openGroup(user);

    expect(screen.getByText("year")).toBeInTheDocument();

    await user.click(
      screen.getByRole("checkbox", { name: /only differences/i }),
    );

    // year is identical across the two sources, so it is hidden.
    expect(screen.queryByText("year")).not.toBeInTheDocument();
    expect(screen.getByText("title")).toBeInTheDocument();
  });

  it("batch-merges selected groups with the suggested values", async () => {
    const user = userEvent.setup();
    const onChanged = vi.fn();
    vi.mocked(fetchDuplicates).mockResolvedValue(scanResult);
    vi.mocked(mergeDuplicateBatch).mockResolvedValue({
      merged: 1,
      failed: 0,
      results: [
        {
          keys: ["a", "b"],
          key: "newkey",
          trashed: [],
          files: { copied: 1, skipped: 0 },
          ai: emptyAi,
          errors: [],
        },
      ],
    });

    render(<DuplicateView onClose={() => {}} onChanged={onChanged} />);
    await screen.findByText("Deep Learning");

    await user.click(
      screen.getByRole("button", { name: /Select all eligible \(1\)/ }),
    );
    await user.click(screen.getByRole("button", { name: /Merge selected \(1\)/ }));
    await user.click(screen.getByRole("button", { name: "Confirm merge" }));

    await waitFor(() => {
      expect(mergeDuplicateBatch).toHaveBeenCalledWith([["a", "b"]]);
    });
    expect(await screen.findByText(/Merged 1 group/)).toBeInTheDocument();
    expect(onChanged).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(onChanged).toHaveBeenCalled();
  });

  it("shows progress and merges each selected group in turn", async () => {
    const user = userEvent.setup();
    const onChanged = vi.fn();
    const twoGroups: DuplicateScanResult = {
      ...scanResult,
      group_count: 2,
      paper_count: 4,
      groups: [scanResult.groups[0], secondGroup],
    };
    vi.mocked(fetchDuplicates).mockResolvedValue(twoGroups);
    vi.mocked(mergeDuplicateBatch)
      .mockResolvedValueOnce({
        merged: 1,
        failed: 0,
        results: [{ keys: ["a", "b"], key: "ka", errors: [] }],
      })
      .mockResolvedValueOnce({
        merged: 1,
        failed: 0,
        results: [{ keys: ["c", "d"], key: "kd", errors: [] }],
      });

    render(<DuplicateView onClose={() => {}} onChanged={onChanged} />);
    await screen.findByText("Deep Learning");

    await user.click(
      screen.getByRole("button", { name: /Select all eligible \(2\)/ }),
    );
    await user.click(screen.getByRole("button", { name: /Merge selected \(2\)/ }));
    await user.click(screen.getByRole("button", { name: "Confirm merge" }));

    await waitFor(() => {
      expect(mergeDuplicateBatch).toHaveBeenCalledTimes(2);
    });
    expect(vi.mocked(mergeDuplicateBatch).mock.calls[0][0]).toEqual([["a", "b"]]);
    expect(vi.mocked(mergeDuplicateBatch).mock.calls[1][0]).toEqual([["c", "d"]]);
    expect(await screen.findByText(/Merged 2 group/)).toBeInTheDocument();
  });

  it("keeps going when one group fails", async () => {
    const user = userEvent.setup();
    const twoGroups: DuplicateScanResult = {
      ...scanResult,
      group_count: 2,
      paper_count: 4,
      groups: [scanResult.groups[0], secondGroup],
    };
    vi.mocked(fetchDuplicates).mockResolvedValue(twoGroups);
    vi.mocked(mergeDuplicateBatch)
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce({
        merged: 1,
        failed: 0,
        results: [{ keys: ["c", "d"], key: "kd", errors: [] }],
      });

    render(<DuplicateView onClose={() => {}} onChanged={() => {}} />);
    await screen.findByText("Deep Learning");

    await user.click(
      screen.getByRole("button", { name: /Select all eligible \(2\)/ }),
    );
    await user.click(screen.getByRole("button", { name: /Merge selected \(2\)/ }));
    await user.click(screen.getByRole("button", { name: "Confirm merge" }));

    expect(await screen.findByText(/Merged 1 group/)).toBeInTheDocument();
    expect(screen.getByText(/1 failed/)).toBeInTheDocument();
    expect(await screen.findByText("boom")).toBeInTheDocument();
  });

  it("offers batch merge for low-confidence groups without warnings", async () => {
    const lowGroup: DuplicateGroup = {
      ...scanResult.groups[0],
      confidence: "low",
      warnings: [],
    };
    vi.mocked(fetchDuplicates).mockResolvedValue({
      ...scanResult,
      groups: [lowGroup],
    });

    render(<DuplicateView onClose={() => {}} onChanged={() => {}} />);
    await screen.findByText("Deep Learning");

    expect(screen.getByRole("checkbox")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Select all eligible \(1\)/ }),
    ).toBeEnabled();
  });

  it("does not offer batch merge for groups that need review", async () => {
    const warned: DuplicateScanResult = {
      ...scanResult,
      groups: [
        {
          ...scanResult.groups[0],
          confidence: "low",
          warnings: [
            "Shared pmid 0 but the member titles do not match; verify the identifier.",
          ],
        },
      ],
    };
    vi.mocked(fetchDuplicates).mockResolvedValue(warned);

    render(<DuplicateView onClose={() => {}} onChanged={() => {}} />);
    await screen.findByText("Deep Learning");

    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Select all eligible \(0\)/ }),
    ).toBeDisabled();
  });

  it("creates a merged entry, advances, and refreshes on close", async () => {
    const user = userEvent.setup();
    const onChanged = vi.fn();
    vi.mocked(fetchDuplicates).mockResolvedValue(scanResult);
    vi.mocked(fetchDuplicatePlan).mockResolvedValue(plan);
    vi.mocked(mergeDuplicates).mockResolvedValue({
      key: "newkey",
      entry_type: "article",
      fields: {},
      trashed: [
        { key: "a", trash_key: "a" },
        { key: "b", trash_key: "b" },
      ],
      files: { copied: 1, skipped: 0 },
      ai: { ...emptyAi, translate: true, chat: 2, annotations: 1 },
      labels: ["nlp"],
      notes_merged: false,
      errors: [],
    });

    render(<DuplicateView onClose={() => {}} onChanged={onChanged} />);
    await user.click(await screen.findByRole("button", { name: /Deep Learning/ }));
    await screen.findByDisplayValue("Deep Learning for Science");

    await user.click(screen.getByRole("button", { name: "Create merged entry" }));

    await waitFor(() => {
      expect(mergeDuplicates).toHaveBeenCalledTimes(1);
    });
    const payload = vi.mocked(mergeDuplicates).mock.calls[0][0];
    expect(payload.keys).toEqual(["a", "b"]);
    expect(payload.entry_type).toBe("article");
    expect(payload.fields.title).toBe("Deep Learning for Science");
    expect(payload.files).toEqual([{ key: "a", name: "a.pdf" }]);
    expect(payload.ai?.translate).toBe(true);
    expect(payload.ai?.summary).toBe(false);

    expect(onChanged).not.toHaveBeenCalled();
    expect(await screen.findByText(/Merged newkey/)).toBeInTheDocument();
    // The list updates locally; it must not fall back to the scan screen.
    expect(screen.queryByText("Scanning library...")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(onChanged).toHaveBeenCalled();
  });

  it("selects the next group after a merge", async () => {
    const user = userEvent.setup();
    vi.mocked(fetchDuplicates).mockResolvedValue({
      ...scanResult,
      group_count: 2,
      paper_count: 4,
      groups: [scanResult.groups[0], secondGroup],
    });
    vi.mocked(fetchDuplicatePlan).mockResolvedValue(plan);
    vi.mocked(mergeDuplicates).mockResolvedValue({
      key: "newkey",
      entry_type: "article",
      fields: {},
      trashed: [
        { key: "a", trash_key: "a" },
        { key: "b", trash_key: "b" },
      ],
      files: { copied: 1, skipped: 0 },
      ai: emptyAi,
      labels: [],
      notes_merged: false,
      errors: [],
    });

    render(<DuplicateView onClose={() => {}} onChanged={() => {}} />);
    await user.click(await screen.findByRole("button", { name: /Deep Learning/ }));
    await screen.findByDisplayValue("Deep Learning for Science");

    await user.click(screen.getByRole("button", { name: "Create merged entry" }));

    await waitFor(() => {
      expect(fetchDuplicatePlan).toHaveBeenLastCalledWith(["c", "d"]);
    });
    expect(await screen.findByText(/Merged newkey/)).toBeInTheDocument();
  });

  it("requires confirmation when the group has identifier warnings", async () => {
    const user = userEvent.setup();
    const warned: DuplicateScanResult = {
      ...scanResult,
      groups: [
        {
          ...scanResult.groups[0],
          confidence: "low",
          warnings: [
            "Shared pmid 0 but the member titles do not match; verify the identifier.",
          ],
        },
      ],
    };
    vi.mocked(fetchDuplicates).mockResolvedValue(warned);
    vi.mocked(fetchDuplicatePlan).mockResolvedValue(plan);

    render(<DuplicateView onClose={() => {}} onChanged={() => {}} />);
    expect(
      (await screen.findAllByText(/member titles do not match/)).length,
    ).toBeGreaterThan(0);

    await user.click(screen.getByRole("button", { name: /Deep Learning/ }));
    await screen.findByDisplayValue("Deep Learning for Science");

    const create = screen.getByRole("button", { name: "Create merged entry" });
    expect(create).toBeDisabled();

    await user.click(
      screen.getByRole("checkbox", { name: /verified these records/ }),
    );
    expect(create).toBeEnabled();
  });

  it("offers looked-up metadata as a Latest column", async () => {
    const user = userEvent.setup();
    await openGroup(user);
    vi.mocked(lookupPaper).mockResolvedValue({
      key: "x",
      entry_type: "article",
      raw_bib: "",
      files: [],
      labels: [],
      title: "Fetched Title",
      doi: "10.1/x",
    } as Paper);

    await user.type(
      screen.getByPlaceholderText("DOI / PMID / PMCID / arXiv"),
      "10.1/x",
    );
    await user.click(screen.getByRole("button", { name: "Look up" }));

    expect(
      await screen.findByRole("columnheader", { name: "Latest" }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Use lookup for all" }));
    expect(screen.getByDisplayValue("Fetched Title")).toBeInTheDocument();
  });

  it('shows "No duplicates found." when there are none', async () => {
    vi.mocked(fetchDuplicates).mockResolvedValue({
      groups: [],
      group_count: 0,
      paper_count: 0,
      dismissed_count: 0,
    });

    render(<DuplicateView onClose={() => {}} onChanged={() => {}} />);

    expect(await screen.findByText("No duplicates found.")).toBeInTheDocument();
  });

  it("shows the error and a Retry button when the scan fails", async () => {
    vi.mocked(fetchDuplicates).mockRejectedValue(new Error("scan failed"));

    render(<DuplicateView onClose={() => {}} onChanged={() => {}} />);

    expect(await screen.findByText("scan failed")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });

  it("marks a group as not a duplicate and removes it from the list", async () => {
    const user = userEvent.setup();
    vi.mocked(dismissDuplicates).mockResolvedValue({
      dismissed: { keys: ["a", "b"], dismissed_at: "2024-01-01" },
    });
    await openGroup(user);

    await user.click(screen.getByRole("button", { name: "Not a duplicate" }));

    expect(dismissDuplicates).toHaveBeenCalledWith(["a", "b"]);
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: /Deep Learning/ }),
      ).not.toBeInTheDocument(),
    );
  });

  it("renders identifier verification results and a dismiss action", async () => {
    const user = userEvent.setup();
    vi.mocked(verifyDuplicates).mockResolvedValue({
      members: [
        {
          key: "a",
          title: "Deep Learning",
          verdict: "suspect",
          checks: [
            {
              field: "pmid",
              value: "111",
              status: "mismatch",
              resolved_title: "Deep Learning for Science",
              matches_member: "b",
              message: "PMID 111 resolves to another member's paper (b).",
            },
          ],
          suggestions: [
            {
              field: "pmid",
              action: "clear",
              value: "",
              reason: "PMID 111 resolves to another member's paper (b).",
            },
          ],
        },
      ],
      mismatch_count: 1,
      unverified_count: 0,
      belongs_to: [{ key: "a", field: "pmid", value: "111", other: "b" }],
      likely_not_duplicates: true,
      summary: "These look like different papers.",
    });
    await openGroup(user);

    await user.click(screen.getByRole("button", { name: "Check identifiers" }));

    expect(await screen.findByText(/different papers/)).toBeInTheDocument();
    expect(
      screen.getAllByRole("button", { name: "Mark as not a duplicate" }).length,
    ).toBeGreaterThan(0);
  });

  it("keeps the verification panel after applying one correction", async () => {
    const user = userEvent.setup();
    vi.mocked(verifyDuplicates).mockResolvedValue(twoSuggestionVerify);
    vi.mocked(applyIdentifierCorrection).mockResolvedValue({
      key: "a",
      field: "pmid",
      value: "",
    });
    await openGroup(user);

    await user.click(screen.getByRole("button", { name: "Check identifiers" }));
    await screen.findByText("Suggestions available.");
    expect(screen.getAllByRole("button", { name: "Apply" })).toHaveLength(2);

    await user.click(screen.getAllByRole("button", { name: "Apply" })[0]);

    // One suggestion is now applied; the panel survives so the other can be
    // applied too.
    expect(await screen.findByText("Applied")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Apply" })).toHaveLength(1);
    expect(screen.getByText("Suggestions available.")).toBeInTheDocument();
  });

  it("applies every pending correction in one pass", async () => {
    const user = userEvent.setup();
    vi.mocked(verifyDuplicates).mockResolvedValue(twoSuggestionVerify);
    vi.mocked(applyIdentifierCorrection).mockResolvedValue({
      key: "a",
      field: "pmid",
      value: "",
    });
    await openGroup(user);

    await user.click(screen.getByRole("button", { name: "Check identifiers" }));
    await screen.findByText("Suggestions available.");

    await user.click(
      screen.getByRole("button", { name: /Apply all corrections/ }),
    );

    await waitFor(() =>
      expect(applyIdentifierCorrection).toHaveBeenCalledTimes(2),
    );
  });
});
