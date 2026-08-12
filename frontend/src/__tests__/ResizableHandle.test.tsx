import { describe, it, expect, vi } from "vitest";
import { render } from "@testing-library/react";
import { fireEvent } from "@testing-library/react";
import ResizableHandle from "../components/ResizableHandle";

describe("ResizableHandle", () => {
  it("calls onResize with the horizontal delta", () => {
    const onResize = vi.fn();
    const { container } = render(<ResizableHandle onResize={onResize} />);
    const handle = container.querySelector(".resize-handle") as HTMLElement;

    fireEvent.mouseDown(handle, { clientX: 100 });
    fireEvent.mouseMove(document, { clientX: 130 });
    fireEvent.mouseUp(document);

    expect(onResize).toHaveBeenCalledWith(30);
  });

  it("disables iframe pointer events while dragging and restores them", () => {
    const iframe = document.createElement("iframe");
    iframe.style.pointerEvents = "auto";
    document.body.appendChild(iframe);
    const { container } = render(<ResizableHandle onResize={vi.fn()} />);
    const handle = container.querySelector(".resize-handle") as HTMLElement;

    fireEvent.mouseDown(handle, { clientX: 100 });
    expect(iframe.style.pointerEvents).toBe("none");

    fireEvent.mouseUp(document);
    expect(iframe.style.pointerEvents).toBe("auto");

    iframe.remove();
  });
});
