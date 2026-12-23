import { randomUUID } from "node:crypto";
import type { Prisma } from "@/lib/generated/prisma/client";

/**
 * One-off events — a guest instructor, a dance night — that are neither one of
 * the studio's practices nor taught by one of its trainers.
 *
 * The event's title and price live on a `Practice` of its own
 * (`isCustomEvent`), and the guest on a `Trainer` (`isGuest`). Both are created
 * already archived, so they never reach the price list, the trainer directory
 * or the pickers, while every screen and email that names a class through
 * `practice.name` / `trainers` works for events with no special case.
 */

/** Carries a message meant for the admin, unlike an unexpected failure. */
export class CustomEventError extends Error {}

/**
 * The practice that carries this event's title and price. `classId` is the
 * class being edited, if any: a practice only it uses may be changed in place,
 * one shared with other events may not, since that would rewrite their history.
 */
export async function resolveCustomPractice(
  tx: Prisma.TransactionClient,
  input: { title: string; priceMinor: number | null; classId?: string },
): Promise<string> {
  const { title, priceMinor, classId } = input;
  const usedElsewhere = async (practiceId: string) =>
    (await tx.scheduledClass.count({
      where: { practiceId, ...(classId ? { id: { not: classId } } : {}) },
    })) > 0;

  const existing = await tx.practice.findFirst({
    where: { name: { equals: title, mode: "insensitive" } },
  });
  if (existing) {
    if (!existing.isCustomEvent) {
      throw new CustomEventError(
        `„${existing.name}“ е обикновена практика. Избери я от списъка или смени името на събитието.`,
      );
    }
    if (existing.priceMinor === priceMinor && existing.name === title) {
      return existing.id;
    }
    if (await usedElsewhere(existing.id)) {
      if (existing.priceMinor === priceMinor) return existing.id;
      throw new CustomEventError(
        "Вече има събитие със същото име и друга цена. Смени малко името.",
      );
    }
    await tx.practice.update({
      where: { id: existing.id },
      data: { name: title, priceMinor },
    });
    return existing.id;
  }

  if (classId) {
    const current = await tx.scheduledClass.findUnique({
      where: { id: classId },
      select: { practice: { select: { id: true, isCustomEvent: true } } },
    });
    if (
      current?.practice.isCustomEvent &&
      !(await usedElsewhere(current.practice.id))
    ) {
      await tx.practice.update({
        where: { id: current.practice.id },
        data: { name: title, priceMinor },
      });
      return current.practice.id;
    }
  }

  const created = await tx.practice.create({
    data: {
      name: title,
      slug: `event-${randomUUID()}`,
      priceMinor,
      isCustomEvent: true,
      archivedAt: new Date(),
    },
  });
  return created.id;
}

/** The guest's trainer row — reused when the same person comes again. */
export async function resolveGuestTrainer(
  tx: Prisma.TransactionClient,
  name: string,
): Promise<string> {
  const existing = await tx.trainer.findFirst({
    where: { name: { equals: name, mode: "insensitive" } },
    select: { id: true },
  });
  if (existing) return existing.id;
  const created = await tx.trainer.create({
    data: { name, isGuest: true, archivedAt: new Date() },
  });
  return created.id;
}
