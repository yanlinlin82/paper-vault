import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import MetaFieldList from "../components/MetaFieldList";
import type { MetaField } from "../paperDetailUtils";

const fields: MetaField[] = [
  ["Key", "smith2024"],
  ["DOI", "10.1/x"],
  ["URL", "https://example.org/paper"],
  ["Pages", undefined],
];

describe("MetaFieldList", () => {
  it("renders labels and values", () => {
    render(<MetaFieldList fields={fields} />);

    expect(screen.getByText("Key")).toBeInTheDocument();
    expect(screen.getByText("smith2024")).toBeInTheDocument();
  });

  it("links the DOI and URL values", () => {
    render(<MetaFieldList fields={fields} />);

    expect(screen.getByRole("link", { name: "10.1/x" })).toHaveAttribute(
      "href",
      "https://doi.org/10.1/x",
    );
    expect(
      screen.getByRole("link", { name: "https://example.org/paper" }),
    ).toHaveAttribute("href", "https://example.org/paper");
  });

  it("skips rows without a value", () => {
    render(<MetaFieldList fields={fields} />);

    expect(screen.queryByText("Pages")).not.toBeInTheDocument();
  });
});

describe("MetaFieldList with multiple URLs", () => {
  it("renders every URL as its own link and skips unsafe schemes", () => {
    render(
      <MetaFieldList
        fields={[
          [
            "URL",
            [
              "https://example.org/a",
              "https://example.org/b",
              "javascript:alert(1)",
            ],
          ],
        ]}
      />,
    );

    expect(
      screen.getByRole("link", { name: "https://example.org/a" }),
    ).toHaveAttribute("href", "https://example.org/a");
    expect(
      screen.getByRole("link", { name: "https://example.org/b" }),
    ).toHaveAttribute("href", "https://example.org/b");
    expect(screen.getByText("javascript:alert(1)")).toBeInTheDocument();
  });
});
