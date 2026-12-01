import Image from "next/image";
import Link from "next/link";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { getStaffUser } from "@/lib/auth/getStaffUser";
import { BookingStatus } from "@/lib/generated/prisma/enums";
import { ACTIVE_BOOKING_STATUSES } from "@/lib/booking";
import { Heartbeat } from "@/app/_components/Heartbeat";
import { formatSofiaDay, formatSofiaTime } from "@/lib/format";
import { AdminBreadcrumb } from "../_components/AdminBreadcrumb";
import {
  AttendanceClassList,
  type AttendanceClassRow,
} from "./_components/AttendanceClassList";

export const dynamic = "force-dynamic";

export const metadata = { title: "FitLab Varna — Присъствия" };

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

const UNMARKED_STATUSES = [
  BookingStatus.booked,
  BookingStatus.pending_deposit,
  BookingStatus.paid,
];

export default async function AdminAttendanceIndexPage() {
  const admin = await getStaffUser();
  if (!admin) redirect("/schedule");

  const now = new Date();
  const pastCutoff = new Date(now.getTime() - THIRTY_DAYS_MS);

  // Past and upcoming are loaded SEPARATELY. One newest-first query capped at
  // 120 used to be filled entirely by the month staff schedule ahead, so a
  // class that started minutes ago — the one that needs marking — fell off
  // the end and vanished.
  const include = {
    practice: { select: { name: true } },
    trainers: { orderBy: { name: "asc" as const }, select: { name: true } },
    _count: {
      select: {
        bookings: { where: { status: { in: ACTIVE_BOOKING_STATUSES } } },
      },
    },
  };
  const [past, upcoming] = await Promise.all([
    prisma.scheduledClass.findMany({
      where: { startAt: { gte: pastCutoff, lte: now }, cancelledAt: null },
      include,
      orderBy: { startAt: "desc" },
      take: 150,
    }),
    prisma.scheduledClass.findMany({
      where: { startAt: { gt: now }, cancelledAt: null },
      include,
      orderBy: { startAt: "asc" },
      take: 150,
    }),
  ]);
  const classes = [...past, ...upcoming];

  // One grouped count instead of a query per class.
  const unmarkedGroups = await prisma.booking.groupBy({
    by: ["scheduledClassId"],
    where: {
      scheduledClassId: { in: classes.map((c) => c.id) },
      status: { in: UNMARKED_STATUSES },
    },
    _count: { _all: true },
  });
  const unmarkedByClass = new Map(
    unmarkedGroups.map((g) => [g.scheduledClassId, g._count._all]),
  );
  const byClass = classes.map((c) => ({
    ...c,
    unmarked: unmarkedByClass.get(c.id) ?? 0,
  }));

  const rows: AttendanceClassRow[] = byClass.map((c) => ({
    id: c.id,
    startAtISO: c.startAt.toISOString(),
    dayText: formatSofiaDay(c.startAt),
    timeText: formatSofiaTime(c.startAt),
    practiceName: c.practice.name,
    trainersText: c.trainers.map((t) => t.name).join(" & ") || "—",
    bookingsCount: c._count.bookings,
    unmarked: c.unmarked,
    isUpcoming: c.startAt.getTime() > now.getTime(),
  }));

  return (
    <main className="mx-auto w-full max-w-[440px] px-5 pb-12 pt-6 font-sans text-[color:var(--brand-ink)]">
      <header className="mb-7">
        <div className="flex items-center justify-center">
          <Link href="/" className="hover:opacity-80 transition-opacity">
            <Image
              src="/logo.png"
              alt="FitLab Varna"
              width={180}
              height={90}
              priority
              className="h-16 w-auto"
            />
          </Link>
        </div>
        <Heartbeat className="mx-auto mt-2 h-3 w-40 opacity-90" />
      </header>

      <AdminBreadcrumb parentLabel="Admin" parentHref="/admin" />

      <div className="mb-5 mt-2 flex items-baseline justify-between">
        <h1 className="font-display text-2xl font-bold tracking-tight">
          Присъствия
        </h1>
      </div>

      <p className="mb-5 text-sm text-[color:var(--brand-purple)]/70">
        Класът минава в „Минали“ в момента, в който започне — оттам се
        отбелязват присъствията.
      </p>

      <AttendanceClassList rows={rows} nowISO={now.toISOString()} />
    </main>
  );
}
