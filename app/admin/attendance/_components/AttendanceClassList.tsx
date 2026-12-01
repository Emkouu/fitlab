"use client";

import { useMemo, useState } from "react";
import Link from "next/link";

export type AttendanceClassRow = {
  id: string;
  startAtISO: string;
  dayText: string;
  timeText: string;
  practiceName: string;
  trainersText: string;
  bookingsCount: number;
  unmarked: number;
  isUpcoming: boolean;
};

type SortBy = "nearest" | "date_desc" | "date_asc" | "unmarked";
type Tab = "upcoming" | "past";

const SORT_LABEL: Record<SortBy, string> = {
  nearest: "Най-скорошна тренировка",
  date_desc: "Дата: нови → стари",
  date_asc: "Дата: стари → нови",
  unmarked: "Необработени най-отгоре",
};

export function AttendanceClassList({
  rows,
  nowISO,
}: {
  rows: AttendanceClassRow[];
  nowISO: string;
}) {
  const [sortBy, setSortBy] = useState<SortBy>("nearest");

  const pastRows = useMemo(() => rows.filter((r) => !r.isUpcoming), [rows]);
  const upcomingRows = useMemo(() => rows.filter((r) => r.isUpcoming), [rows]);
  const pastUnmarked = pastRows.reduce((n, r) => n + r.unmarked, 0);

  // Open on „Минали" while a class that started within the last 12 hours
  // still has clients to mark — that is the list staff need right after a
  // class begins. Otherwise the schedule ahead.
  const [tab, setTab] = useState<Tab>(() => {
    const now = new Date(nowISO).getTime();
    const recentWork = pastRows.some(
      (r) =>
        r.unmarked > 0 &&
        now - new Date(r.startAtISO).getTime() < 12 * 60 * 60 * 1000,
    );
    return recentWork ? "past" : "upcoming";
  });
  const tabRows = tab === "past" ? pastRows : upcomingRows;

  const sorted = useMemo(() => {
    const list = [...tabRows];
    if (sortBy === "date_asc") {
      list.sort((a, b) => a.startAtISO.localeCompare(b.startAtISO));
    } else if (sortBy === "unmarked") {
      // Most unfinished work first; ties broken by soonest date.
      list.sort(
        (a, b) =>
          b.unmarked - a.unmarked || a.startAtISO.localeCompare(b.startAtISO),
      );
    } else if (sortBy === "nearest") {
      // Closest to now first (today's / just-passed classes at the top).
      const now = new Date(nowISO).getTime();
      list.sort(
        (a, b) =>
          Math.abs(new Date(a.startAtISO).getTime() - now) -
          Math.abs(new Date(b.startAtISO).getTime() - now),
      );
    } else {
      list.sort((a, b) => b.startAtISO.localeCompare(a.startAtISO));
    }
    return list;
  }, [tabRows, sortBy, nowISO]);

  const tabClass = (active: boolean) =>
    `flex flex-1 items-center justify-center gap-1.5 rounded-lg px-3 py-2 font-display text-[12px] font-bold uppercase tracking-wider transition-colors ${
      active
        ? "bg-white text-[color:var(--brand-purple)] shadow-[0_1px_2px_rgba(123,45,142,0.08)]"
        : "text-[color:var(--brand-purple)]/55 hover:text-[color:var(--brand-purple)]"
    }`;

  return (
    <>
      <div
        role="tablist"
        aria-label="Класове"
        className="mb-4 flex gap-1 rounded-xl bg-[color:var(--brand-pink)]/15 p-1"
      >
        <button
          type="button"
          role="tab"
          aria-selected={tab === "upcoming"}
          onClick={() => setTab("upcoming")}
          className={tabClass(tab === "upcoming")}
        >
          Предстоящи
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "past"}
          onClick={() => setTab("past")}
          className={tabClass(tab === "past")}
        >
          Минали
          {pastUnmarked > 0 && (
            <span
              className="rounded-full bg-[color:var(--brand-magenta)] px-1.5 py-0.5 text-[10px] leading-none text-white"
              aria-label={`${pastUnmarked} необработени`}
            >
              {pastUnmarked}
            </span>
          )}
        </button>
      </div>

      {tabRows.length === 0 ? (
        <div className="rounded-2xl border border-[color:var(--brand-pink)] bg-white px-5 py-8 text-center">
          <p className="font-display text-base font-semibold">Няма класове</p>
          <p className="mt-2 text-sm leading-relaxed text-[color:var(--brand-purple)]/70">
            {tab === "past"
              ? "Няма минали класове през последните 30 дни."
              : "Няма предстоящи класове."}
          </p>
        </div>
      ) : (
        <>
          <div className="mb-3 flex items-center gap-2">
            <label
              htmlFor="attendance-sort"
              className="text-[11px] font-bold uppercase tracking-wider text-[color:var(--brand-purple)]/55"
            >
              Сортирай
            </label>
            <select
              id="attendance-sort"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortBy)}
              className="flex-1 rounded-xl border border-[color:var(--brand-pink)]/40 bg-white px-3 py-2 font-display text-[12px] font-semibold uppercase tracking-wider text-[color:var(--brand-purple)] focus:border-[color:var(--brand-magenta)] focus:outline-none"
            >
              {(Object.keys(SORT_LABEL) as SortBy[]).map((k) => (
                <option key={k} value={k}>
                  {SORT_LABEL[k]}
                </option>
              ))}
            </select>
          </div>

          <ul className="space-y-2.5">
            {sorted.map((c) => (
              <li key={c.id}>
                <Link
                  href={`/admin/attendance/${c.id}`}
                  className="block overflow-hidden rounded-2xl bg-white px-5 py-4 shadow-[0_1px_2px_rgba(123,45,142,0.05),0_4px_16px_-8px_rgba(236,72,153,0.18)] transition-shadow hover:shadow-[0_1px_2px_rgba(123,45,142,0.06),0_8px_24px_-8px_rgba(236,72,153,0.28)]"
                >
                  <div className="mb-2 flex items-baseline justify-between gap-3">
                    <span className="font-mono text-[11px] uppercase tracking-wider text-[color:var(--brand-purple)]/60">
                      {c.dayText}
                    </span>
                    <span className="font-display text-sm font-bold text-[color:var(--brand-magenta)]">
                      {c.timeText}
                    </span>
                  </div>
                  <h3 className="font-display text-[15px] font-semibold leading-tight">
                    {c.practiceName}
                  </h3>
                  <p className="mt-1 truncate text-sm text-[color:var(--brand-purple)]/75">
                    {c.trainersText}
                  </p>
                  <div className="mt-3 flex items-center justify-between text-[12px]">
                    <span className="text-[color:var(--brand-purple)]/60">
                      {c.bookingsCount} записани
                    </span>
                    {c.isUpcoming ? (
                      <span className="inline-flex items-center rounded-full bg-[color:var(--brand-purple)]/15 px-2.5 py-1 font-display text-[10px] font-bold uppercase tracking-wider text-[color:var(--brand-purple)]">
                        Предстои
                      </span>
                    ) : c.unmarked > 0 ? (
                      <span className="inline-flex items-center rounded-full bg-[color:var(--brand-magenta)] px-2.5 py-1 font-display text-[10px] font-bold uppercase tracking-wider text-white">
                        {c.unmarked} необработени
                      </span>
                    ) : (
                      <span className="inline-flex items-center rounded-full bg-emerald-50 px-2.5 py-1 font-display text-[10px] font-bold uppercase tracking-wider text-emerald-700">
                        Готово
                      </span>
                    )}
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}
