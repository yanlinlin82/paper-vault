import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import UrlsEditor from "../components/UrlsEditor";

describe("UrlsEditor", () => {
  it("edits, adds and removes URLs", () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <UrlsEditor urls={["https://example.org/a"]} onChange={onChange} />,
    );

    fireEvent.change(screen.getByDisplayValue("https://example.org/a"), {
      target: { value: "https://example.org/b" },
    });
    expect(onChange).toHaveBeenCalledWith(["https://example.org/b"]);

    fireEvent.click(screen.getByText("+ Add URL"));
    expect(onChange).toHaveBeenCalledWith(["https://example.org/a", ""]);

    rerender(
      <UrlsEditor
        urls={["https://example.org/a", "https://example.org/b"]}
        onChange={onChange}
      />,
    );
    onChange.mockClear();
    fireEvent.click(screen.getAllByTitle("Remove URL")[0]);
    expect(onChange).toHaveBeenCalledWith(["https://example.org/b"]);
  });
});
