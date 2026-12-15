import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import ActiveFilterBar from "../components/ActiveFilterBar";

function makeProps() {
  return {
    filterLabel: ["AI", "Machine Learning"],
    filterYear: "2024",
    filterType: "article",
    filterPreset: "starred",
    dateFrom: "2024-01-01",
    dateTo: "2024-01-31",
    query: "graph neural",
    onClearLabel: vi.fn(),
    onClearYear: vi.fn(),
    onClearType: vi.fn(),
    onClearPreset: vi.fn(),
    onClearDateRange: vi.fn(),
    onClearQuery: vi.fn(),
    onClearAll: vi.fn(),
  };
}

const emptyProps = {
  filterLabel: [] as string[],
  filterYear: null,
  filterType: null,
  filterPreset: null,
  dateFrom: null,
  dateTo: null,
  query: "",
  onClearLabel: () => {},
  onClearYear: () => {},
  onClearType: () => {},
  onClearPreset: () => {},
  onClearDateRange: () => {},
  onClearQuery: () => {},
  onClearAll: () => {},
};

describe("ActiveFilterBar", () => {
  it("renders a removable chip for every active condition", () => {
    render(<ActiveFilterBar {...makeProps()} />);

    expect(screen.getByText("Label: AI")).toBeInTheDocument();
    expect(screen.getByText("Label: Machine Learning")).toBeInTheDocument();
    expect(screen.getByText("Year: 2024")).toBeInTheDocument();
    expect(screen.getByText("Type: article")).toBeInTheDocument();
    expect(screen.getByText("Preset: starred")).toBeInTheDocument();
    expect(
      screen.getByText("Date: 2024-01-01 ~ 2024-01-31"),
    ).toBeInTheDocument();
    expect(screen.getByText("Search: graph neural")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Clear all" })).toBeInTheDocument();

    for (const label of [
      "Label: AI",
      "Label: Machine Learning",
      "Year: 2024",
      "Type: article",
      "Preset: starred",
      "Date: 2024-01-01 ~ 2024-01-31",
      "Search: graph neural",
    ]) {
      expect(
        screen.getByTitle(`Remove filter: ${label}`),
      ).toBeInTheDocument();
    }
  });

  it("removing a chip clears only that condition", async () => {
    const user = userEvent.setup();
    const props = makeProps();
    render(<ActiveFilterBar {...props} />);

    const cases = [
      {
        title: "Remove filter: Label: AI",
        callback: props.onClearLabel,
        expectedArgs: ["AI"],
      },
      {
        title: "Remove filter: Year: 2024",
        callback: props.onClearYear,
      },
      {
        title: "Remove filter: Type: article",
        callback: props.onClearType,
      },
      {
        title: "Remove filter: Preset: starred",
        callback: props.onClearPreset,
      },
      {
        title: "Remove filter: Date: 2024-01-01 ~ 2024-01-31",
        callback: props.onClearDateRange,
      },
      {
        title: "Remove filter: Search: graph neural",
        callback: props.onClearQuery,
      },
    ];
    const callbacks = [
      props.onClearLabel,
      props.onClearYear,
      props.onClearType,
      props.onClearPreset,
      props.onClearDateRange,
      props.onClearQuery,
      props.onClearAll,
    ];

    for (const testCase of cases) {
      vi.clearAllMocks();
      await user.click(screen.getByTitle(testCase.title));

      expect(testCase.callback).toHaveBeenCalledTimes(1);
      if (testCase.expectedArgs) {
        expect(testCase.callback).toHaveBeenCalledWith(...testCase.expectedArgs);
      }
      for (const callback of callbacks) {
        if (callback !== testCase.callback) {
          expect(callback).not.toHaveBeenCalled();
        }
      }
    }
  });

  it("clear all clears every condition", async () => {
    const user = userEvent.setup();
    const onClearAll = vi.fn();
    render(<ActiveFilterBar {...makeProps()} onClearAll={onClearAll} />);

    await user.click(screen.getByRole("button", { name: "Clear all" }));

    expect(onClearAll).toHaveBeenCalledTimes(1);
  });

  it("renders nothing when no conditions are active", () => {
    const { container } = render(<ActiveFilterBar {...emptyProps} />);

    expect(container.firstChild).toBeNull();
    expect(screen.queryByText("Clear all")).not.toBeInTheDocument();
  });
});
