import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import TabContextMenu from "../components/TabContextMenu";

function makeProps(overrides: Partial<Parameters<typeof TabContextMenu>[0]> = {}) {
  return {
    x: 100,
    y: 100,
    isHome: false,
    isLastTab: false,
    onCloseTab: vi.fn(),
    onCloseOthers: vi.fn(),
    onCloseToRight: vi.fn(),
    onCloseAll: vi.fn(),
    onLocateInLibrary: vi.fn(),
    onOpenDirectory: vi.fn(),
    ...overrides,
  };
}

describe("TabContextMenu", () => {
  it("renders all actions for a paper tab", () => {
    render(<TabContextMenu {...makeProps()} />);
    expect(screen.getByText("Close Tab")).toBeInTheDocument();
    expect(screen.getByText("Close Others")).toBeInTheDocument();
    expect(screen.getByText("Close to the Right")).toBeInTheDocument();
    expect(screen.getByText("Close All")).toBeInTheDocument();
    expect(screen.getByText("Locate in Library")).toBeInTheDocument();
    expect(screen.getByText("Open Directory")).toBeInTheDocument();
  });

  it("omits Close Tab, Locate in Library and Open Directory for the home tab", () => {
    render(<TabContextMenu {...makeProps({ isHome: true })} />);
    expect(screen.queryByText("Close Tab")).not.toBeInTheDocument();
    expect(screen.queryByText("Locate in Library")).not.toBeInTheDocument();
    expect(screen.queryByText("Open Directory")).not.toBeInTheDocument();
    expect(screen.getByText("Close All")).toBeInTheDocument();
  });

  it("disables Close to the Right for the last tab", () => {
    render(<TabContextMenu {...makeProps({ isLastTab: true })} />);
    const item = screen.getByText("Close to the Right").closest("div");
    expect(item?.className).toContain("context-menu-item-disabled");
  });

  it("calls onCloseTab when Close Tab is clicked", async () => {
    const user = userEvent.setup();
    const props = makeProps();
    render(<TabContextMenu {...props} />);
    await user.click(screen.getByText("Close Tab"));
    expect(props.onCloseTab).toHaveBeenCalledTimes(1);
  });

  it("calls onCloseOthers when Close Others is clicked", async () => {
    const user = userEvent.setup();
    const props = makeProps();
    render(<TabContextMenu {...props} />);
    await user.click(screen.getByText("Close Others"));
    expect(props.onCloseOthers).toHaveBeenCalledTimes(1);
  });

  it("calls onCloseToRight when Close to the Right is clicked", async () => {
    const user = userEvent.setup();
    const props = makeProps();
    render(<TabContextMenu {...props} />);
    await user.click(screen.getByText("Close to the Right"));
    expect(props.onCloseToRight).toHaveBeenCalledTimes(1);
  });

  it("does not call onCloseToRight when the tab is the last one", async () => {
    const user = userEvent.setup();
    const props = makeProps({ isLastTab: true });
    render(<TabContextMenu {...props} />);
    await user.click(screen.getByText("Close to the Right"));
    expect(props.onCloseToRight).not.toHaveBeenCalled();
  });

  it("calls onCloseAll when Close All is clicked", async () => {
    const user = userEvent.setup();
    const props = makeProps();
    render(<TabContextMenu {...props} />);
    await user.click(screen.getByText("Close All"));
    expect(props.onCloseAll).toHaveBeenCalledTimes(1);
  });

  it("calls onLocateInLibrary when Locate in Library is clicked", async () => {
    const user = userEvent.setup();
    const props = makeProps();
    render(<TabContextMenu {...props} />);
    await user.click(screen.getByText("Locate in Library"));
    expect(props.onLocateInLibrary).toHaveBeenCalledTimes(1);
  });

  it("calls onOpenDirectory when Open Directory is clicked", async () => {
    const user = userEvent.setup();
    const props = makeProps();
    render(<TabContextMenu {...props} />);
    await user.click(screen.getByText("Open Directory"));
    expect(props.onOpenDirectory).toHaveBeenCalledTimes(1);
  });
});
