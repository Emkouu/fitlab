import { prisma } from "@/lib/db";
import { Role, NotificationType } from "@/lib/generated/prisma/enums";
import { formatSofiaDay, formatSofiaTime } from "@/lib/format";

/** UI payment methods → human label for the admin message (all are on-site). */
const METHOD_LABEL: Record<string, string> = {
  cash: "В брой",
  subscription: "Абонаментна карта",
  multisport: "Multisport",
};

/**
 * Keep the admin bell for on-site and balance bookings. Only
 * notifyTrainersNewBooking sends the staff email for a new reservation.
 */
export async function notifyAdminsNewBooking(
  bookingId: string,
  method?: string,
): Promise<void> {
  const booking = await prisma.booking.findUnique({
    where: { id: bookingId },
    include: {
      user: { select: { fullName: true, email: true, phone: true } },
      scheduledClass: {
        include: {
          practice: { select: { name: true } },
        },
      },
    },
  });
  if (!booking) {
    console.error("[notifyAdminsNewBooking] booking not found", { bookingId });
    return;
  }

  const cls = booking.scheduledClass;
  const dateText = formatSofiaDay(cls.startAt);
  const timeText = formatSofiaTime(cls.startAt);
  // Payment label: on-site bookings carry a UI method; deposit (balance)
  // bookings consumed a prepaid deposit online; card is paid online.
  const methodLabel = method
    ? METHOD_LABEL[method] ?? method
    : booking.source === "balance"
      ? "депозит (онлайн)"
      : booking.source === "card"
        ? "карта (онлайн)"
        : "на място";
  const who =
    booking.user.fullName ??
    booking.user.phone ??
    booking.user.email ??
    "Клиент";
  const message = `Нова резервация: ${who} за ${cls.practice.name} на ${dateText} в ${timeText} ч. · плащане: ${methodLabel}.`;

  const admins = await prisma.user.findMany({
    where: { role: { in: [Role.admin, Role.super_admin] } },
    select: { id: true },
  });

  for (const admin of admins) {
    try {
      await prisma.notification.create({
        data: {
          userId: admin.id,
          type: NotificationType.new_booking,
          scheduledClassId: cls.id,
          message,
        },
      });
    } catch (err) {
      console.error("[notifyAdminsNewBooking] in-app create failed", {
        adminId: admin.id,
        bookingId,
        err,
      });
    }
  }
}
