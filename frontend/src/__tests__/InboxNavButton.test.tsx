import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import InboxNavButton from "../components/InboxNavButton";

describe("InboxNavButton", () => {
  it("renders the inbox entry with unread badge and active state", () => {
    render(
      <InboxNavButton active unreadCount={7} onClick={vi.fn()} />,
    );

    const button = screen.getByRole("button", { name: "Inbox" });
    expect(button).toBeInTheDocument();
    expect(button).toHaveAttribute("aria-current", "page");
    expect(button).toHaveAttribute("title", "Inbox");

    const badge = screen.getByText("7");
    expect(badge).toBeInTheDocument();
    expect(badge).toHaveClass("app-tab-badge");
    expect(badge).toHaveAttribute("aria-label", "7 unread");

    const shell = button.closest(".app-tab-wrap");
    expect(shell).toHaveClass("app-tab-inbox");
    expect(shell).toHaveClass("active");
  });

  it("hides the unread badge when zero and calls onClick", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();

    render(<InboxNavButton active={false} unreadCount={0} onClick={onClick} />);

    const button = screen.getByRole("button", { name: "Inbox" });
    expect(button).not.toHaveAttribute("aria-current");
    expect(button.querySelector(".app-tab-badge")).toBeNull();
    expect(screen.queryByLabelText(/unread/)).not.toBeInTheDocument();

    await user.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
