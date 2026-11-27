import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import PdfCapturePreview from "../components/PdfCapturePreview";

function makeProps() {
  return {
    dataUrl: "data:image/png;base64,AAAA",
    onCopy: vi.fn(),
    onSave: vi.fn(),
    onClose: vi.fn(),
  };
}

describe("PdfCapturePreview", () => {
  it("shows the captured image", () => {
    render(<PdfCapturePreview {...makeProps()} />);

    const image = screen.getByAltText(
      "Captured page region",
    ) as HTMLImageElement;
    expect(image.src).toContain("data:image/png;base64,AAAA");
  });

  it("calls the copy, save, and close handlers", async () => {
    const user = userEvent.setup();
    const props = makeProps();
    render(<PdfCapturePreview {...props} />);

    await user.click(screen.getByText("Copy"));
    await user.click(screen.getByText("Save"));
    await user.click(screen.getByText("Close"));

    expect(props.onCopy).toHaveBeenCalledTimes(1);
    expect(props.onSave).toHaveBeenCalledTimes(1);
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it("closes when the backdrop is clicked", () => {
    const props = makeProps();
    const { container } = render(<PdfCapturePreview {...props} />);

    fireEvent.click(container.querySelector(".pdf-capture-modal")!);

    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it("keeps open when the card itself is clicked", () => {
    const props = makeProps();
    const { container } = render(<PdfCapturePreview {...props} />);

    fireEvent.click(container.querySelector(".pdf-capture-card")!);

    expect(props.onClose).not.toHaveBeenCalled();
  });

  it("closes on Escape", () => {
    const props = makeProps();
    render(<PdfCapturePreview {...props} />);

    fireEvent.keyDown(document, { key: "Escape" });

    expect(props.onClose).toHaveBeenCalledTimes(1);
  });
});
