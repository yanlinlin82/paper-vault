import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import FilterChip from "../components/FilterChip";

describe("FilterChip", () => {
  it("renders the label text", () => {
    render(<FilterChip label="deep learning" onRemove={() => {}} />);
    expect(screen.getByText("deep learning")).toBeInTheDocument();
  });

  it("shows remove button with proper title", () => {
    render(<FilterChip label="CRISPR" onRemove={() => {}} />);
    const btn = screen.getByRole("button");
    expect(btn).toHaveAttribute("title", "Remove filter: CRISPR");
  });

  it("clicking remove button calls onRemove", async () => {
    const onRemove = vi.fn();
    const user = userEvent.setup();
    render(<FilterChip label="test" onRemove={onRemove} />);
    await user.click(screen.getByRole("button"));
    expect(onRemove).toHaveBeenCalledTimes(1);
  });
});
