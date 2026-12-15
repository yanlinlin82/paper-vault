import { useState } from "react";
import { afterEach, describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import PaperSidebar from "../components/PaperSidebar";

const originalMatchMedia = window.matchMedia;

function installMatchMedia(matches: boolean) {
  const mediaQuery = {
    matches,
    media: "(max-width: 899px)",
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(() => true),
  } as unknown as MediaQueryList;
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: vi.fn(() => mediaQuery),
  });
  return mediaQuery;
}

afterEach(() => {
  if (originalMatchMedia) {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    });
  } else {
    Reflect.deleteProperty(window, "matchMedia");
  }
});

function SidebarHarness({
  initialOpen = true,
  width = 380,
  onResize,
}: {
  initialOpen?: boolean;
  width?: number;
  onResize?: (delta: number) => void;
}) {
  const [open, setOpen] = useState(initialOpen);
  return (
    <div className="paper-tab-body">
      <div className="paper-tab-left">main content</div>
      <PaperSidebar
        open={open}
        width={width}
        onResize={onResize}
        onOpen={() => setOpen(true)}
        onClose={() => setOpen(false)}
        onToggle={() => setOpen((value) => !value)}
      >
        <div className="sidebar-content">sidebar content</div>
      </PaperSidebar>
    </div>
  );
}

