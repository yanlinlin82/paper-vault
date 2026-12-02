import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import DuplicateView from "../components/DuplicateView";
import type { DuplicateMergePlan, DuplicateScanResult, Paper } from "../types";

vi.mock("../api", () => ({
  fetchDuplicates: vi.fn(),
  fetchDuplicatePlan: vi.fn(),
  mergeDuplicates: vi.fn(),
  lookupPaper: vi.fn(),
}));

import {
  fetchDuplicates,
  fetchDuplicatePlan,
  lookupPaper,
  mergeDuplicates,
} from "../api";

const scanResult: DuplicateScanResult = {
  group_count: 1,
  paper_count: 2,
  groups: [
    {
      id: "a+b",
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

  it("creates a merged entry and calls onChanged", async () => {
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

    expect(onChanged).toHaveBeenCalled();
    expect(await screen.findByText("newkey")).toBeInTheDocument();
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
});
