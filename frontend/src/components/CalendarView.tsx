import { useState, useEffect, useCallback } from "react";
import { fetchCalendarCounts } from "../api";

interface Props {
  onDateSelect: (dateFrom: string, dateTo: string) => void;
  onYearSelect?: (year: string) => void;
  onViewPapers?: () => void;
  initialYear?: number;
  onYearChange?: (year: number) => void;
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
  const fmt = (d: Date) => {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  };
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

export default function CalendarView({
  onDateSelect,
  onYearSelect,
  onViewPapers,
  initialYear,
  onYearChange,
}: Props) {
  const [year, setYear] = useState<number>(
    initialYear ?? new Date().getFullYear(),
  );
  const [counts, setCounts] = useState<Record<string, number>>({});

  useEffect(() => {
    fetchCalendarCounts(year)
      .then((data) => setCounts(data || {}))
      .catch(() => setCounts({}));
  }, [year]);

  const handlePrevYear = useCallback(() => {
    setYear((y) => {
      const ny = y - 1;
      onYearChange?.(ny);
      return ny;
    });
  }, [onYearChange]);

  const handleNextYear = useCallback(() => {
    setYear((y) => {
      const ny = y + 1;
      onYearChange?.(ny);
      return ny;
    });
  }, [onYearChange]);

  const handleDayClick = useCallback(
    (month: number, day: number) => {
      const m = String(month + 1).padStart(2, "0");
      const d = String(day).padStart(2, "0");
      const dateStr = `${year}-${m}-${d}`;
      onDateSelect(dateStr, dateStr);
    },
    [year, onDateSelect],
  );

  const handleDayContextMenu = useCallback(
    (e: React.MouseEvent, month: number, day: number) => {
      e.preventDefault();
      const date = new Date(year, month, day);
      const week = getWeekNumber(date);
      const range = getWeekRange(year, week);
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
    const m = String(month + 1).padStart(2, "0");
    const d = String(day).padStart(2, "0");
    const key = `${year}-${m}-${d}`;
    const count = safeCounts[key] || 0;
    if (count === 0) return "";
    const ratio = count / maxCount;
    if (ratio > 0.66) return "cal-cell-high";
    if (ratio > 0.33) return "cal-cell-medium";
    return "cal-cell-low";
  };

  const today = new Date();
  const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  const totalInYear = Object.values(safeCounts).reduce((a, b) => a + b, 0);

  const renderMonth = (monthIdx: number) => {
    const dim = daysInMonth(year, monthIdx);
    const startDay = firstDayOfMonth(year, monthIdx);
    const cells: React.ReactNode[] = [];

    for (let i = 0; i < startDay; i++) {
      cells.push(
        <div key={`sp-${i}`} className="cal-block-day cal-block-empty" />,
      );
    }
    for (let d = 1; d <= dim; d++) {
      const dateStr = `${year}-${String(monthIdx + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      const count = safeCounts[dateStr] || 0;
      const isToday = dateStr === todayStr;
      cells.push(
        <div
          key={`d-${d}`}
          className={`cal-block-day ${getIntensity(monthIdx, d)} ${isToday ? "cal-block-today" : ""}`}
          title={`${MONTHS[monthIdx]} ${d}, ${year}${count ? ` (${count})` : ""} — left-click day, right-click week`}
          onClick={() => handleDayClick(monthIdx, d)}
          onContextMenu={(e) => handleDayContextMenu(e, monthIdx, d)}
        >
          {d}
        </div>,
      );
    }

    return (
      <div key={monthIdx} className="cal-month-block">
        <div
          className="cal-block-title"
          onClick={() => handleMonthClick(monthIdx)}
          title={`View all papers from ${MONTHS[monthIdx]} ${year}`}
        >
          {MONTHS[monthIdx]}
        </div>
        <div className="cal-block-weekdays">
          {DAYS_SHORT.map((n, i) => (
            <span key={`wd-${i}`} className="cal-block-wd">
              {n}
            </span>
          ))}
        </div>
        <div className="cal-block-days">{cells}</div>
      </div>
    );
  };

  return (
    <div className="calendar-view">
      <div className="calendar-header">
        <button className="btn btn-small" onClick={handlePrevYear}>
          &larr;
        </button>
        <h2
          className="calendar-year-label calendar-year-label--clickable"
          onClick={() => {
            onYearSelect?.(String(year));
            onViewPapers?.();
          }}
          title="View all papers from this year"
        >
          {year}
        </h2>
        <button className="btn btn-small" onClick={handleNextYear}>
          &rarr;
        </button>
        <button
          className="btn btn-small"
          onClick={() => {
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
    </div>
  );
}
