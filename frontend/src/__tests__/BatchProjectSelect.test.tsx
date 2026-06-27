import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import BatchProjectSelect from "../components/BatchProjectSelect";
import type { ProjectInfo } from "../types";

const mockProjects: ProjectInfo[] = [
  { name: "Project Alpha", description: "", count: 5, created_at: "" },
  { name: "Project Beta", description: "", count: 3, created_at: "" },
];

vi.mock("../api", () => ({
  fetchProjects: vi.fn(),
  addPaperProject: vi.fn(),
}));

import { fetchProjects, addPaperProject } from "../api";

describe("BatchProjectSelect", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders a list of projects after fetching", async () => {
    vi.mocked(fetchProjects).mockResolvedValueOnce(mockProjects);

    render(
      <BatchProjectSelect
        paperKeys={["key1", "key2"]}
        onDone={() => {}}
        onClose={() => {}}
      />,
    );

    expect(await screen.findByText("Project Alpha")).toBeInTheDocument();
    expect(screen.getByText("Project Beta")).toBeInTheDocument();
    expect(screen.getByText("Add to project (2 papers)")).toBeInTheDocument();
  });

  it("shows 'No projects yet' when list is empty", async () => {
    vi.mocked(fetchProjects).mockResolvedValueOnce([]);

    render(
      <BatchProjectSelect
        paperKeys={["key1"]}
        onDone={() => {}}
        onClose={() => {}}
      />,
    );

    expect(await screen.findByText("No projects yet")).toBeInTheDocument();
  });

  it("calls addPaperProject for each key and then onDone", async () => {
    vi.mocked(fetchProjects).mockResolvedValueOnce(mockProjects);
    vi.mocked(addPaperProject).mockResolvedValue(undefined);
    const onDone = vi.fn();
    const user = userEvent.setup();

    render(
      <BatchProjectSelect
        paperKeys={["key1", "key2"]}
        onDone={onDone}
        onClose={() => {}}
      />,
    );

    await screen.findByText("Project Alpha");
    await user.click(screen.getByText("Project Alpha"));

    await waitFor(() => {
      expect(addPaperProject).toHaveBeenCalledTimes(2);
      expect(addPaperProject).toHaveBeenCalledWith("key1", "Project Alpha");
      expect(addPaperProject).toHaveBeenCalledWith("key2", "Project Alpha");
      expect(onDone).toHaveBeenCalledTimes(1);
    });
  });

  it("calls onClose when clicking Cancel", async () => {
    vi.mocked(fetchProjects).mockResolvedValueOnce(mockProjects);
    const onClose = vi.fn();
    const user = userEvent.setup();

    render(
      <BatchProjectSelect
        paperKeys={["key1"]}
        onDone={() => {}}
        onClose={onClose}
      />,
    );

    await screen.findByText("Project Alpha");
    await user.click(screen.getByText("Cancel"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("disables buttons while loading", async () => {
    vi.mocked(fetchProjects).mockResolvedValueOnce(mockProjects);
    // Keep addPaperProject pending so loading stays true
    vi.mocked(addPaperProject).mockImplementationOnce(
      () => new Promise(() => {}),
    );
    const user = userEvent.setup();

    render(
      <BatchProjectSelect
        paperKeys={["key1"]}
        onDone={() => {}}
        onClose={() => {}}
      />,
    );

    await screen.findByText("Project Alpha");
    await user.click(screen.getByText("Project Alpha"));

    // All project buttons should be disabled while saving
    await waitFor(() => {
      const buttons = screen.getAllByRole("button");
      buttons.forEach((btn) => {
        if (btn.textContent?.includes("Project")) {
          expect(btn).toBeDisabled();
        }
      });
    });
  });
});
