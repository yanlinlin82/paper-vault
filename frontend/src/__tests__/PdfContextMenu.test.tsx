import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import PdfContextMenu, { type PdfMenuItem } from "../components/PdfContextMenu";

function makeItems(overrides: Partial<PdfMenuItem>[] = []): PdfMenuItem[] {
  return [
    { key: "open", label: "Open Link", onClick: vi.fn(), ...overrides[0] },
    { key: "copy", label: "Copy Link Address", onClick: vi.fn(), ...overrides[1] },
  ];
}

describe("PdfContextMenu", () => {
  it("renders one menu item per action", () => {
    render(
      <PdfContextMenu x={100} y={100} items={makeItems()} onClose={vi.fn()} />,
    );

    expect(screen.getAllByRole("menuitem")).toHaveLength(2);
    expect(screen.getByText("Open Link")).toBeInTheDocument();
    expect(screen.getByText("Copy Link Address")).toBeInTheDocument();
  });

  it("runs the action and closes the menu when an item is clicked", async () => {
    const user = userEvent.setup();
    const items = makeItems();
    const onClose = vi.fn();
    render(<PdfContextMenu x={100} y={100} items={items} onClose={onClose} />);

    await user.click(screen.getByText("Open Link"));

    expect(items[0].onClick).toHaveBeenCalledTimes(1);
    expect(items[1].onClick).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes when the backdrop is clicked", () => {
    const onClose = vi.fn();
    const { container } = render(
      <PdfContextMenu x={100} y={100} items={makeItems()} onClose={onClose} />,
    );

    fireEvent.click(container.querySelector(".pdf-context-menu-overlay")!);

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("keeps the menu inside the viewport", () => {
    const { container } = render(
      <PdfContextMenu
        x={window.innerWidth + 500}
        y={window.innerHeight + 500}
        items={makeItems()}
        onClose={vi.fn()}
      />,
    );

    const menu = container.querySelector(".pdf-context-menu") as HTMLElement;
    const left = parseInt(menu.style.left, 10);
    const top = parseInt(menu.style.top, 10);

    expect(left).toBeGreaterThanOrEqual(0);
    expect(left).toBeLessThanOrEqual(window.innerWidth);
    expect(top).toBeGreaterThanOrEqual(0);
    expect(top).toBeLessThanOrEqual(window.innerHeight);
  });
});
