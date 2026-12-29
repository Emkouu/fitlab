import { expect, it, vi } from "vitest";
import { deliverEmail } from "@/lib/email/deliver";
import { notifyAdminsNewBooking } from "./notifyAdminsNewBooking";
import { notifyTrainersNewBooking } from "./notifyTrainersNewBooking";

const { findBooking, createBell } = vi.hoisted(() => ({
  findBooking: vi.fn(),
  createBell: vi.fn(),
}));

vi.mock("@/lib/email/deliver", () => ({ deliverEmail: vi.fn() }));
vi.mock("@/lib/db", () => ({
  prisma: {
    booking: { findUnique: findBooking },
    user: {
      findMany: async () => [
        { id: "admin", email: "admin@example.com" },
        { id: "coach", email: "coach@example.com" },
      ],
    },
    notification: { create: createBell },
  },
}));

it.each([
  { trainers: ["coach", "second"], expected: ["coach", "second"] },
  { trainers: [], expected: [] },
])("emails only assigned trainers ($trainers), keeping both admin bells", async ({ trainers, expected }) => {
  vi.clearAllMocks();
  findBooking.mockResolvedValue({
    source: "balance",
    user: { fullName: "Клиент" },
    scheduledClass: {
      id: "class",
      startAt: new Date(),
      practice: { name: "Пилатес" },
      trainers: trainers.map(name => ({ name, user: { email: name + "@example.com" } })),
    },
  });

  await notifyAdminsNewBooking("booking");
  await notifyTrainersNewBooking("booking");

  expect(createBell.mock.calls.map(([row]) => row.data.userId)).toEqual(["admin", "coach"]);
  expect(vi.mocked(deliverEmail).mock.calls.map(([mail]) => mail.to))
    .toEqual(expected.map(name => name + "@example.com"));
});
