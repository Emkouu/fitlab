import { beforeEach, expect, it, vi } from "vitest";
import { adminAddBookingToClassAction } from "./_actions";
import { sendBookingConfirmationEmail } from "@/lib/email/sendBookingConfirmationEmail";
import { notifyTrainersNewBooking } from "@/lib/notifications/notifyTrainersNewBooking";

const { findClass, create } = vi.hoisted(() => ({
  findClass: vi.fn(),
  create: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/auth/getStaffUser", () => ({ getStaffUser: async () => ({ id: "staff" }) }));
vi.mock("@/lib/auth/getAdminUser", () => ({ getAdminUser: vi.fn() }));
vi.mock("@/lib/email/sendBookingConfirmationEmail", () => ({ sendBookingConfirmationEmail: vi.fn() }));
vi.mock("@/lib/notifications/notifyTrainersNewBooking", () => ({ notifyTrainersNewBooking: vi.fn() }));
vi.mock("@/lib/db", () => ({
  prisma: {
    scheduledClass: { findUnique: findClass },
    user: { findUnique: async () => ({ id: "client" }) },
    $transaction: async (run: (tx: unknown) => Promise<void>) => run({
      $queryRaw: async () => [{ capacity: 10 }],
      booking: { count: async () => 0, create },
    }),
  },
}));

const add = () => adminAddBookingToClassAction({ classId: "class", userId: "client" });

beforeEach(() => {
  vi.clearAllMocks();
  findClass.mockResolvedValue({ startAt: new Date(Date.now() + 3600000) });
  create.mockResolvedValue({ id: "booking" });
});

it("confirms a manual booking to the client and trainer", async () => {
  expect((await add()).ok).toBe(true);
  expect(sendBookingConfirmationEmail).toHaveBeenCalledExactlyOnceWith("booking");
  expect(notifyTrainersNewBooking).toHaveBeenCalledExactlyOnceWith("booking");
});

it("skips client confirmation for historical attendance", async () => {
  findClass.mockResolvedValue({ startAt: new Date(0) });
  expect((await add()).ok).toBe(true);
  expect(sendBookingConfirmationEmail).not.toHaveBeenCalled();
});

it("does not confirm a duplicate", async () => {
  create.mockRejectedValueOnce({ code: "P2002" });
  expect((await add()).ok).toBe(false);
  expect(sendBookingConfirmationEmail).not.toHaveBeenCalled();
  expect(notifyTrainersNewBooking).not.toHaveBeenCalled();
});

it("keeps the booking and notifies the trainer if confirmation fails", async () => {
  vi.mocked(sendBookingConfirmationEmail).mockRejectedValueOnce(new Error("offline"));
  expect((await add()).ok).toBe(true);
  expect(notifyTrainersNewBooking).toHaveBeenCalledWith("booking");
});
