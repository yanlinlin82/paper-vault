import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { useState } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import Tabs from "../components/Tabs";

const appCssPath = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../App.css",
);

function readAppCss(): string {
  return readFileSync(appCssPath, "utf8");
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

function makeTabs(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    id: `tab-${i}`,
    label: `Tab ${i}`,
    content: <div>Content {i}</div>,
  }));
}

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

describe("Tabs horizontal overflow", () => {
  it("hides the native horizontal scrollbar and styles edge fades on the scrollable tab strip", () => {
    const css = readAppCss();

    const scrollableRule = css.match(
      /\.tabs-nav--scrollable\s*\{([^}]*)\}/,
    )?.[1];
    expect(scrollableRule).toBeDefined();
    expect(scrollableRule).toMatch(/overflow-x:\s*auto/);
    expect(scrollableRule).toMatch(/scrollbar-width:\s*none/);
    expect(scrollableRule).not.toMatch(/scrollbar-width:\s*thin/);

    const webkitRule = css.match(
      /\.tabs-nav--scrollable::-webkit-scrollbar\s*\{([^}]*)\}/,
    )?.[1];
    expect(webkitRule).toBeDefined();
    expect(webkitRule).toMatch(/display:\s*none/);

    const fadeBaseRule = css.match(
      /\.tabs-nav-viewport::before,\s*\.tabs-nav-viewport::after\s*\{([^}]*)\}/,
    )?.[1];
    expect(fadeBaseRule).toBeDefined();
    expect(fadeBaseRule).toMatch(/pointer-events:\s*none/);

    const fadeLeftRule = css.match(
      /\.tabs-nav-viewport--fade-left::before\s*\{([^}]*)\}/,
    )?.[1];
    expect(fadeLeftRule).toBeDefined();
    expect(fadeLeftRule).toMatch(/opacity:\s*1/);

    const fadeRightRule = css.match(
      /\.tabs-nav-viewport--fade-right::after\s*\{([^}]*)\}/,
    )?.[1];
    expect(fadeRightRule).toBeDefined();
    expect(fadeRightRule).toMatch(/opacity:\s*1/);
  });

  it("shows edge fades only toward directions with off-screen tabs", () => {
    geometry = { scrollWidth: 600, clientWidth: 200 };
    const { container } = render(<Tabs tabs={makeTabs(8)} />);

    const nav = container.querySelector(".tabs-nav") as HTMLElement;
    const viewport = container.querySelector(
      ".tabs-nav-viewport",
    ) as HTMLElement;
    expect(viewport).not.toBeNull();

    // Initial position: content is off-screen only to the right.
    expect(viewport).toHaveClass("tabs-nav-viewport--fade-right");
    expect(viewport).not.toHaveClass("tabs-nav-viewport--fade-left");
    expect(nav).toHaveClass("tabs-nav--scrollable");
    expect(
      screen.getByRole("button", { name: "Scroll tabs left" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Scroll tabs right" }),
    ).toBeEnabled();

    // Middle position: content is off-screen on both sides.
    act(() => {
      nav.scrollLeft = 200;
      nav.dispatchEvent(new Event("scroll"));
    });
    expect(viewport).toHaveClass("tabs-nav-viewport--fade-left");
    expect(viewport).toHaveClass("tabs-nav-viewport--fade-right");
    expect(nav).toHaveClass("tabs-nav--scrollable");
    expect(
      screen.getByRole("button", { name: "Scroll tabs left" }),
    ).toBeEnabled();
    expect(
      screen.getByRole("button", { name: "Scroll tabs right" }),
    ).toBeEnabled();

    // Far right: content is off-screen only to the left.
    act(() => {
      nav.scrollLeft = 400;
      nav.dispatchEvent(new Event("scroll"));
    });
    expect(viewport).toHaveClass("tabs-nav-viewport--fade-left");
    expect(viewport).not.toHaveClass("tabs-nav-viewport--fade-right");
    expect(nav).toHaveClass("tabs-nav--scrollable");
    expect(
      screen.getByRole("button", { name: "Scroll tabs left" }),
    ).toBeEnabled();
    expect(
      screen.getByRole("button", { name: "Scroll tabs right" }),
    ).toBeDisabled();
  });

  it("shows scroll controls and scrolls horizontally when the tab strip overflows", async () => {
    geometry = { scrollWidth: 600, clientWidth: 200 };
    const user = userEvent.setup();
    const { container } = render(<Tabs tabs={makeTabs(8)} />);

    const nav = container.querySelector(".tabs-nav") as HTMLElement;
    expect(nav).toHaveClass("tabs-nav--scrollable");

    const leftBtn = screen.getByRole("button", { name: "Scroll tabs left" });
    const rightBtn = screen.getByRole("button", { name: "Scroll tabs right" });

    expect(leftBtn).toHaveAttribute("title", "Scroll tabs left");
    expect(rightBtn).toHaveAttribute("title", "Scroll tabs right");
    expect(leftBtn).toBeDisabled();
    expect(rightBtn).toBeEnabled();

    await user.click(rightBtn);
    expect(nav.scrollLeft).toBeGreaterThan(0);
    expect(leftBtn).toBeEnabled();

    while (!(rightBtn as HTMLButtonElement).disabled) {
      await user.click(rightBtn);
    }
    expect(rightBtn).toBeDisabled();
    expect(nav.scrollLeft).toBe(400);
  });

  it("converts vertical wheel to horizontal scroll only while overflowing", () => {
    geometry = { scrollWidth: 600, clientWidth: 200 };
    const { container } = render(<Tabs tabs={makeTabs(8)} />);
    const nav = container.querySelector(".tabs-nav") as HTMLElement;

    const overflowingWheel = new WheelEvent("wheel", {
      deltaY: 50,
      bubbles: true,
      cancelable: true,
    });
    nav.dispatchEvent(overflowingWheel);
    expect(overflowingWheel.defaultPrevented).toBe(true);
    expect(nav.scrollLeft).toBeGreaterThan(0);

    nav.scrollLeft = 0;
    geometry = { scrollWidth: 200, clientWidth: 200 };
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });

    const fittingWheel = new WheelEvent("wheel", {
      deltaY: 50,
      bubbles: true,
      cancelable: true,
    });
    nav.dispatchEvent(fittingWheel);
    expect(fittingWheel.defaultPrevented).toBe(false);
    expect(nav.scrollLeft).toBe(0);
  });

  it("scrolls the active tab into view on selection and restore", async () => {
    geometry = { scrollWidth: 600, clientWidth: 200 };
    const scrollSpy = Element.prototype.scrollIntoView as unknown as ReturnType<
      typeof vi.fn
    >;
    const tabs = [
      { id: "abstract", label: "Abstract", content: <div>Abstract</div> },
      { id: "bibtex", label: "BibTeX", content: <div>BibTeX</div> },
      { id: "references", label: "References", content: <div>Refs</div> },
    ];

    function ControlledTabs() {
      const [active, setActive] = useState("bibtex");
      return (
        <Tabs tabs={tabs} activeTab={active} onTabChange={setActive} />
      );
    }

    const user = userEvent.setup();
    render(<ControlledTabs />);

    const bibtexButton = screen.getByRole("button", { name: "BibTeX" });
    expect(scrollSpy).toHaveBeenCalled();
    expect(scrollSpy.mock.contexts.at(-1)).toBe(bibtexButton);
    expect(scrollSpy).toHaveBeenLastCalledWith({
      block: "nearest",
      inline: "nearest",
    });

    scrollSpy.mockClear();
    await user.click(screen.getByRole("button", { name: "Abstract" }));
    scrollSpy.mockClear();
    await user.click(bibtexButton);

    expect(scrollSpy).toHaveBeenCalled();
    expect(scrollSpy.mock.contexts.at(-1)).toBe(bibtexButton);
    expect(scrollSpy).toHaveBeenLastCalledWith({
      block: "nearest",
      inline: "nearest",
    });
  });

  it("selects every narrow-width tab by mouse and keyboard", async () => {
    geometry = { scrollWidth: 600, clientWidth: 200 };
    const scrollSpy = Element.prototype.scrollIntoView as unknown as ReturnType<
      typeof vi.fn
    >;
    const onTabChange = vi.fn();
    const tabs = makeTabs(8);

    function ControlledTabs() {
      const [active, setActive] = useState(tabs[0].id);
      return (
        <Tabs
          tabs={tabs}
          activeTab={active}
          onTabChange={(id) => {
            onTabChange(id);
            setActive(id);
          }}
        />
      );
    }

    const user = userEvent.setup();
    render(<ControlledTabs />);

    for (const tab of tabs) {
      const button = screen.getByRole("button", { name: tab.label });
      await user.click(button);
      expect(onTabChange).toHaveBeenLastCalledWith(tab.id);
      expect(button.closest(".tabs-tab-wrap")).toHaveClass("active");
    }

    for (let i = 0; i < tabs.length; i++) {
      const tab = tabs[i];
      const button = screen.getByRole("button", { name: tab.label });
      scrollSpy.mockClear();
      act(() => {
        button.focus();
      });
      expect(scrollSpy).toHaveBeenCalled();
      expect(scrollSpy.mock.contexts.at(-1)).toBe(button);
      if (i === 0) {
        await user.keyboard(" ");
      } else {
        await user.keyboard("{Enter}");
      }
      expect(onTabChange).toHaveBeenLastCalledWith(tab.id);
      expect(button.closest(".tabs-tab-wrap")).toHaveClass("active");
    }
  });

  it("keeps the single-row layout without scroll controls when tabs fit", async () => {
    geometry = { scrollWidth: 200, clientWidth: 200 };
    const scrollSpy = Element.prototype.scrollIntoView as unknown as ReturnType<
      typeof vi.fn
    >;
    const onTabChange = vi.fn();
    const user = userEvent.setup();
    const tabs = makeTabs(4);

    function ControlledTabs() {
      const [active, setActive] = useState(tabs[0].id);
      return (
        <Tabs
          tabs={tabs}
          activeTab={active}
          onTabChange={(id) => {
            onTabChange(id);
            setActive(id);
          }}
        />
      );
    }

    const { container } = render(<ControlledTabs />);

    expect(container.querySelector(".tabs-nav-scroll-btn")).toBeNull();
    const nav = container.querySelector(".tabs-nav") as HTMLElement;
    expect(nav).not.toHaveClass("tabs-nav--scrollable");
    const viewport = container.querySelector(
      ".tabs-nav-viewport",
    ) as HTMLElement;
    expect(viewport).not.toBeNull();
    expect(viewport).not.toHaveClass("tabs-nav-viewport--fade-left");
    expect(viewport).not.toHaveClass("tabs-nav-viewport--fade-right");

    scrollSpy.mockClear();
    const button = screen.getByRole("button", { name: "Tab 2" });
    await user.click(button);

    expect(onTabChange).toHaveBeenCalledWith("tab-2");
    expect(button.closest(".tabs-tab-wrap")).toHaveClass("active");
    expect(scrollSpy).not.toHaveBeenCalled();
  });

  it("renders navActions at the right end of the tabs nav row after scroll controls", () => {
    geometry = { scrollWidth: 600, clientWidth: 200 };
    const { container } = render(
      <Tabs
        tabs={makeTabs(8)}
        navActions={<button type="button">Hide sidebar</button>}
      />,
    );

    const navWrap = container.querySelector(".tabs-nav-wrap") as HTMLElement;
    const nav = container.querySelector(".tabs-nav") as HTMLElement;
    const leftBtn = screen.getByRole("button", { name: "Scroll tabs left" });
    const rightBtn = screen.getByRole("button", { name: "Scroll tabs right" });
    const actions = container.querySelector(".tabs-nav-actions") as HTMLElement;
    const actionButton = screen.getByRole("button", { name: "Hide sidebar" });

    expect(nav).toHaveClass("tabs-nav--scrollable");
    expect(leftBtn).toBeInTheDocument();
    expect(rightBtn).toBeInTheDocument();
    expect(navWrap).toContainElement(actions);
    expect(actions).toContainElement(actionButton);
    expect(navWrap.lastElementChild).toBe(actions);
    expect(
      rightBtn.compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("does not render the navActions container when navActions is omitted", () => {
    geometry = { scrollWidth: 600, clientWidth: 200 };
    const { container } = render(<Tabs tabs={makeTabs(8)} />);

    expect(container.querySelector(".tabs-nav-actions")).toBeNull();
  });

  it("recomputes overflow when the strip is resized", () => {
    geometry = { scrollWidth: 200, clientWidth: 200 };
    const { container } = render(<Tabs tabs={makeTabs(8)} />);

    expect(container.querySelector(".tabs-nav-scroll-btn")).toBeNull();

    geometry = { scrollWidth: 600, clientWidth: 200 };
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    expect(
      screen.getByRole("button", { name: "Scroll tabs left" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Scroll tabs right" }),
    ).toBeInTheDocument();
    const viewport = container.querySelector(
      ".tabs-nav-viewport",
    ) as HTMLElement;
    expect(viewport).toHaveClass("tabs-nav-viewport--fade-right");

    geometry = { scrollWidth: 200, clientWidth: 200 };
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    expect(container.querySelector(".tabs-nav-scroll-btn")).toBeNull();
    const nav = container.querySelector(".tabs-nav") as HTMLElement;
    expect(nav).not.toHaveClass("tabs-nav--scrollable");
    expect(viewport).not.toHaveClass("tabs-nav-viewport--fade-left");
    expect(viewport).not.toHaveClass("tabs-nav-viewport--fade-right");
  });
});
