"use client";

import { CaretLeft, CaretRight } from "@phosphor-icons/react";
import { type KeyboardEvent, useLayoutEffect, useRef, useState } from "react";

import workspace from "@/features/support-memory/support-workspace.module.css";
import type { SupportTask } from "@/server/domain/support-workspace/contracts";

import styles from "./support-todo.module.css";

// UTC is only used to do calendar arithmetic on Gregorian dates. Today starts
// with local date parts. A saved date never represents a moment in time.
function calendarDate(year: number, month: number, day: number) {
  const date = new Date(0);
  date.setUTCFullYear(year, month, day);
  return date;
}

function localToday() {
  const now = new Date();
  return calendarDate(now.getFullYear(), now.getMonth(), now.getDate());
}

function dateKey(date: Date) {
  return date.toISOString().slice(0, 10);
}

function dayOffset(date: Date, offset: number) {
  return calendarDate(
    date.getUTCFullYear(),
    date.getUTCMonth(),
    date.getUTCDate() + offset,
  );
}

function mondayBasedDay(date: Date) {
  return (date.getUTCDay() + 6) % 7;
}

const monthFormat = new Intl.DateTimeFormat("en-GB", {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

const dayFormat = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "full",
  timeZone: "UTC",
});

export function formatTaskDate(key: string) {
  const year = Number(key.slice(0, 4));
  const month = Number(key.slice(5, 7));
  const day = Number(key.slice(8, 10));
  return dayFormat.format(calendarDate(year, month - 1, day));
}

const arrowOffsets = new Map([
  ["ArrowLeft", -1],
  ["ArrowRight", 1],
  ["ArrowUp", -7],
  ["ArrowDown", 7],
]);

const weekdays = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
];

export function TodoCalendar({
  items,
  selectedDate,
  onSelect,
}: {
  items: readonly SupportTask[];
  selectedDate: string | null;
  onSelect: (date: string) => void;
}) {
  const [cursor, setCursor] = useState(localToday);
  const activeDate = dateKey(cursor);
  const today = dateKey(localToday());
  const year = cursor.getUTCFullYear();
  const month = cursor.getUTCMonth();
  const currentMonth = calendarDate(year, month, 1);
  const previousMonth = calendarDate(year, month - 1, 1);
  const nextMonth = calendarDate(year, month + 1, 1);
  const leading = mondayBasedDay(currentMonth);
  const numberOfDays = dayOffset(nextMonth, -1).getUTCDate();
  const weeks = Math.ceil((leading + numberOfDays) / 7);
  const dayToFocus = useRef<string | null>(null);
  const activeButton = useRef<HTMLButtonElement>(null);
  const counts = new Map<string, number>();

  for (const { date } of items) {
    if (date) counts.set(date, (counts.get(date) ?? 0) + 1);
  }

  useLayoutEffect(() => {
    if (dayToFocus.current === activeDate) {
      activeButton.current?.focus();
      dayToFocus.current = null;
    }
  }, [activeDate]);

  function moveFocus(event: KeyboardEvent<HTMLButtonElement>, date: Date) {
    const weekday = mondayBasedDay(date);
    const offset =
      event.key === "Home"
        ? -weekday
        : event.key === "End"
          ? 6 - weekday
          : arrowOffsets.get(event.key);
    if (offset === undefined) return;
    event.preventDefault();
    if (offset === 0) return;
    const next = dayOffset(date, offset);
    if (next.getUTCFullYear() < 1 || next.getUTCFullYear() > 9999) return;
    dayToFocus.current = dateKey(next);
    setCursor(next);
  }

  return (
    <section
      className={`${workspace.surface} ${styles.calendar}`}
      aria-label="Task calendar"
    >
      <div className={styles.calendarHeader}>
        <h2 className={styles.month} id="support-todo-month" aria-live="polite">
          {monthFormat.format(currentMonth)}
        </h2>
        <div className={styles.calendarActions}>
          <button
            type="button"
            className={`${workspace.secondary} ${styles.todayButton}`}
            onClick={() => {
              const now = localToday();
              setCursor(now);
              onSelect(dateKey(now));
            }}
          >
            Today
          </button>
          <button
            type="button"
            className={styles.monthButton}
            aria-label={`Previous month, ${monthFormat.format(previousMonth)}`}
            disabled={previousMonth.getUTCFullYear() < 1}
            onClick={() => setCursor(previousMonth)}
          >
            <CaretLeft aria-hidden="true" size={17} />
          </button>
          <button
            type="button"
            className={styles.monthButton}
            aria-label={`Next month, ${monthFormat.format(nextMonth)}`}
            disabled={nextMonth.getUTCFullYear() > 9999}
            onClick={() => setCursor(nextMonth)}
          >
            <CaretRight aria-hidden="true" size={17} />
          </button>
        </div>
      </div>
      <table className={styles.days} aria-labelledby="support-todo-month">
        <thead>
          <tr>
            {weekdays.map((day) => (
              <th key={day} scope="col" aria-label={day}>
                {day.slice(0, 3)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: weeks }, (_, week) => (
            <tr key={week}>
              {weekdays.map((_, weekday) => {
                const day = week * 7 + weekday - leading + 1;
                if (day < 1 || day > numberOfDays) return <td key={weekday} />;

                const date = calendarDate(year, month, day);
                const key = dateKey(date);
                const count = counts.get(key) ?? 0;
                const label = dayFormat.format(date);
                return (
                  <td key={weekday}>
                    <button
                      type="button"
                      className={styles.day}
                      aria-label={
                        count
                          ? `${label}, ${count} ${count === 1 ? "task" : "tasks"}`
                          : label
                      }
                      aria-current={key === today ? "date" : undefined}
                      aria-pressed={key === selectedDate}
                      tabIndex={key === activeDate ? 0 : -1}
                      ref={key === activeDate ? activeButton : undefined}
                      onKeyDown={(event) => moveFocus(event, date)}
                      onClick={() => {
                        setCursor(date);
                        onSelect(key);
                      }}
                    >
                      {day}
                      {count > 0 && <span className={styles.taskDot} />}
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
