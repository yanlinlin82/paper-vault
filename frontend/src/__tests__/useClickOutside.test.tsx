import { describe, it, expect, vi } from "vitest";
import { useRef } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { useClickOutside } from "../useClickOutside";

function Harness({
  active,
  onClose,
}: {
  active: boolean;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useClickOutside(ref, active, onClose);
  return (
    <div>
      <div ref={ref} data-testid="inside" />
      <div data-testid="outside" />
    </div>
  );
}

describe("useClickOutside", () => {
  it("calls onClose for a mousedown outside the ref", () => {
    const onClose = vi.fn();
    render(<Harness active onClose={onClose} />);

    fireEvent.mouseDown(screen.getByTestId("outside"));

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("ignores mousedown inside the ref", () => {
    const onClose = vi.fn();
    render(<Harness active onClose={onClose} />);

    fireEvent.mouseDown(screen.getByTestId("inside"));

    expect(onClose).not.toHaveBeenCalled();
  });

  it("does nothing while inactive", () => {
    const onClose = vi.fn();
    render(<Harness active={false} onClose={onClose} />);

    fireEvent.mouseDown(screen.getByTestId("outside"));

    expect(onClose).not.toHaveBeenCalled();
  });

  it("starts listening when it becomes active", () => {
    const onClose = vi.fn();
    const { rerender } = render(<Harness active={false} onClose={onClose} />);
    fireEvent.mouseDown(screen.getByTestId("outside"));
    expect(onClose).not.toHaveBeenCalled();

    rerender(<Harness active onClose={onClose} />);
    fireEvent.mouseDown(screen.getByTestId("outside"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("removes its document listener on unmount", () => {
    const onClose = vi.fn();
    const { unmount } = render(<Harness active onClose={onClose} />);

    unmount();
    fireEvent.mouseDown(document.body);

    expect(onClose).not.toHaveBeenCalled();
  });
});
