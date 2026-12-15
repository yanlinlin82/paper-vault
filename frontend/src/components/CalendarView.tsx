import { useState, useEffect, useCallback, useRef } from "react";
import { fetchCalendarCounts } from "../api";
import { createLoadGuard } from "../loadGuard";

interface Props {
  onDateSelect: (dateFrom: string, dateTo: string) => void;
  onYearSelect?: (year: string) => void;
  onViewPapers?: () => void;
  initialYear?: number;
  onYearChange?: (year: number) => void;
  /** Source context for calendar counts: "papers" (default), "inbox", or "archived". */
  source?: string;
  /** Paper-list filters applied when counting library papers. */
  filters?: CalendarFilters;
}

export interface CalendarFilters {
  labels: string[];
  labelIncludeSub: boolean;
  type: string | null;
  preset: string | null;
  query: string;
}

const DAYS_SHORT = ["S", "M", "T", "W", "T", "F", "S"];
const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

function fmt(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function daysInMonth(year: number, month: number): number {
  return new Date(year, month + 1, 0).getDate();
}

function firstDayOfMonth(year: number, month: number): number {
  return new Date(year, month, 1).getDay();
}

function getWeekNumber(date: Date): number {
  const startOfYear = new Date(date.getFullYear(), 0, 1);
  const diff = date.getTime() - startOfYear.getTime();
  return Math.ceil((diff / 86400000 + startOfYear.getDay() + 1) / 7);
}

function getWeekRange(
  year: number,
  week: number,
): { from: string; to: string } {
  const firstJan = new Date(year, 0, 1);
  const dayOfWeek = firstJan.getDay();
  const startDate = new Date(year, 0, 1 + (week - 1) * 7 - dayOfWeek);
  const endDate = new Date(startDate);
  endDate.setDate(endDate.getDate() + 6);
  return { from: fmt(startDate), to: fmt(endDate) };
}

function getMonthRange(
  year: number,
  month: number,
): { from: string; to: string } {
  const m = String(month + 1).padStart(2, "0");
  const d = daysInMonth(year, month);
  return {
    from: `${year}-${m}-01`,
    to: `${year}-${m}-${String(d).padStart(2, "0")}`,
  };
}

interface WeekRow {
  weekNum: number;
  days: (number | null)[];
}

function getWeeksInMonth(year: number, month: number): WeekRow[] {
  const dim = daysInMonth(year, month);
  const startDay = firstDayOfMonth(year, month);
  const weeks: WeekRow[] = [];
  let currentRow: (number | null)[] = [];

  for (let i = 0; i < startDay; i++) {
    currentRow.push(null);
  }

  for (let d = 1; d <= dim; d++) {
    currentRow.push(d);
    if (currentRow.length === 7) {
      const firstNonNull = currentRow.find((v) => v !== null) ?? 1;
      const weekNum = getWeekNumber(new Date(year, month, firstNonNull));
      weeks.push({ weekNum, days: currentRow });
      currentRow = [];
    }
  }

  if (currentRow.length > 0) {
    while (currentRow.length < 7) {
      currentRow.push(null);
    }
    const firstNonNull = currentRow.find((v) => v !== null) ?? dim;
    const weekNum = getWeekNumber(new Date(year, month, firstNonNull));
    weeks.push({ weekNum, days: currentRow });
  }

  return weeks;
}

interface ContextMenuState {
  x: number;
  y: number;
  year: number;
  month: number;
  day: number;
}

export default function CalendarView({
  onDateSelect,
  onYearSelect,
  onViewPapers,
  initialYear,
  onYearChange,
  source = "papers",
  filters,
}: Props) {
  const [year, setYear] = useState<number>(
    initialYear ?? new Date().getFullYear(),
  );
  const [counts, setCounts] = useState<Record<string, number>>({});
  const loadGuardRef = useRef(createLoadGuard());
  useEffect(() => () => loadGuardRef.current.invalidate(), []);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const contextMenuRef = useRef<HTMLDivElement>(null);

  const labelKey = filters?.labels.join(",") ?? "";
  const labelIncludeSub = filters?.labelIncludeSub ?? true;
  const filterType = filters?.type ?? null;
  const filterPreset = filters?.preset ?? null;
  const filterQuery = filters?.query ?? "";

  useEffect(() => {
    const guard = loadGuardRef.current;
    const token = guard.next();
    const params: {
      year: number;
      source: string;
      label?: string;
      label_include_sub?: boolean;
      type?: string;
      preset?: string;
      query?: string;
    } = { year, source };
    if (source === "papers") {
      if (labelKey) {
        params.label = labelKey;
        if (labelIncludeSub) params.label_include_sub = true;
      }
      if (filterType) params.type = filterType;
      if (filterPreset) params.preset = filterPreset;
      if (filterQuery) params.query = filterQuery;
    }
    fetchCalendarCounts(params)
      .then((data) => {
        if (guard.isCurrent(token)) setCounts(data || {});
      })
      .catch(() => {
        if (guard.isCurrent(token)) setCounts({});
      });
  }, [
    year,
    source,
    labelKey,
    labelIncludeSub,
    filterType,
    filterPreset,
    filterQuery,
  ]);

  // Close context menu on outside click / Escape
  useEffect(() => {
    if (!contextMenu) return;
    const handleClick = (e: MouseEvent) => {
      if (
        contextMenuRef.current &&
        !contextMenuRef.current.contains(e.target as Node)
      ) {
        setContextMenu(null);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setContextMenu(null);
    };
    document.addEventListener("mousedown", handleClick);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleClick);
      document.removeEventListener("keydown", handleKey);
    };
  }, [contextMenu]);

  const changeYear = useCallback(
    (delta: number) => {
      setYear((y) => {
        const ny = y + delta;
        onYearChange?.(ny);
        return ny;
      });
    },
    [onYearChange],
  );

  const handlePrevYear = useCallback(() => changeYear(-1), [changeYear]);
  const handleNextYear = useCallback(() => changeYear(1), [changeYear]);
  const handlePrev5 = useCallback(() => changeYear(-5), [changeYear]);
  const handleNext5 = useCallback(() => changeYear(5), [changeYear]);

  const handleDayClick = useCallback(
    (month: number, day: number) => {
      const dateStr = fmt(new Date(year, month, day));
      onDateSelect(dateStr, dateStr);
    },
    [year, onDateSelect],
  );

  const handleDayContextMenu = useCallback(
    (e: React.MouseEvent, month: number, day: number) => {
      e.preventDefault();
      setContextMenu({ x: e.clientX, y: e.clientY, year, month, day });
    },
    [year],
  );

  const handleWeekClick = useCallback(
    (weekNum: number) => {
      const range = getWeekRange(year, weekNum);
      onDateSelect(range.from, range.to);
    },
    [year, onDateSelect],
  );

  const handleMonthClick = useCallback(
    (month: number) => {
      const range = getMonthRange(year, month);
      onDateSelect(range.from, range.to);
    },
    [year, onDateSelect],
  );

  const safeCounts = counts || {};
  const maxCount = Math.max(1, ...Object.values(safeCounts));

  const getIntensity = (month: number, day: number): string => {
    const key = fmt(new Date(year, month, day));
    const count = safeCounts[key] || 0;
    if (count === 0) return "";
    const ratio = count / maxCount;
    if (ratio > 0.66) return "cal-cell-high";
    if (ratio > 0.33) return "cal-cell-medium";
    return "cal-cell-low";
  };

  const today = new Date();
  const todayStr = fmt(today);
  const totalInYear = Object.values(safeCounts).reduce((a, b) => a + b, 0);

  const adjustMenuPos = (x: number, y: number) => {
    const menuW = 240;
    const menuH = 110;
    return {
      left: Math.min(x, window.innerWidth - menuW),
      top: Math.min(y, window.innerHeight - menuH),
    };
  };

  const renderMonth = (monthIdx: number) => {
    const weeks = getWeeksInMonth(year, monthIdx);
    const cells: React.ReactNode[] = [];

    // Week column header + weekday headers
    cells.push(<div key="wh" className="cal-week-header" />);
    DAYS_SHORT.forEach((n, i) => {
      cells.push(
        <span key={`wd-${i}`} className="cal-block-wd">
          {n}
        </span>,
      );
    });

    // Week rows
    weeks.forEach((week) => {
      const range = getWeekRange(year, week.weekNum);
      cells.push(
        <div
          key={`wk-${week.weekNum}`}
          className="cal-week-number"
          title={`Week ${week.weekNum}: ${range.from} ~ ${range.to}`}
          onClick={() => handleWeekClick(week.weekNum)}
        >
          {week.weekNum}
        </div>,
      );

      week.days.forEach((day, di) => {
        if (day === null) {
          cells.push(
            <div
              key={`sp-${week.weekNum}-${di}`}
              className="cal-block-day cal-block-empty"
            />,
          );
        } else {
          const dateStr = fmt(new Date(year, monthIdx, day));
          const count = safeCounts[dateStr] || 0;
          const isToday = dateStr === todayStr;
          cells.push(
            <div
              key={`d-${week.weekNum}-${day}`}
              className={`cal-block-day ${getIntensity(monthIdx, day)} ${isToday ? "cal-block-today" : ""}`}
              title={`${dateStr}${count ? ` (${count})` : ""}`}
              onClick={() => handleDayClick(monthIdx, day)}
              onContextMenu={(e) => handleDayContextMenu(e, monthIdx, day)}
            >
              {day}
            </div>,
          );
        }
      });
    });

    return (
      <div key={monthIdx} className="cal-month-block">
        <div
          className="cal-block-title"
          onClick={() => handleMonthClick(monthIdx)}
          title={`View all papers from ${year}-${String(monthIdx + 1).padStart(2, "0")}`}
        >
          {MONTHS[monthIdx]}
        </div>
        <div className="cal-block-days">{cells}</div>
      </div>
    );
  };

  return (
    <div className="calendar-view" onClick={() => setContextMenu(null)}>
      <div className="calendar-header">
        {onViewPapers && (
          <button
            className="btn btn-small"
            onClick={(e) => {
              e.stopPropagation();
              onViewPapers();
            }}
            title="Back to list view"
            style={{ marginRight: 8 }}
          >
            Back
          </button>
        )}
        <button
          className="btn btn-small"
          onClick={handlePrev5}
          title="Previous 5 years"
        >
          &laquo;
        </button>
        <button
          className="btn btn-small"
          onClick={handlePrevYear}
          title="Previous year"
        >
          &lsaquo;
        </button>
        <h2
          className="calendar-year-label calendar-year-label--clickable"
          onClick={(e) => {
            e.stopPropagation();
            onYearSelect?.(String(year));
            onViewPapers?.();
          }}
          title="View all papers from this year"
        >
          {year}
        </h2>
        <button
          className="btn btn-small"
          onClick={handleNextYear}
          title="Next year"
        >
          &rsaquo;
        </button>
        <button
          className="btn btn-small"
          onClick={handleNext5}
          title="Next 5 years"
        >
          &raquo;
        </button>
        <button
          className="btn btn-small"
          onClick={(e) => {
            e.stopPropagation();
            setYear(new Date().getFullYear());
            onYearChange?.(new Date().getFullYear());
          }}
          style={{ marginLeft: 8 }}
        >
          Today
        </button>
        <span className="calendar-total-count">{totalInYear} papers added</span>
      </div>

      <div className="cal-month-grid">
        {MONTHS.map((_, i) => renderMonth(i))}
      </div>

      <div className="calendar-legend">
        <span className="calendar-legend-label">Less</span>
        <div className="cal-block-day cal-cell-low" />
        <div className="cal-block-day cal-cell-medium" />
        <div className="cal-block-day cal-cell-high" />
        <span className="calendar-legend-label">More</span>
      </div>

      {/* Right-click context menu */}
      {contextMenu && (
        <div
          ref={contextMenuRef}
          className="context-menu cal-context-menu"
          style={adjustMenuPos(contextMenu.x, contextMenu.y)}
          onClick={(e) => e.stopPropagation()}
        >
          <div
            className="context-menu-item"
            onClick={() => {
              const dateStr = fmt(
                new Date(contextMenu.year, contextMenu.month, contextMenu.day),
              );
              onDateSelect(dateStr, dateStr);
              setContextMenu(null);
            }}
          >
            Select day:{" "}
            {fmt(
              new Date(contextMenu.year, contextMenu.month, contextMenu.day),
            )}
          </div>
          <div
            className="context-menu-item"
            onClick={() => {
              const date = new Date(
                contextMenu.year,
                contextMenu.month,
                contextMenu.day,
              );
              const week = getWeekNumber(date);
              const range = getWeekRange(contextMenu.year, week);
              onDateSelect(range.from, range.to);
              setContextMenu(null);
            }}
          >
            Select week:{" "}
            {(() => {
              const date = new Date(
                contextMenu.year,
                contextMenu.month,
                contextMenu.day,
              );
              const week = getWeekNumber(date);
              const range = getWeekRange(contextMenu.year, week);
              return `${range.from} ~ ${range.to}`;
            })()}
          </div>
          <div
            className="context-menu-item"
            onClick={() => {
              const range = getMonthRange(contextMenu.year, contextMenu.month);
              onDateSelect(range.from, range.to);
              setContextMenu(null);
            }}
          >
            Select month:{" "}
            {getMonthRange(contextMenu.year, contextMenu.month).from} ~{" "}
            {getMonthRange(contextMenu.year, contextMenu.month).to}
          </div>
        </div>
      )}
    </div>
  );
}
