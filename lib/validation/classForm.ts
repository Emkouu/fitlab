import { z } from "zod";
import { sofiaToUtc } from "../format/sofiaTime";

/**
 * Minimum lead time (ms) between "now" and the class start. Gives the admin
 * a few minutes to save without racing the validator, and avoids accidentally
 * scheduling classes that have already begun.
 */
const MIN_LEAD_MS = 30 * 60 * 1000;

/**
 * Zod schema for class form validation.
 * Validates all required fields for creating or editing a scheduled class.
 *
 * The date+time combination is checked against Europe/Sofia local time: the
 * class start (date at the chosen time, interpreted as Sofia local) must be
 * at least 30 minutes in the future. Today is a valid date as long as the
 * resulting moment is far enough ahead.
 */
export const classFormSchema = z
  .object({
    classId: z.string().optional(), // empty string or omitted = create, non-empty = edit
    date: z.date(),
    time: z
      .string()
      .regex(/^\d{2}:\d{2}$/, "Time must be in HH:mm format (00:00–23:59)"),
    duration: z.enum(["45", "55", "60", "70", "80", "90", "100", "120"]),
    /** Required unless `isCustomEvent` — checked in superRefine below. */
    practiceId: z.string(),
    trainerIds: z.array(z.string()).max(2, "Maximum two trainers allowed"),
    /** One-off event outside the studio's practices: it brings its own title,
     *  price and (usually) a guest instructor. See lib/schedule/customEvent.ts. */
    isCustomEvent: z.boolean().optional(),
    customTitle: z
      .string()
      .trim()
      .max(80, "Името е твърде дълго (макс. 80 знака).")
      .optional(),
    guestTrainerName: z
      .string()
      .trim()
      .max(80, "Името е твърде дълго (макс. 80 знака).")
      .optional(),
    /** Empty = the studio's class price; "0" = a donation of the guest's choice. */
    priceEur: z
      .string()
      .regex(/^(\d+(\.\d{2})?)?$/, "Въведи сума като 12 или 12.50, или остави празно.")
      .optional(),
    capacity: z
      .number()
      .int("Capacity must be a whole number")
      .min(1, "Capacity must be at least 1")
      .max(50, "Capacity cannot exceed 50"),
    /**
     * Per-class deposit override. EMPTY means „inherit Studio.defaultDeposit"
     * — the normal case — so the field is optional and only validated when the
     * admin actually types an amount.
     */
    depositEur: z
      .string()
      .regex(
        /^(\d+(\.\d{2})?)?$/,
        'Deposit must be a valid EUR amount (e.g., "20", "20.00", "0.50") or empty',
      )
      .optional()
      .default(""),
    isSpecialEvent: z.boolean().default(false),
    eventNotes: z.string().optional(),
    /** Promo image URL for the „Събития" screen (special events only). */
    imageUrl: z
      .string()
      .url("Невалиден URL адрес")
      .optional()
      .or(z.literal("")),
    recurrence: z
      .object({
        weekdays: z.array(z.number().int().min(0).max(6)).min(1),
        endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      })
      .optional(),
  })
  .superRefine((value, ctx) => {
    const issue = (path: string, message: string) =>
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: [path], message });

    if (value.isCustomEvent) {
      if (!value.customTitle) issue("customTitle", "Въведи име на събитието.");
      const instructors =
        value.trainerIds.length + (value.guestTrainerName ? 1 : 0);
      if (instructors === 0) {
        issue("guestTrainerName", "Въведи гост инструктор или избери треньор.");
      } else if (instructors > 2) {
        issue("guestTrainerName", "Най-много двама водещи.");
      }
    } else {
      if (!value.practiceId) issue("practiceId", "Practice is required");
      if (value.trainerIds.length === 0) {
        issue("trainerIds", "At least one trainer is required");
      }
    }

    // Only meaningful if time has the expected shape; the field-level regex
    // will already raise its own error otherwise.
    if (!/^\d{2}:\d{2}$/.test(value.time)) return;

    const startAtUtc = sofiaToUtc(value.date, value.time);
    const earliest = new Date(Date.now() + MIN_LEAD_MS);
    if (startAtUtc < earliest) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["time"],
        message: "Часът трябва да е поне 30 минути в бъдещето.",
      });
    }
  });

/**
 * TypeScript type inferred from the Zod schema.
 * Use this for form state and server action arguments.
 */
export type ClassFormInput = z.infer<typeof classFormSchema>;
