import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import PaperSidebar from "../components/PaperSidebar";
import Tabs from "../components/Tabs";

const appCssPath = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../App.css",
);

function readAppCss(): string {
  return readFileSync(appCssPath, "utf8");
}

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

type Geometry = { scrollWidth: number; clientWidth: number };

let geometry: Geometry = { scrollWidth: 200, clientWidth: 200 };

const originalScrollWidth = Object.getOwnPropertyDescriptor(
  Element.prototype,
  "scrollWidth",
);
const originalClientWidth = Object.getOwnPropertyDescriptor(
  Element.prototype,
  "clientWidth",
);

beforeEach(() => {
  geometry = { scrollWidth: 200, clientWidth: 200 };

  Object.defineProperty(Element.prototype, "scrollWidth", {
    configurable: true,
    get(this: Element) {
      if (this.classList?.contains("tabs-nav")) return geometry.scrollWidth;
      return originalScrollWidth?.get?.call(this) ?? 0;
    },
  });
  Object.defineProperty(Element.prototype, "clientWidth", {
    configurable: true,
    get(this: Element) {
      if (this.classList?.contains("tabs-nav")) return geometry.clientWidth;
      return originalClientWidth?.get?.call(this) ?? 0;
    },
  });
});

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

  if (originalScrollWidth) {
    Object.defineProperty(Element.prototype, "scrollWidth", originalScrollWidth);
  } else {
    delete (Element.prototype as unknown as Record<string, unknown>).scrollWidth;
  }
  if (originalClientWidth) {
    Object.defineProperty(Element.prototype, "clientWidth", originalClientWidth);
  } else {
    delete (Element.prototype as unknown as Record<string, unknown>).clientWidth;
  }
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

const sidebarTabs = [
  { id: "abstract", label: "Abstract", content: <div>Abstract content</div> },
  { id: "info", label: "Info", content: <div>Info content</div> },
  { id: "notes", label: "Notes", content: <div>Notes content</div> },
];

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
        {(navAction: ReactNode) => (
          <Tabs tabs={sidebarTabs} navActions={navAction} />
        )}
      </PaperSidebar>
    </div>
  );
}

describe("PaperSidebar", () => {
  it("wide sidebar renders hide toggle inside the tabs row with no header", () => {
    installMatchMedia(false);
    const { container } = render(<SidebarHarness />);

    expect(container.querySelector(".paper-tab-sidebar-header")).toBeNull();
    expect(container.querySelector(".paper-tab-sidebar")).toBeInTheDocument();

    const navWrap = container.querySelector(".tabs-nav-wrap") as HTMLElement;
    const toggle = screen.getByRole("button", { name: "Hide sidebar" });
    expect(toggle).toHaveClass("paper-sidebar-toggle");
    expect(toggle).toHaveAttribute("title", "Hide sidebar");
    expect(toggle.querySelector("svg")).toBeInTheDocument();
    expect(navWrap).toContainElement(toggle);
    expect(container.querySelector(".tabs-nav-actions")).toContainElement(
      toggle,
    );
  });

  it("narrow drawer renders hide toggle in tabs row and keeps dismiss and scroll controls", () => {
    installMatchMedia(true);
    geometry = { scrollWidth: 600, clientWidth: 200 };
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

    expect(container.querySelector(".paper-tab-sidebar-header")).toBeNull();
    const navWrap = container.querySelector(".tabs-nav-wrap") as HTMLElement;
    const toggle = screen.getByRole("button", { name: "Hide sidebar" });
    expect(navWrap).toContainElement(toggle);
    expect(container.querySelector(".tabs-nav-actions")).toContainElement(
      toggle,
    );

    const rightScroll = screen.getByRole("button", {
      name: "Scroll tabs right",
    });
    expect(rightScroll).toBeInTheDocument();
    expect(
      rightScroll.compareDocumentPosition(toggle) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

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

    // Toggle button dismisses the drawer.
    fireEvent.click(screen.getByRole("button", { name: "Show sidebar" }));
    expect(
      container.querySelector(".paper-tab-sidebar--drawer"),
    ).toBeInTheDocument();
    expect(container.querySelector(".paper-tab-sidebar-header")).toBeNull();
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

  it("css removes header strip, keeps toggle focus styles, and docks nav actions without overlay", () => {
    const css = readAppCss();

    expect(css).not.toMatch(/\.paper-tab-sidebar-header\s*\{/);

    const navActionsRule = css.match(/\.tabs-nav-actions\s*\{([^}]*)\}/)?.[1];
    expect(navActionsRule).toBeDefined();
    expect(navActionsRule).toMatch(/display:\s*flex/);
    expect(navActionsRule).toMatch(/align-items:\s*center/);
    expect(navActionsRule).toMatch(/flex-shrink:\s*0/);
    expect(navActionsRule).toMatch(/padding:\s*0\s+\d+px/);
    expect(navActionsRule).toMatch(/background:\s*var\(--bg-secondary\)/);
    expect(navActionsRule).toMatch(
      /border-bottom:\s*1px\s+solid\s+var\(--border-color\)/,
    );
    expect(navActionsRule).not.toMatch(/position:\s*absolute/);

    const focusRule = css.match(
      /\.paper-sidebar-toggle:focus-visible[^{]*\{([^}]*)\}/,
    )?.[1];
    expect(focusRule).toBeDefined();
    expect(focusRule).toMatch(/outline:/);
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
    const { container } = render(
      <PaperSidebar>
        {(navAction) => <Tabs tabs={sidebarTabs} navActions={navAction} />}
      </PaperSidebar>,
    );
    expect(container.querySelector(".paper-tab-sidebar")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Hide sidebar" }));
    fireEvent.doubleClick(container.querySelector(".resize-handle")!);
    fireEvent.mouseDown(
      container.querySelector(".resize-handle") as HTMLElement,
      { clientX: 10 },
    );
    fireEvent.mouseUp(document);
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
