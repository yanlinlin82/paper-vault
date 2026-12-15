import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import RefreshButton from "../components/RefreshButton";

describe("RefreshButton", () => {
  it("renders an accessible Refresh button and calls onRefresh", async () => {
    const user = userEvent.setup();
    const onRefresh = vi.fn();
    render(<RefreshButton onRefresh={onRefresh} />);

    const button = screen.getByRole("button", { name: /refresh/i });
    expect(button).toBeInTheDocument();
    expect(button).toHaveAttribute("type", "button");

    await user.click(button);
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("shows a busy disabled state while refreshing", async () => {
    const user = userEvent.setup();
    const onRefresh = vi.fn();
    render(<RefreshButton onRefresh={onRefresh} refreshing />);

    const button = screen.getByRole("button", { name: /refresh/i });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("aria-busy", "true");

    await user.click(button);
    expect(onRefresh).not.toHaveBeenCalled();
  });
});
