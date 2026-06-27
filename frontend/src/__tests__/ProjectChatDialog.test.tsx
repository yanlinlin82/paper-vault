import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import ProjectChatDialog from "../components/ProjectChatDialog";

vi.mock("../api", () => ({
  fetchProjectIndexStats: vi.fn(),
  indexProject: vi.fn(),
  chatProject: vi.fn(),
}));

import { fetchProjectIndexStats, indexProject, chatProject } from "../api";

describe("ProjectChatDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(fetchProjectIndexStats).mockResolvedValue({
      chunks: 42,
      papers: 15,
      indexed: true,
    });
  });

  it("renders dialog with project name and header", async () => {
    render(<ProjectChatDialog project="TestProject" onClose={() => {}} />);

    expect(await screen.findByText(/Project: TestProject/)).toBeInTheDocument();
    expect(screen.getByText("Send")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("Ask a question about this project...")).toBeInTheDocument();
  });

  it("shows indexed stats when available", async () => {
    render(<ProjectChatDialog project="TestProject" onClose={() => {}} />);

    expect(await screen.findByText("15 papers indexed")).toBeInTheDocument();
  });

  it("shows Not indexed when indexed is false", async () => {
    vi.mocked(fetchProjectIndexStats).mockResolvedValue({
      chunks: 0,
      papers: 0,
      indexed: false,
    });

    render(<ProjectChatDialog project="TestProject" onClose={() => {}} />);

    expect(await screen.findByText("Not indexed")).toBeInTheDocument();
  });

  it("displays initial hint message", async () => {
    render(<ProjectChatDialog project="TestProject" onClose={() => {}} />);

    expect(
      await screen.findByText(/Ask a question about the papers in this project/),
    ).toBeInTheDocument();
  });

  it("disables Send when input is empty", async () => {
    render(<ProjectChatDialog project="TestProject" onClose={() => {}} />);

    await screen.findByText(/Project: TestProject/);
    expect(screen.getByText("Send")).toBeDisabled();
  });

  it("enables Send when input has text", async () => {
    const user = userEvent.setup();
    render(<ProjectChatDialog project="TestProject" onClose={() => {}} />);

    await screen.findByText(/Project: TestProject/);
    const input = screen.getByPlaceholderText("Ask a question about this project...");
    await user.type(input, "What is this about?");

    expect(screen.getByText("Send")).toBeEnabled();
  });

  it("sends a message and shows the response", async () => {
    vi.mocked(chatProject).mockResolvedValue("This project is about AI.");
    const user = userEvent.setup();

    render(<ProjectChatDialog project="TestProject" onClose={() => {}} />);

    await screen.findByText(/Project: TestProject/);
    const input = screen.getByPlaceholderText("Ask a question about this project...");
    await user.type(input, "What is this about?");
    await user.click(screen.getByText("Send"));

    // User message should appear
    expect(screen.getByText("What is this about?")).toBeInTheDocument();

    // Assistant response should appear
    await waitFor(() => {
      expect(screen.getByText("This project is about AI.")).toBeInTheDocument();
    });

    expect(chatProject).toHaveBeenCalledWith("TestProject", "What is this about?");
  });

  it("shows error message when chatProject fails", async () => {
    vi.mocked(chatProject).mockRejectedValue(new Error("API timeout"));
    const user = userEvent.setup();

    render(<ProjectChatDialog project="TestProject" onClose={() => {}} />);

    await screen.findByText(/Project: TestProject/);
    const input = screen.getByPlaceholderText("Ask a question about this project...");
    await user.type(input, "Hello?");
    await user.click(screen.getByText("Send"));

    await waitFor(() => {
      expect(screen.getByText("Error: API timeout")).toBeInTheDocument();
    });
  });

  it("shows Thinking... while loading", async () => {
    vi.mocked(chatProject).mockImplementation(
      () => new Promise(() => {}), // never resolves
    );
    const user = userEvent.setup();

    render(<ProjectChatDialog project="TestProject" onClose={() => {}} />);

    await screen.findByText(/Project: TestProject/);
    const input = screen.getByPlaceholderText("Ask a question about this project...");
    await user.type(input, "Hello?");
    await user.click(screen.getByText("Send"));

    expect(screen.getByText("Thinking...")).toBeInTheDocument();
  });

  it("clears input after sending", async () => {
    vi.mocked(chatProject).mockResolvedValue("Response");
    const user = userEvent.setup();

    render(<ProjectChatDialog project="TestProject" onClose={() => {}} />);

    await screen.findByText(/Project: TestProject/);
    const input = screen.getByPlaceholderText("Ask a question about this project...");
    await user.type(input, "Hello");
    await user.click(screen.getByText("Send"));

    await waitFor(() => {
      expect(input).toHaveValue("");
    });
  });

  it("calls indexProject when Index button is clicked", async () => {
    vi.mocked(indexProject).mockResolvedValue({
      papers_indexed: 15,
      chunks_created: 42,
    });
    const user = userEvent.setup();

    render(<ProjectChatDialog project="TestProject" onClose={() => {}} />);

    await screen.findByText(/Project: TestProject/);
    await user.click(screen.getByText("Index"));

    await waitFor(() => {
      expect(indexProject).toHaveBeenCalledWith("TestProject");
    });

    expect(
      screen.getByText("Indexed 15 papers, 42 chunks created."),
    ).toBeInTheDocument();
  });

  it("calls onClose when close button is clicked", async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();

    render(<ProjectChatDialog project="TestProject" onClose={onClose} />);

    await screen.findByText(/Project: TestProject/);
    // Find the close button (×)
    const closeBtn = screen.getByText("×");
    await user.click(closeBtn);

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("calls onClose on Escape key", async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();

    render(<ProjectChatDialog project="TestProject" onClose={onClose} />);

    await screen.findByText(/Project: TestProject/);
    const input = screen.getByPlaceholderText("Ask a question about this project...");
    await user.type(input, "{Escape}");

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("sends on Enter key", async () => {
    vi.mocked(chatProject).mockResolvedValue("Response");
    const user = userEvent.setup();

    render(<ProjectChatDialog project="TestProject" onClose={() => {}} />);

    await screen.findByText(/Project: TestProject/);
    const input = screen.getByPlaceholderText("Ask a question about this project...");
    await user.type(input, "My question{Enter}");

    await waitFor(() => {
      expect(chatProject).toHaveBeenCalledWith("TestProject", "My question");
    });
  });
});
