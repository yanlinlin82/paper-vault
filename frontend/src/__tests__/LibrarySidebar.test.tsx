import type { ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import LibrarySidebar from "../components/LibrarySidebar";
import Sidebar from "../components/Sidebar";

vi.mock("../components/Sidebar", () => ({
  default: (props: {
    style?: React.CSSProperties;
    onViewChange?: (view: "library" | "trash") => void;
  }) => (
    <aside
      className="sidebar"
      data-testid="library-sidebar"
      style={props.style}
    >
      <button
        type="button"
        className="sidebar-item"
        onClick={() => props.onViewChange?.("trash")}
      >
        Trash
      </button>
    </aside>
  ),
}));

type SidebarProps = ComponentProps<typeof Sidebar>;

function makeSidebarProps(
  onViewChange = vi.fn(),
): SidebarProps {
  return {
    stats: null,
    view: "library",
    trashCount: 0,
    filterYear: null,
    filterType: null,
    filterLabel: [],
    filterPreset: null,
    onFilterYear: vi.fn(),
    onFilterType: vi.fn(),
    onFilterLabel: vi.fn(),
    onFilterPreset: vi.fn(),
    onViewChange,
    onManageLabels: vi.fn(),
    onCreateLabel: vi.fn(),
  } as unknown as SidebarProps;
}

function setViewportWidth(width: number) {
  Object.defineProperty(window, "innerWidth", {
    value: width,
    writable: true,
    configurable: true,
  });
  act(() => {
    window.dispatchEvent(new Event("resize"));
  });
}

afterEach(() => {
  cleanup();
});

describe("LibrarySidebar", () => {
  it("docks the sidebar with a resize handle in a wide window", () => {
    setViewportWidth(1440);
    const onResize = vi.fn();

    render(
      <LibrarySidebar
        sidebarProps={makeSidebarProps()}
        width={220}
        onResize={onResize}
      />,
    );

    const sidebar = screen.getByTestId("library-sidebar");
    expect(sidebar).toBeInTheDocument();
    expect(sidebar.style.width).toBe("220px");
    expect(document.querySelector(".resize-handle")).not.toBeNull();
    expect(screen.queryByLabelText("Show sidebar")).not.toBeInTheDocument();
  });

  it("omits the resize handle when resizing is not offered", () => {
    setViewportWidth(1440);

    render(
      <LibrarySidebar sidebarProps={makeSidebarProps()} width={220} />,
    );

    expect(screen.getByTestId("library-sidebar")).toBeInTheDocument();
    expect(document.querySelector(".resize-handle")).toBeNull();
  });

  it("hides the sidebar behind a reopen button in a narrow window", () => {
    setViewportWidth(800);

    render(
      <LibrarySidebar sidebarProps={makeSidebarProps()} width={220} />,
    );

    expect(screen.queryByTestId("library-sidebar")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Show sidebar")).toBeInTheDocument();
  });

  it("opens the sidebar as an overlay drawer and closes it from the backdrop", () => {
    setViewportWidth(800);

    render(
      <LibrarySidebar sidebarProps={makeSidebarProps()} width={220} />,
    );

    fireEvent.click(screen.getByLabelText("Show sidebar"));

    const sidebar = screen.getByTestId("library-sidebar");
    expect(sidebar).toBeInTheDocument();
    expect(
      sidebar.closest(".library-sidebar-drawer"),
    ).not.toBeNull();

    fireEvent.click(screen.getByLabelText("Dismiss sidebar"));
    expect(screen.queryByTestId("library-sidebar")).not.toBeInTheDocument();
  });

  it("closes the drawer on Escape and after choosing a sidebar item", () => {
    setViewportWidth(800);

    render(
      <LibrarySidebar sidebarProps={makeSidebarProps()} width={220} />,
    );

    fireEvent.click(screen.getByLabelText("Show sidebar"));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("library-sidebar")).not.toBeInTheDocument();

    fireEvent.click(screen.getByLabelText("Show sidebar"));
    fireEvent.click(screen.getByText("Trash"));
    expect(screen.queryByTestId("library-sidebar")).not.toBeInTheDocument();
  });

  it("docks the sidebar again when the window widens", () => {
    setViewportWidth(800);

    render(
      <LibrarySidebar sidebarProps={makeSidebarProps()} width={220} />,
    );
    expect(screen.queryByTestId("library-sidebar")).not.toBeInTheDocument();

    setViewportWidth(1440);

    const sidebar = screen.getByTestId("library-sidebar");
    expect(sidebar).toBeInTheDocument();
    expect(sidebar.style.width).toBe("220px");
    expect(screen.queryByLabelText("Show sidebar")).not.toBeInTheDocument();
  });

  it("hides the docked sidebar when the window narrows", () => {
    setViewportWidth(1440);

    render(
      <LibrarySidebar sidebarProps={makeSidebarProps()} width={220} />,
    );
    expect(screen.getByTestId("library-sidebar")).toBeInTheDocument();

    setViewportWidth(800);

    expect(screen.queryByTestId("library-sidebar")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Show sidebar")).toBeInTheDocument();
  });

  it("forwards the sidebar props in docked and drawer modes", () => {
    const onViewChange = vi.fn();
    setViewportWidth(1440);
    const { unmount } = render(
      <LibrarySidebar sidebarProps={makeSidebarProps(onViewChange)} width={220} />,
    );

    fireEvent.click(screen.getByText("Trash"));
    expect(onViewChange).toHaveBeenCalledWith("trash");
    unmount();

    onViewChange.mockClear();
    setViewportWidth(800);
    render(
      <LibrarySidebar sidebarProps={makeSidebarProps(onViewChange)} width={220} />,
    );

    fireEvent.click(screen.getByLabelText("Show sidebar"));
    fireEvent.click(screen.getByText("Trash"));
    expect(onViewChange).toHaveBeenCalledWith("trash");
  });
});
