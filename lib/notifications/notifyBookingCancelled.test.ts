import { beforeEach, expect, it, vi } from "vitest";
import { deliverEmail } from "@/lib/email/deliver";
import { notifyBookingCancelled } from "./notifyBookingCancelled";

const { findBooking, findAdmins, createBell } = vi.hoisted(() => ({
  findBooking: vi.fn(),
  findAdmins: vi.fn(),
  createBell: vi.fn(),
}));

vi.mock("@/lib/email/deliver", () => ({ deliverEmail: vi.fn() }));
vi.mock("@/lib/db", () => ({
  prisma: {
    booking: { findUnique: findBooking },
    user: { findMany: findAdmins },
    notification: { create: createBell },
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
  findAdmins.mockResolvedValue([
    { id: "admin", email: "admin@example.com" },
    { id: "coach", email: "coach@example.com" },
  ]);
});

async function cancel(emails: (string | null)[], byAdmin = false) {
  findBooking.mockResolvedValue({
    user: { id: "client", email: "client@example.com" },
    scheduledClass: {
      id: "class",
      startAt: new Date(),
      practice: { name: "Пилатес" },
      studio: { name: "FitLab" },
      trainers: emails.map(email => ({ user: email ? { email } : null })),
    },
  });
  await notifyBookingCancelled("booking", { byAdmin, depositReturned: true });
  return vi.mocked(deliverEmail).mock.calls.map(([mail]) => mail.to);
}

it("emails only the client and assigned coaches while retaining admin bells", async () => {
  expect(await cancel(["coach@example.com", "second@example.com", null]))
    .toEqual(["client@example.com", "coach@example.com", "second@example.com"]);
  expect(createBell.mock.calls.map(([row]) => row.data.userId))
    .toEqual(["client", "admin", "coach"]);
});

it("never falls back to admin email when no coach is linked", async () => {
  expect(await cancel([])).toEqual(["client@example.com"]);
});

it("reaches the coach even without admins and avoids duplicate copies", async () => {
  findAdmins.mockResolvedValue([]);
  expect(await cancel(["client@example.com", "coach@example.com", "coach@example.com"]))
    .toEqual(["client@example.com", "coach@example.com"]);
});

it("keeps admin-initiated cancellations client-only", async () => {
  expect(await cancel(["coach@example.com"], true)).toEqual(["client@example.com"]);
});
