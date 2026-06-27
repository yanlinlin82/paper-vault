import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import ManageProjectsDialog from "../components/ManageProjectsDialog";
import type { ProjectInfo } from "../types";

vi.mock("../api", () => ({
  fetchProjects: vi.fn(),
  renameProject: vi.fn(),
  deleteProject: vi.fn(),
}));

import { fetchProjects, renameProject, deleteProject } from "../api";

const mockProjects: ProjectInfo[] = [
  {
    name: "Project Alpha",
    description: "First project",
    count: 5,
    created_at: "2024-01-01",
  },
  { name: "Project Beta", description: "", count: 3, created_at: "2024-02-01" },
  {
    name: "Project Gamma",
    description: "Third project",
    count: 8,
    created_at: "2024-03-01",
  },
];

describe("ManageProjectsDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("shows loading initially, then renders project list", async () => {
    vi.mocked(fetchProjects).mockResolvedValue(mockProjects);

    render(<ManageProjectsDialog onClose={() => {}} onChanged={() => {}} />);

    // Shows loading state
    expect(screen.getByText("Loading...")).toBeInTheDocument();

    // After fetch resolves, projects appear
    expect(await screen.findByText("Project Alpha")).toBeInTheDocument();
    expect(screen.getByText("Project Beta")).toBeInTheDocument();
    expect(screen.getByText("Project Gamma")).toBeInTheDocument();
    // Header remains visible
    expect(screen.getByText("Manage Projects")).toBeInTheDocument();
    // Loading should be gone
    expect(screen.queryByText("Loading...")).not.toBeInTheDocument();
  });

  it('shows "No projects yet" when empty', async () => {
    vi.mocked(fetchProjects).mockResolvedValue([]);

    render(<ManageProjectsDialog onClose={() => {}} onChanged={() => {}} />);

    expect(await screen.findByText("No projects yet.")).toBeInTheDocument();
  });

  it("delete button shows confirm dialog then calls deleteProject + load + onChanged", async () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    const onChanged = vi.fn();
    vi.mocked(fetchProjects).mockResolvedValue(mockProjects);
    vi.mocked(deleteProject).mockResolvedValue(undefined);

    render(<ManageProjectsDialog onClose={() => {}} onChanged={onChanged} />);

    await screen.findByText("Project Alpha");

    // Click the delete button (×) for Project Alpha
    const deleteButtons = screen.getAllByTitle("Delete project");
    await userEvent.setup().click(deleteButtons[0]);

    expect(confirmSpy).toHaveBeenCalledWith(
      'Delete project "Project Alpha"?\n\nIt will be removed from all papers. Papers will not be deleted.',
    );
    await waitFor(() => {
      expect(deleteProject).toHaveBeenCalledWith("Project Alpha");
    });
    // load() is called after delete, so fetchProjects is called again
    expect(fetchProjects).toHaveBeenCalledTimes(2);
    expect(onChanged).toHaveBeenCalledTimes(1);

    confirmSpy.mockRestore();
  });

  it("rename button shows input field, Enter saves", async () => {
    const user = userEvent.setup();
    const onChanged = vi.fn();
    vi.mocked(fetchProjects).mockResolvedValue(mockProjects);
    vi.mocked(renameProject).mockResolvedValue(undefined);

    render(<ManageProjectsDialog onClose={() => {}} onChanged={onChanged} />);

    await screen.findByText("Project Alpha");

    // Click rename button (✎)
    const renameButtons = screen.getAllByTitle("Rename project");
    await user.click(renameButtons[0]);

    // Input should appear with current name pre-filled
    const renameInput = screen.getByDisplayValue("Project Alpha");
    expect(renameInput).toBeInTheDocument();

    // Clear and type new name, then press Enter
    await user.clear(renameInput);
    await user.type(renameInput, "Project Alpha Renamed{Enter}");

    await waitFor(() => {
      expect(renameProject).toHaveBeenCalledWith(
        "Project Alpha",
        "Project Alpha Renamed",
      );
    });
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("rename Escape cancels editing", async () => {
    const user = userEvent.setup();
    vi.mocked(fetchProjects).mockResolvedValue(mockProjects);

    render(<ManageProjectsDialog onClose={() => {}} onChanged={() => {}} />);

    await screen.findByText("Project Alpha");

    // Click rename button
    const renameButtons = screen.getAllByTitle("Rename project");
    await user.click(renameButtons[0]);

    // Input should appear
    expect(screen.getByDisplayValue("Project Alpha")).toBeInTheDocument();

    // Press Escape
    await user.keyboard("{Escape}");

    // Input should be gone, original name displayed
    expect(screen.queryByDisplayValue("Project Alpha")).not.toBeInTheDocument();
    expect(screen.getByText("Project Alpha")).toBeInTheDocument();
  });

  it("filter input filters project list", async () => {
    vi.mocked(fetchProjects).mockResolvedValue(mockProjects);

    render(<ManageProjectsDialog onClose={() => {}} onChanged={() => {}} />);

    await screen.findByText("Project Alpha");

    // Type in filter — "Be" matches only "Project Beta", filtering out Alpha and Gamma
    const filterInput = screen.getByPlaceholderText("Filter projects...");
    await userEvent.setup().type(filterInput, "Be");

    await waitFor(() => {
      expect(screen.queryByText("Project Alpha")).not.toBeInTheDocument();
      expect(screen.getByText("Project Beta")).toBeInTheDocument();
      expect(screen.queryByText("Project Gamma")).not.toBeInTheDocument();
    });
  });

  it("error state shows retry button and error message", async () => {
    vi.mocked(fetchProjects).mockRejectedValue(new Error("Network error"));

    render(<ManageProjectsDialog onClose={() => {}} onChanged={() => {}} />);

    expect(
      await screen.findByText("Failed to load projects"),
    ).toBeInTheDocument();
    expect(screen.getByText("Retry")).toBeInTheDocument();
    expect(screen.getByText("Close")).toBeInTheDocument();
  });

  it("clicking overlay calls onClose", async () => {
    vi.mocked(fetchProjects).mockResolvedValue(mockProjects);
    const onClose = vi.fn();

    const { container } = render(
      <ManageProjectsDialog onClose={onClose} onChanged={() => {}} />,
    );

    await screen.findByText("Project Alpha");

    // Click the dialog overlay (outer wrapper)
    const overlay = container.querySelector(".dialog-overlay")!;
    await userEvent.setup().click(overlay);

    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
