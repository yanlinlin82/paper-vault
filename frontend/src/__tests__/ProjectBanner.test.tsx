import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import ProjectBanner from "../components/ProjectBanner";
import type { ProjectInfo } from "../types";

vi.mock("../api", () => ({
  fetchProjects: vi.fn(),
  fetchProjectIndexStats: vi.fn(),
  indexProject: vi.fn(),
}));

import { fetchProjects, fetchProjectIndexStats, indexProject } from "../api";

const mockProject: ProjectInfo = {
  name: "My Project",
  description: "A test project description",
  count: 10,
  created_at: "2024-01-01",
};

describe("ProjectBanner", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders the project name", async () => {
    vi.mocked(fetchProjects).mockResolvedValue([mockProject]);
    vi.mocked(fetchProjectIndexStats).mockResolvedValue({
      indexed: false,
      papers: 0,
      chunks: 0,
    });

    render(<ProjectBanner project="My Project" />);

    expect(await screen.findByText("My Project")).toBeInTheDocument();
  });

  it("shows description when available", async () => {
    vi.mocked(fetchProjects).mockResolvedValue([mockProject]);
    vi.mocked(fetchProjectIndexStats).mockResolvedValue({
      indexed: false,
      papers: 0,
      chunks: 0,
    });

    render(<ProjectBanner project="My Project" />);

    expect(
      await screen.findByText("A test project description"),
    ).toBeInTheDocument();
  });

  it('shows "Not indexed" when stats show indexed=false', async () => {
    vi.mocked(fetchProjects).mockResolvedValue([mockProject]);
    vi.mocked(fetchProjectIndexStats).mockResolvedValue({
      indexed: false,
      papers: 0,
      chunks: 0,
    });

    render(<ProjectBanner project="My Project" />);

    expect(await screen.findByText("Not indexed")).toBeInTheDocument();
  });

  it('shows "X papers, Y chunks" when indexed', async () => {
    vi.mocked(fetchProjects).mockResolvedValue([mockProject]);
    vi.mocked(fetchProjectIndexStats).mockResolvedValue({
      indexed: true,
      papers: 15,
      chunks: 42,
    });

    render(<ProjectBanner project="My Project" />);

    expect(
      await screen.findByText("15 papers, 42 chunks"),
    ).toBeInTheDocument();
  });

  it("clicking Index button calls indexProject and shows result message", async () => {
    const user = userEvent.setup();
    vi.mocked(fetchProjects).mockResolvedValue([mockProject]);
    vi.mocked(fetchProjectIndexStats).mockResolvedValue({
      indexed: false,
      papers: 0,
      chunks: 0,
    });
    vi.mocked(indexProject).mockResolvedValue({
      papers_indexed: 5,
      chunks_created: 20,
    });

    render(<ProjectBanner project="My Project" />);

    await screen.findByText("My Project");
    await user.click(screen.getByText("Index"));

    await waitFor(() => {
      expect(indexProject).toHaveBeenCalledWith("My Project");
    });

    expect(
      await screen.findByText("Indexed 5 papers, 20 chunks."),
    ).toBeInTheDocument();
  });

  it("index error shows 'Error: ...' message", async () => {
    const user = userEvent.setup();
    vi.mocked(fetchProjects).mockResolvedValue([mockProject]);
    vi.mocked(fetchProjectIndexStats).mockResolvedValue({
      indexed: false,
      papers: 0,
      chunks: 0,
    });
    vi.mocked(indexProject).mockRejectedValue(new Error("API failure"));

    render(<ProjectBanner project="My Project" />);

    await screen.findByText("My Project");
    await user.click(screen.getByText("Index"));

    expect(await screen.findByText("Error: API failure")).toBeInTheDocument();
  });

  it("projects fetch failure is silently caught (no crash)", async () => {
    vi.mocked(fetchProjects).mockRejectedValue(new Error("Network error"));
    vi.mocked(fetchProjectIndexStats).mockResolvedValue({
      indexed: false,
      papers: 0,
      chunks: 0,
    });

    // Should not throw — the component catches the error internally.
    expect(() =>
      render(<ProjectBanner project="My Project" />),
    ).not.toThrow();

    // The project name should still appear as a fallback (the prop value).
    expect(await screen.findByText("My Project")).toBeInTheDocument();
  });
});
