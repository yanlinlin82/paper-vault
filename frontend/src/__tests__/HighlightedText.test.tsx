import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";

import HighlightedText from "../components/HighlightedText";

describe("HighlightedText", () => {
  it("renders plain text when there is no query", () => {
    const { container } = render(<HighlightedText text="Hello" query="" />);

    expect(container.textContent).toBe("Hello");
    expect(container.querySelector("mark")).toBeNull();
  });

  it("wraps matches in <mark>", () => {
    const { container } = render(
      <HighlightedText text="Cancer study" query="cancer" />,
    );

    const marks = container.querySelectorAll("mark.inbox-highlight");
    expect(marks).toHaveLength(1);
    expect(marks[0].textContent).toBe("Cancer");
    expect(container.textContent).toBe("Cancer study");
  });
});
