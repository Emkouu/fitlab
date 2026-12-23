import { prisma } from "@/lib/db";
import { describeChildPickup } from "@/lib/booking/child";
import { deliverEmail } from "@/lib/email/deliver";
import { BookingConfirmation } from "@/emails/BookingConfirmation";
import {
  formatSofiaDay,
  formatSofiaTime,
  formatSofiaDateTime,
  formatEurMinor,
} from "@/lib/format";
import { depositAmountMinor } from "@/lib/deposit";
import { classPriceLabel, classPriceMinor } from "@/lib/pricing";
import { siteOrigin } from "@/lib/legal/company";


const STUDIO_ADDRESS = "ул. Патриарх Евтимий 7а, Варна";
const STUDIO_PHONE = "088 241 4863";
const LOGO_URL = process.env.NEXT_PUBLIC_APP_URL
  ? `${process.env.NEXT_PUBLIC_APP_URL.replace(/\/$/, "")}/logo.png`
  : "https://fitlabvarna.com/logo.png";

function depositStatusText(source: string, status: string): string {
  if (source === "card" && status === "paid") return "Платено онлайн";
  if (source === "balance") return "Депозитът е удържан";
  if (source === "onsite_deposit") return "Ще платиш на място";
  return "Очаква плащане";
}

/**
 * Send a one-shot booking confirmation email. Safe to call after any of:
 *   - balance/onsite booking creation (status: booked | pending_deposit)
 *   - the ECOMM return leg flipping a card booking to `paid`
 * Skips silently if no mail transport is configured or the user has no email.
 */
export async function sendBookingConfirmationEmail(
  bookingId: string,
): Promise<void> {
  const booking = await prisma.booking.findUnique({
    where: { id: bookingId },
    include: {
      user: true,
      payment: true,
      scheduledClass: {
        include: {
          practice: true,
          studio: true,
          trainers: { orderBy: { name: "asc" } },
        },
      },
    },
  });

  if (!booking) {
    console.error("[booking-confirmation] booking not found", { bookingId });
    return;
  }

  const email = booking.user.email;
  if (!email) {
    console.warn("[booking-confirmation] user has no email; skipping", {
      bookingId,
      userId: booking.userId,
    });
    return;
  }

  const cls = booking.scheduledClass;
  const dateText = formatSofiaDay(cls.startAt);
  const timeText = formatSofiaTime(cls.startAt);
  const trainersText =
    cls.trainers.length > 0 ? cls.trainers.map((t) => t.name).join(" & ") : "—";

  const accountUrl =
    (process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, "") ?? "http://localhost:3000") +
    "/account";

  // The receipt must state the amount that actually moved. For a card booking
  // that's the registered Payment; otherwise it's the deposit this class asks
  // for — the same number quoted in the booking modal.
  const transactionAmount =
    booking.payment?.amount ??
    depositAmountMinor(booking.scheduledClass, booking.scheduledClass.studio);
  // …and the date the money moved, not the date the row was created.
  const transactionDate =
    booking.payment && booking.payment.status === "paid"
      ? booking.payment.updatedAt
      : booking.createdAt;

  const reactNode = BookingConfirmation({
    greetingName: booking.user.fullName,
    practiceName: cls.practice.name,
    childName: booking.childName,
    childPickupText: describeChildPickup(booking.childPickup, booking.childPickupName),
    dateText,
    timeText: `${timeText} ч.`,
    durationMinutes: cls.durationMinutes,
    trainersText,
    studioName: cls.studio.name,
    studioAddress: STUDIO_ADDRESS,
    studioPhone: cls.studio.phone ?? STUDIO_PHONE,
    depositText: formatEurMinor(transactionAmount),
    depositStatusText: depositStatusText(booking.source, booking.status),
    cancelWindowHours: cls.studio.cancelWindowHours,
    accountUrl,
    logoUrl: LOGO_URL,
    footerSite: process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000",
    bookingReference: booking.id,
    clientName: booking.user.fullName ?? email,
    transactionDateText: formatSofiaDateTime(transactionDate),
    // Electronic-receipt extras required by the acquirer (§I.15): the site's own
    // web address, the final price of the service, and a link to the printable
    // copy of this receipt.
    siteUrl: siteOrigin(),
    classPriceText: classPriceLabel(classPriceMinor(cls.practice, cls.studio)),
    receiptUrl: `${siteOrigin()}/receipt/${booking.id}`,
    cardMask: booking.payment?.ecommCardMask ?? null,
  });

  const sent = await deliverEmail({
    to: email,
    subject: `Записан/а си! ${cls.practice.name} — ${dateText} в ${timeText}`,
    react: reactNode,
    tag: "booking-confirmation",
  });
  if (!sent.ok) {
    console.error("[booking-confirmation] not sent", {
      bookingId,
      error: sent.error,
    });
  }
}
