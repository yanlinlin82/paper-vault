import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import CreateProjectDialog from "../components/CreateProjectDialog";

vi.mock("../api", () => ({
  createProject: vi.fn(),
}));

import { createProject } from "../api";

describe("CreateProjectDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders dialog title "Create Project" and form fields', () => {
    render(<CreateProjectDialog onClose={() => {}} onCreated={() => {}} />);

    expect(screen.getByText("Create Project")).toBeInTheDocument();
    expect(
      screen.getByPlaceholderText("e.g. deep-learning-survey"),
    ).toBeInTheDocument();
    expect(
      screen.getByPlaceholderText(
        "Brief description of this research project...",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("Cancel")).toBeInTheDocument();
    expect(screen.getByText("Create")).toBeInTheDocument();
  });

  it("name input updates on typing", async () => {
    const user = userEvent.setup();

    render(<CreateProjectDialog onClose={() => {}} onCreated={() => {}} />);

    const input = screen.getByPlaceholderText("e.g. deep-learning-survey");
    await user.type(input, "my-project");

    expect(input).toHaveValue("my-project");
  });

  it("Create button is disabled when name is empty", () => {
    render(<CreateProjectDialog onClose={() => {}} onCreated={() => {}} />);

    expect(screen.getByText("Create")).toBeDisabled();
  });

  it("Enter key triggers handleCreate", async () => {
    const user = userEvent.setup();
    vi.mocked(createProject).mockResolvedValue(undefined);

    render(<CreateProjectDialog onClose={() => {}} onCreated={() => {}} />);

    const input = screen.getByPlaceholderText("e.g. deep-learning-survey");
    await user.type(input, "my-project");
    await user.keyboard("{Enter}");

    await waitFor(() => {
      expect(createProject).toHaveBeenCalledWith("my-project", "");
    });
  });

  it("Escape key triggers onClose", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    render(<CreateProjectDialog onClose={onClose} onCreated={() => {}} />);

    const input = screen.getByPlaceholderText("e.g. deep-learning-survey");
    await user.type(input, "{Escape}");

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("successful submission calls createProject then onCreated and onClose", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onCreated = vi.fn();
    vi.mocked(createProject).mockResolvedValue(undefined);

    render(
      <CreateProjectDialog onClose={onClose} onCreated={onCreated} />,
    );

    const input = screen.getByPlaceholderText("e.g. deep-learning-survey");
    await user.type(input, "test-project");
    await user.click(screen.getByText("Create"));

    await waitFor(() => {
      expect(createProject).toHaveBeenCalledWith("test-project", "");
    });
    expect(onCreated).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("API error shows error message in dialog", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onCreated = vi.fn();
    vi.mocked(createProject).mockRejectedValue(
      new Error("Project already exists"),
    );

    render(
      <CreateProjectDialog onClose={onClose} onCreated={onCreated} />,
    );

    const input = screen.getByPlaceholderText("e.g. deep-learning-survey");
    await user.type(input, "duplicate");
    await user.click(screen.getByText("Create"));

    expect(
      await screen.findByText("Project already exists"),
    ).toBeInTheDocument();
    expect(onCreated).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('shows "Creating..." when saving', async () => {
    const user = userEvent.setup();
    // Keep the promise pending so "Creating..." stays visible
    vi.mocked(createProject).mockImplementationOnce(
      () => new Promise(() => {}),
    );

    render(<CreateProjectDialog onClose={() => {}} onCreated={() => {}} />);

    const input = screen.getByPlaceholderText("e.g. deep-learning-survey");
    await user.type(input, "in-flight");
    await user.click(screen.getByText("Create"));

    expect(screen.getByText("Creating...")).toBeInTheDocument();
    expect(screen.getByText("Creating...")).toBeDisabled();
  });
});
