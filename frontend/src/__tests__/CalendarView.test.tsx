import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import CalendarView from "../components/CalendarView";
import { fetchCalendarCounts } from "../api";

vi.mock("../api", () => ({
  fetchCalendarCounts: vi.fn().mockResolvedValue({}),
}));

/** Render and flush async effects so act() warnings don't appear. */
async function renderAndSettle(jsx: React.ReactElement) {
  render(jsx);
  await waitFor(() => {});
}

describe("CalendarView", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders month headers (Jan, Feb, etc)", async () => {
    await renderAndSettle(
      <CalendarView onDateSelect={() => {}} initialYear={2025} />,
    );

    expect(screen.getByText("Jan")).toBeInTheDocument();
    expect(screen.getByText("Feb")).toBeInTheDocument();
    expect(screen.getByText("Mar")).toBeInTheDocument();
    expect(screen.getByText("Apr")).toBeInTheDocument();
    expect(screen.getByText("May")).toBeInTheDocument();
    expect(screen.getByText("Jun")).toBeInTheDocument();
    expect(screen.getByText("Jul")).toBeInTheDocument();
    expect(screen.getByText("Aug")).toBeInTheDocument();
    expect(screen.getByText("Sep")).toBeInTheDocument();
    expect(screen.getByText("Oct")).toBeInTheDocument();
    expect(screen.getByText("Nov")).toBeInTheDocument();
    expect(screen.getByText("Dec")).toBeInTheDocument();
  });

  it("renders day-of-week headers (S, M, T, etc)", async () => {
    await renderAndSettle(
      <CalendarView onDateSelect={() => {}} initialYear={2025} />,
    );

    // Each month block contains a full set of weekday headers,
    // so getAllByText should return at least one match per day label.
    for (const dayLabel of ["S", "M", "T", "W", "T", "F", "S"]) {
      expect(screen.getAllByText(dayLabel).length).toBeGreaterThanOrEqual(1);
    }
  });

  it("renders numbered day cells", async () => {
    await renderAndSettle(
      <CalendarView onDateSelect={() => {}} initialYear={2025} />,
    );

    // Day "15" appears in every month (could also match a week-15 label in some years).
    const dayCells = screen.getAllByText("15");
    expect(dayCells.length).toBeGreaterThanOrEqual(12);
  });

  it("displays the year", async () => {
    await renderAndSettle(
      <CalendarView onDateSelect={() => {}} initialYear={2025} />,
    );

    expect(screen.getByText("2025")).toBeInTheDocument();
  });

  it("previous year button changes year", async () => {
    const onYearChange = vi.fn();
    await renderAndSettle(
      <CalendarView
        onDateSelect={() => {}}
        initialYear={2025}
        onYearChange={onYearChange}
      />,
    );

    fireEvent.click(screen.getByTitle("Previous year"));
    await waitFor(() => {});

    expect(screen.getByText("2024")).toBeInTheDocument();
    expect(onYearChange).toHaveBeenCalledWith(2024);
  });

  it("next year button changes year", async () => {
    const onYearChange = vi.fn();
    await renderAndSettle(
      <CalendarView
        onDateSelect={() => {}}
        initialYear={2025}
        onYearChange={onYearChange}
      />,
    );

    fireEvent.click(screen.getByTitle("Next year"));
    await waitFor(() => {});

    expect(screen.getByText("2026")).toBeInTheDocument();
    expect(onYearChange).toHaveBeenCalledWith(2026);
  });

  it("previous 5 years button jumps back 5 years", async () => {
    await renderAndSettle(
      <CalendarView onDateSelect={() => {}} initialYear={2025} />,
    );

    fireEvent.click(screen.getByTitle("Previous 5 years"));
    await waitFor(() => {});

    expect(screen.getByText("2020")).toBeInTheDocument();
  });

  it("next 5 years button jumps forward 5 years", async () => {
    await renderAndSettle(
      <CalendarView onDateSelect={() => {}} initialYear={2025} />,
    );

    fireEvent.click(screen.getByTitle("Next 5 years"));
    await waitFor(() => {});

    expect(screen.getByText("2030")).toBeInTheDocument();
  });

  it("clicking a day calls onDateSelect with the correct date", async () => {
    const onDateSelect = vi.fn();
    await renderAndSettle(
      <CalendarView onDateSelect={onDateSelect} initialYear={2025} />,
    );

    // The months are rendered in order (0 = Jan first).
    // Day "15" exists in every month. Click the first one (January 15).
    fireEvent.click(screen.getAllByText("15")[0]);
    await waitFor(() => {});

    expect(onDateSelect).toHaveBeenCalledWith("2025-01-15", "2025-01-15");
    expect(onDateSelect).toHaveBeenCalledTimes(1);
  });

  it("clicking a day in a later month calls onDateSelect with that month", async () => {
    const onDateSelect = vi.fn();
    await renderAndSettle(
      <CalendarView onDateSelect={onDateSelect} initialYear={2025} />,
    );

    // Click day "15" in the second month block (February).
    fireEvent.click(screen.getAllByText("15")[1]);
    await waitFor(() => {});

    expect(onDateSelect).toHaveBeenCalledWith("2025-02-15", "2025-02-15");
  });

  it("calls fetchCalendarCounts with the initial year", async () => {
    await renderAndSettle(
      <CalendarView onDateSelect={() => {}} initialYear={2024} />,
    );

    expect(fetchCalendarCounts).toHaveBeenCalledWith({
      year: 2024,
      source: "papers",
    });
  });

  it("refetches counts when filters change", async () => {
    const baseFilters = {
      labels: ["a", "b"],
      labelIncludeSub: true,
      type: "article",
      preset: "starred",
      query: "alpha",
    };
    const renderCalendar = (filters = baseFilters) => (
      <CalendarView
        onDateSelect={() => {}}
        initialYear={2025}
        filters={filters}
      />
    );
    const { rerender } = render(renderCalendar());

    await waitFor(() => {
      expect(fetchCalendarCounts).toHaveBeenLastCalledWith({
        year: 2025,
        source: "papers",
        label: "a,b",
        label_include_sub: true,
        type: "article",
        preset: "starred",
        query: "alpha",
      });
    });

    rerender(renderCalendar({ ...baseFilters, labels: ["a", "b", "c"] }));
    await waitFor(() => {
      expect(fetchCalendarCounts).toHaveBeenLastCalledWith({
        year: 2025,
        source: "papers",
        label: "a,b,c",
        label_include_sub: true,
        type: "article",
        preset: "starred",
        query: "alpha",
      });
    });

    rerender(
      renderCalendar({
        ...baseFilters,
        labels: ["a", "b", "c"],
        labelIncludeSub: false,
      }),
    );
    await waitFor(() => {
      expect(fetchCalendarCounts).toHaveBeenLastCalledWith({
        year: 2025,
        source: "papers",
        label: "a,b,c",
        type: "article",
        preset: "starred",
        query: "alpha",
      });
    });

    rerender(
      renderCalendar({
        ...baseFilters,
        labels: ["a", "b", "c"],
        type: "book",
      }),
    );
    await waitFor(() => {
      expect(fetchCalendarCounts).toHaveBeenLastCalledWith({
        year: 2025,
        source: "papers",
        label: "a,b,c",
        label_include_sub: true,
        type: "book",
        preset: "starred",
        query: "alpha",
      });
    });

    rerender(
      renderCalendar({
        ...baseFilters,
        labels: ["a", "b", "c"],
        preset: "recent_read",
      }),
    );
    await waitFor(() => {
      expect(fetchCalendarCounts).toHaveBeenLastCalledWith({
        year: 2025,
        source: "papers",
        label: "a,b,c",
        label_include_sub: true,
        type: "article",
        preset: "recent_read",
        query: "alpha",
      });
    });

    rerender(
      renderCalendar({
        ...baseFilters,
        labels: ["a", "b", "c"],
        query: "beta",
      }),
    );
    await waitFor(() => {
      expect(fetchCalendarCounts).toHaveBeenLastCalledWith({
        year: 2025,
        source: "papers",
        label: "a,b,c",
        label_include_sub: true,
        type: "article",
        preset: "starred",
        query: "beta",
      });
    });

    expect(fetchCalendarCounts).toHaveBeenCalledTimes(6);
  });

  it("inbox sources send only source and year", async () => {
    await renderAndSettle(
      <CalendarView
        onDateSelect={() => {}}
        initialYear={2025}
        source="inbox"
        filters={{
          labels: ["a", "b"],
          labelIncludeSub: true,
          type: "article",
          preset: "starred",
          query: "alpha",
        }}
      />,
    );

    expect(fetchCalendarCounts).toHaveBeenCalledWith({
      year: 2025,
      source: "inbox",
    });
  });
});