describe("PaperSidebar", () => {
  it("open sidebar shows a labelled toggle button that closes it", () => {
    const { container } = render(<SidebarHarness />);

    const hideButton = screen.getByRole("button", { name: "Hide sidebar" });
    expect(hideButton).toHaveAttribute("title", "Hide sidebar");
    expect(hideButton.querySelector("svg")).toBeInTheDocument();
    expect(container.querySelector(".paper-tab-sidebar")).toBeInTheDocument();

    fireEvent.click(hideButton);

    expect(container.querySelector(".paper-tab-sidebar")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Show sidebar" }),
    ).toBeInTheDocument();
  });

  it("closed sidebar reclaims space, omits handle/border, and shows reopen button", () => {
    const { container } = render(<SidebarHarness initialOpen={false} />);

    expect(container.querySelector(".paper-tab-sidebar")).toBeNull();
    expect(container.querySelector(".resize-handle")).toBeNull();
    expect(container.querySelector(".paper-tab-left")).toHaveTextContent(
      "main content",
    );

    const reopenButton = screen.getByRole("button", { name: "Show sidebar" });
    expect(reopenButton).toHaveAttribute("title", "Show sidebar");
    expect(reopenButton.querySelector("svg")).toBeInTheDocument();

    fireEvent.click(reopenButton);

    const sidebar = container.querySelector(
      ".paper-tab-sidebar",
    ) as HTMLElement;
    expect(sidebar).toBeInTheDocument();
    expect(sidebar.style.width).toBe("380px");
    expect(container.querySelector(".resize-handle")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Hide sidebar" }),
    ).toBeInTheDocument();
  });

  it("restores the remembered width when reopened", () => {
    const { container } = render(
      <SidebarHarness initialOpen={false} width={460} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Show sidebar" }));

    const sidebar = container.querySelector(
      ".paper-tab-sidebar",
    ) as HTMLElement;
    expect(sidebar.style.width).toBe("460px");
  });

  it("keeps drag-resize and double-click handle behavior", () => {
    const onResize = vi.fn();
    const onToggle = vi.fn();
    const { container } = render(
      <PaperSidebar open width={380} onResize={onResize} onToggle={onToggle}>
        <div>sidebar content</div>
      </PaperSidebar>,
    );
    const handle = container.querySelector(".resize-handle") as HTMLElement;
    expect(handle).toBeInTheDocument();

    fireEvent.mouseDown(handle, { clientX: 100 });
    fireEvent.mouseMove(document, { clientX: 130 });
    fireEvent.mouseUp(document);
    expect(onResize).toHaveBeenCalledWith(30);

    fireEvent.doubleClick(handle);
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it("renders safely without any callbacks", () => {
    const { container } = render(<PaperSidebar />);
    expect(container.querySelector(".paper-tab-sidebar")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Hide sidebar" }));
    fireEvent.doubleClick(container.querySelector(".resize-handle")!);
    fireEvent.mouseDown(
      container.querySelector(".resize-handle") as HTMLElement,
      { clientX: 10 },
    );
    fireEvent.mouseUp(document);
  });

  it("narrow viewport renders sidebar as overlay drawer with dismiss controls", () => {
    installMatchMedia(true);
    const { container } = render(<SidebarHarness />);

    expect(container.querySelector(".resize-handle")).toBeNull();
    expect(container.querySelector(".paper-tab-left")).toHaveTextContent(
      "main content",
    );
    const sidebar = container.querySelector(
      ".paper-tab-sidebar",
    ) as HTMLElement;
    expect(sidebar).toHaveClass("paper-tab-sidebar--drawer");
    expect(sidebar).toHaveAttribute("data-layout", "drawer");
    expect(sidebar.style.width).toBe("380px");
    expect(sidebar.style.maxWidth).toBe("100%");

    const backdrop = container.querySelector(
      ".paper-sidebar-backdrop",
    ) as HTMLElement;
    expect(backdrop).toBeInTheDocument();
    expect(backdrop.tagName).toBe("BUTTON");

    // Backdrop click dismisses the drawer.
    fireEvent.click(backdrop);
    expect(container.querySelector(".paper-tab-sidebar")).toBeNull();
    expect(container.querySelector(".paper-sidebar-backdrop")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Show sidebar" }),
    ).toBeInTheDocument();

    // Header close button dismisses the drawer.
    fireEvent.click(screen.getByRole("button", { name: "Show sidebar" }));
    expect(
      container.querySelector(".paper-tab-sidebar--drawer"),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Hide sidebar" }));
    expect(container.querySelector(".paper-tab-sidebar")).toBeNull();

    // Escape dismisses the drawer.
    fireEvent.click(screen.getByRole("button", { name: "Show sidebar" }));
    expect(
      container.querySelector(".paper-tab-sidebar--drawer"),
    ).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(container.querySelector(".paper-tab-sidebar")).toBeNull();
    expect(container.querySelector(".paper-sidebar-backdrop")).toBeNull();
  });

  it("ignores Escape from inputs in the narrow drawer", () => {
    installMatchMedia(true);
    const onClose = vi.fn();
    const { container } = render(
      <PaperSidebar open width={380} onClose={onClose}>
        <input aria-label="Sidebar input" />
      </PaperSidebar>,
    );

    fireEvent.keyDown(screen.getByLabelText("Sidebar input"), {
      key: "Escape",
    });
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(container.querySelector(".resize-handle")).toBeNull();
  });

  it("does not handle Escape for the wide docked sidebar", () => {
    installMatchMedia(false);
    const onClose = vi.fn();
    render(<PaperSidebar open width={380} onClose={onClose} />);

    fireEvent.keyDown(window, { key: "Escape" });

    expect(onClose).not.toHaveBeenCalled();
  });

  it("toggle, width restore, and narrow modes are covered by frontend tests", () => {
    installMatchMedia(true);
    const { container } = render(
      <SidebarHarness initialOpen={false} width={460} />,
    );

    expect(container.querySelector(".paper-tab-sidebar")).toBeNull();
    expect(container.querySelector(".paper-sidebar-backdrop")).toBeNull();
    const reopen = screen.getByRole("button", { name: "Show sidebar" });
    expect(reopen).toBeInTheDocument();

    fireEvent.click(reopen);
    const firstOpen = container.querySelector(
      ".paper-tab-sidebar",
    ) as HTMLElement;
    expect(firstOpen).toHaveClass("paper-tab-sidebar--drawer");
    expect(firstOpen.style.width).toBe("460px");
    expect(container.querySelector(".resize-handle")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Hide sidebar" }));
    expect(container.querySelector(".paper-tab-sidebar")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Show sidebar" }));
    const reopened = container.querySelector(
      ".paper-tab-sidebar",
    ) as HTMLElement;
    expect(reopened).toHaveClass("paper-tab-sidebar--drawer");
    expect(reopened.style.width).toBe("460px");
  });
});
