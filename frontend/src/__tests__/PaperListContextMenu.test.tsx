import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import PaperListContextMenu from "../components/PaperListContextMenu";
import type { Paper } from "../types";

const basePaper = (overrides: Partial<Paper> = {}): Paper => ({
  key: "paper-1",
  entry_type: "article",
  raw_bib: "",
  files: [],
  labels: [],
  ...overrides,
});

const defaultProps = {
  x: 100,
  y: 100,
  paperKeys: ["paper-1"],
  papers: [basePaper()],
  onStar: vi.fn(),
  onDownload: vi.fn(),
  onOpenDoi: vi.fn(),
  onOpenPdf: vi.fn(),
  onShowInFolder: vi.fn(),
  onAttachFiles: vi.fn(),
  onCopyId: vi.fn(),
  onOpenSciHub: vi.fn(),
};

describe("PaperListContextMenu", () => {
  it("renders 'Star' when no papers are starred", () => {
    render(<PaperListContextMenu {...defaultProps} />);
    expect(screen.getByText("Star")).toBeInTheDocument();
  });

  it("renders 'Unstar' when all papers are starred", () => {
    const props = {
      ...defaultProps,
      papers: [basePaper({ star: "yellow" })],
    };
    render(<PaperListContextMenu {...props} />);
    expect(screen.getByText("Unstar")).toBeInTheDocument();
  });

  it("renders both 'Star' and 'Unstar' when mixed", () => {
    const props = {
      ...defaultProps,
      paperKeys: ["paper-1", "paper-2"],
      papers: [
        basePaper({ key: "paper-1", star: "yellow" }),
        basePaper({ key: "paper-2", star: null }),
      ],
    };
    render(<PaperListContextMenu {...props} />);
    expect(screen.getByText("Star")).toBeInTheDocument();
    expect(screen.getByText("Unstar")).toBeInTheDocument();
  });

  it("shows paper count hint '(2)' for multi-select", () => {
    const props = {
      ...defaultProps,
      paperKeys: ["paper-1", "paper-2"],
      papers: [basePaper({ key: "paper-1" }), basePaper({ key: "paper-2" })],
    };
    render(<PaperListContextMenu {...props} />);
    // Count hint should appear on both Star and Fetch full text
    const hints = screen.getAllByText("(2)");
    expect(hints).toHaveLength(2);
  });

  it("shows 'Open DOI webpage' disabled when no DOI", () => {
    render(<PaperListContextMenu {...defaultProps} />);
    const item = screen.getByText("Open DOI webpage").closest("div");
    expect(item?.className).toContain("context-menu-item-disabled");
  });

  it("shows 'Open DOI webpage' enabled when paper has DOI", () => {
    const props = {
      ...defaultProps,
      papers: [basePaper({ doi: "10.1234/example" })],
    };
    render(<PaperListContextMenu {...props} />);
    const item = screen.getByText("Open DOI webpage").closest("div");
    expect(item?.className).not.toContain("context-menu-item-disabled");
  });

  it("shows 'Open with default app' disabled when no PDF", () => {
    render(<PaperListContextMenu {...defaultProps} />);
    const item = screen.getByText("Open with default app").closest("div");
    expect(item?.className).toContain("context-menu-item-disabled");
  });

  it("shows 'Open with default app' enabled when paper has PDF", () => {
    const props = {
      ...defaultProps,
      papers: [basePaper({ files: [{ name: "paper.pdf", size: 100 }] })],
    };
    render(<PaperListContextMenu {...props} />);
    const item = screen.getByText("Open with default app").closest("div");
    expect(item?.className).not.toContain("context-menu-item-disabled");
  });

  it("single-selection shows single-paper items (Open DOI, Open PDF, Show in folder, Attach files)", () => {
    const props = {
      ...defaultProps,
      papers: [
        basePaper({
          doi: "10.1234/example",
          files: [{ name: "paper.pdf", size: 100 }],
        }),
      ],
    };
    render(<PaperListContextMenu {...props} />);
    expect(screen.getByText("Open DOI webpage")).toBeInTheDocument();
    expect(screen.getByText("Open with default app")).toBeInTheDocument();
    expect(screen.getByText("Show in folder")).toBeInTheDocument();
    expect(screen.getByText("Attach file(s)")).toBeInTheDocument();
  });

  it("multi-selection hides single-paper items", () => {
    const props = {
      ...defaultProps,
      paperKeys: ["paper-1", "paper-2"],
      papers: [
        basePaper({
          key: "paper-1",
          doi: "10.1234/example",
          files: [{ name: "paper.pdf", size: 100 }],
        }),
        basePaper({
          key: "paper-2",
          doi: "10.5678/example",
          files: [{ name: "doc.pdf", size: 200 }],
        }),
      ],
    };
    render(<PaperListContextMenu {...props} />);
    expect(screen.queryByText("Open DOI webpage")).not.toBeInTheDocument();
    expect(screen.queryByText("Open with default app")).not.toBeInTheDocument();
    expect(screen.queryByText("Show in folder")).not.toBeInTheDocument();
    expect(screen.queryByText("Attach file(s)")).not.toBeInTheDocument();
  });

  it("clicking star calls onStar('yellow')", async () => {
    const onStar = vi.fn();
    const user = userEvent.setup();
    render(<PaperListContextMenu {...defaultProps} onStar={onStar} />);
    await user.click(screen.getByText("Star"));
    expect(onStar).toHaveBeenCalledWith("yellow");
  });

  it("clicking unstar calls onStar(null)", async () => {
    const onStar = vi.fn();
    const user = userEvent.setup();
    const props = {
      ...defaultProps,
      papers: [basePaper({ star: "yellow" })],
      onStar,
    };
    render(<PaperListContextMenu {...props} />);
    await user.click(screen.getByText("Unstar"));
    expect(onStar).toHaveBeenCalledWith(null);
  });

  it("clicking download calls onDownload", async () => {
    const onDownload = vi.fn();
    const user = userEvent.setup();
    render(<PaperListContextMenu {...defaultProps} onDownload={onDownload} />);
    await user.click(screen.getByText("Fetch full text"));
    expect(onDownload).toHaveBeenCalledTimes(1);
  });

  it("renders Translate and calls onTranslate when a handler is provided", async () => {
    const onTranslate = vi.fn();
    const user = userEvent.setup();
    render(
      <PaperListContextMenu {...defaultProps} onTranslate={onTranslate} />,
    );
    await user.click(screen.getByText("Translate"));
    expect(onTranslate).toHaveBeenCalledTimes(1);
  });

  it("renders Move to Trash and calls onMoveToTrash when provided", async () => {
    const onMoveToTrash = vi.fn();
    const user = userEvent.setup();
    render(
      <PaperListContextMenu {...defaultProps} onMoveToTrash={onMoveToTrash} />,
    );
    const item = screen.getByText("Move to Trash").closest("div");
    expect(item?.className).toContain("context-menu-item--danger");
    await user.click(screen.getByText("Move to Trash"));
    expect(onMoveToTrash).toHaveBeenCalledTimes(1);
  });

  it("renders Delete Permanently and calls onDeleteForever when provided", async () => {
    const onDeleteForever = vi.fn();
    const user = userEvent.setup();
    render(
      <PaperListContextMenu
        {...defaultProps}
        onDeleteForever={onDeleteForever}
      />,
    );
    await user.click(screen.getByText("Delete Permanently"));
    expect(onDeleteForever).toHaveBeenCalledTimes(1);
  });

  it("hides Translate and delete items when no handlers are provided", () => {
    render(<PaperListContextMenu {...defaultProps} />);
    expect(screen.queryByText("Translate")).not.toBeInTheDocument();
    expect(screen.queryByText("Move to Trash")).not.toBeInTheDocument();
    expect(screen.queryByText("Delete Permanently")).not.toBeInTheDocument();
  });

  it("shows the selected count on translate and delete items for multi-select", () => {
    const props = {
      ...defaultProps,
      paperKeys: ["paper-1", "paper-2"],
      papers: [basePaper({ key: "paper-1" }), basePaper({ key: "paper-2" })],
      onTranslate: vi.fn(),
      onMoveToTrash: vi.fn(),
    };
    render(<PaperListContextMenu {...props} />);
    // Star, Fetch full text, Translate and Move to Trash each show "(2)".
    expect(screen.getAllByText("(2)")).toHaveLength(4);
  });

  it("renders 'Copy paper ID' for a single paper", () => {
    render(<PaperListContextMenu {...defaultProps} />);
    expect(screen.getByText("Copy paper ID")).toBeInTheDocument();
  });

  it("renders submenu parent icons as glyphs, not literal escapes", () => {
    // JSX attribute strings do not process \uXXXX escapes; the icons are
    // passed as JS expressions so the glyph shows instead of "\u29C9...".
    render(<PaperListContextMenu {...defaultProps} />);
    expect(screen.getByText("\u29C9")).toBeInTheDocument();
    expect(screen.getByText("\u2192")).toBeInTheDocument();
    expect(screen.queryByText("\\u29C9")).not.toBeInTheDocument();
    expect(screen.queryByText("\\u2192")).not.toBeInTheDocument();
  });

  it("multi-selection hides 'Copy paper ID'", () => {
    const props = {
      ...defaultProps,
      paperKeys: ["paper-1", "paper-2"],
      papers: [
        basePaper({ key: "paper-1" }),
        basePaper({ key: "paper-2" }),
      ],
    };
    render(<PaperListContextMenu {...props} />);
    expect(screen.queryByText("Copy paper ID")).not.toBeInTheDocument();
  });

  it("disables 'Copy paper ID' when the paper has no identifiers", () => {
    render(<PaperListContextMenu {...defaultProps} />);
    const item = screen.getByText("Copy paper ID").closest("div");
    expect(item?.className).toContain("context-menu-item-disabled");
  });

  it("copies DOI, PMID, PMCID and arXiv ID when present", async () => {
    const onCopyId = vi.fn();
    const user = userEvent.setup();
    const props = {
      ...defaultProps,
      papers: [
        basePaper({
          doi: "10.1234/example",
          pmid: "12345678",
          pmc: "PMC1234567",
          eprint: "2301.12345",
          archiveprefix: "arXiv",
        }),
      ],
      onCopyId,
    };
    render(<PaperListContextMenu {...props} />);
    await user.hover(screen.getByText("Copy paper ID"));
    // fireEvent (not userEvent) for submenu clicks: userEvent's pointer
    // emulation closes the hover submenu in jsdom before the click lands.
    fireEvent.click(screen.getByText("DOI"));
    expect(onCopyId).toHaveBeenCalledWith("10.1234/example");
    fireEvent.click(screen.getByText("PMID"));
    expect(onCopyId).toHaveBeenCalledWith("12345678");
    fireEvent.click(screen.getByText("PMCID"));
    expect(onCopyId).toHaveBeenCalledWith("PMC1234567");
    fireEvent.click(screen.getByText("arXiv ID"));
    expect(onCopyId).toHaveBeenCalledWith("2301.12345");
  });

  it("normalizes a bare numeric PMCID to the PMC prefix form", async () => {
    const onCopyId = vi.fn();
    const user = userEvent.setup();
    const props = {
      ...defaultProps,
      papers: [basePaper({ pmc: "1234567" })],
      onCopyId,
    };
    render(<PaperListContextMenu {...props} />);
    await user.hover(screen.getByText("Copy paper ID"));
    fireEvent.click(screen.getByText("PMCID"));
    expect(onCopyId).toHaveBeenCalledWith("PMC1234567");
  });

  it("disables submenu items the paper lacks", async () => {
    const user = userEvent.setup();
    const props = {
      ...defaultProps,
      papers: [basePaper({ doi: "10.1234/example" })],
    };
    render(<PaperListContextMenu {...props} />);
    await user.hover(screen.getByText("Copy paper ID"));
    const pmid = screen.getByText("PMID").closest("div");
    expect(pmid?.className).toContain("context-menu-item-disabled");
    const pmcid = screen.getByText("PMCID").closest("div");
    expect(pmcid?.className).toContain("context-menu-item-disabled");
    const arxiv = screen.getByText("arXiv ID").closest("div");
    expect(arxiv?.className).toContain("context-menu-item-disabled");
    const doi = screen.getByText("DOI").closest("div");
    expect(doi?.className).not.toContain("context-menu-item-disabled");
  });

  it("disables 'Open Sci-Hub' when the paper has no DOI", () => {
    render(<PaperListContextMenu {...defaultProps} />);
    const item = screen.getByText("Open Sci-Hub").closest("div");
    expect(item?.className).toContain("context-menu-item-disabled");
  });

  it("opens a Sci-Hub mirror with the paper DOI in the system browser", async () => {
    const onOpenSciHub = vi.fn();
    const user = userEvent.setup();
    const props = {
      ...defaultProps,
      papers: [basePaper({ doi: "10.1234/example" })],
      onOpenSciHub,
    };
    render(<PaperListContextMenu {...props} />);
    await user.hover(screen.getByText("Open Sci-Hub"));
    // fireEvent (not userEvent) for submenu clicks: userEvent's pointer
    // emulation closes the hover submenu in jsdom before the click lands.
    fireEvent.click(screen.getByText("sci-hub.se"));
    expect(onOpenSciHub).toHaveBeenCalledWith(
      "https://sci-hub.se/10.1234/example",
    );
  });

  it("multi-selection hides 'Open Sci-Hub'", () => {
    const props = {
      ...defaultProps,
      paperKeys: ["paper-1", "paper-2"],
      papers: [
        basePaper({ key: "paper-1", doi: "10.1/a" }),
        basePaper({ key: "paper-2" }),
      ],
    };
    render(<PaperListContextMenu {...props} />);
    expect(screen.queryByText("Open Sci-Hub")).not.toBeInTheDocument();
  });

  it("click event stops propagation", async () => {
    const parentOnClick = vi.fn();
    const user = userEvent.setup();
    const { container } = render(
      <div onClick={parentOnClick}>
        <PaperListContextMenu {...defaultProps} />
      </div>,
    );
    await user.click(screen.getByText("Star"));
    expect(parentOnClick).not.toHaveBeenCalled();
  });
});
