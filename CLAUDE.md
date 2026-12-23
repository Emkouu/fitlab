@AGENTS.md

# FitLab — Project Memory

Mobile-first booking app for a premium yoga/fitness studio. API-first so a future RN app reuses the backend. **Build MVP only — do not start Phase 2 work.** Full spec in [SPEC.md](SPEC.md).

## Tech stack (§3)

- **Next.js 16 (App Router)** — frontend + API routes (no separate backend).
- **TypeScript** everywhere.
- **TailwindCSS + shadcn/ui**. Framer Motion only for key transitions. Mobile-first, design at 380px first.
- **React Hook Form + Zod**; Zod schemas **shared** between client and API (reusable by future RN app).
- **TanStack Query** for server state; **Zustand** only for trivial UI state — never duplicate server data.
- **Prisma + PostgreSQL**.
- **Supabase Auth** — phone/SMS OTP primary, email magic link fallback. JWT sessions. Requires an SMS gateway (Twilio/MessageBird) — per-message cost.
- **Fibank ECOMM (виртуален ПОС)** — the card provider for the one-off deposit. See „Card payments" below. Stripe has been removed entirely.
- **Supabase Storage** — trainer photos.
- **Deploy:** a Hetzner box behind HestiaCP (static outbound IP for the Fibank virtual POS) + Supabase (DB/auth/storage). Deploy is `ssh root@<IP> /opt/fitlab/deploy.sh`: it resets to `origin/main`, runs `npx prisma migrate deploy`, builds, restarts — so a migration only has to be pushed to `main`, never applied by hand. Runbook in `fitlab-hetzner-migration.md` §11.

## Data model (§4)

- **Studio** — id, name, slug. Keep `studioId` FK on classes now (multi-location is Phase 2).
- **Practice/Category** — class type (Виняса Флоу, Пилатес, Хатха, Ин, Терапевтична, Тай Чи…). One→many ScheduledClasses.
- **Trainer** — id, name, photo, bio, specialties. **Many-to-many** with classes (some classes have two trainers).
- **Archiving, not deleting.** `Practice.archivedAt` / `Trainer.archivedAt`: a practice the studio no longer offers or a trainer who left is archived — hidden from every public screen and the admin lists/pickers (edit screens still show what the record already uses), while past classes, bookings and deposit history stay. The admin „Изтрий" archives when there is any past class, hard-deletes only with no history, and refuses while upcoming classes exist. Every new public or picker query on these two models needs `where: { archivedAt: null }`.
- **One-off events** („Събитие извън практиките" in the class form) — a guest class that is no practice of ours, led by someone who is not our trainer. Title and price live on a hidden `Practice` (`isCustomEvent`), the guest on a hidden `Trainer` (`isGuest`), both created already archived by `lib/schedule/customEvent.ts`, so every screen and email keeps reading `practice.name` / `trainers`. Always `isSpecialEvent`. Never un-archive these rows or list them as practices/trainers. A price of **0 reads „Свободно дарение"** — show class prices through `classPriceLabel()`, not `formatEurMinor()`.
- **ScheduledClass** — start datetime, **duration minutes stored explicitly** (varies 45–240, never assume), practiceId, studioId, **capacity** (our addition, not in export), `depositAmount` (nullable per-class override), isSpecialEvent, eventNotes.
- **Booking** — userId, scheduledClassId, status, createdAt, cancelledAt, paymentId (nullable), source (`card` | `onsite_deposit` | `balance`). **Partial unique index** on `(userId, scheduledClassId)` WHERE `status != 'cancelled'` — lets a user re-book a class after cancelling it.
- **Payment** — ECOMM transaction fields (`ecommTransId`, result, RRN, card mask, refund), amount, currency (`EUR`), status. The `stripe*` columns remain only for rows from the removed Stripe integration. Every paid booking has one.
- **User/Role** — enum `super_admin | admin | coach | member`. User may also link to a Trainer. Verified phone. Carries `depositBalance Int @default(0)` — the standing deposit in EUR cents, i.e. the amount the client actually paid.
- **Phase 2 stubs (table-ready, unused):** Membership/Pass, Waitlist, Notification, RecurringRule.

**Booking statuses:** `booked`, `pending_deposit`, `paid`, `attended`, `no_show`, `cancelled`.
**Active (counts against capacity):** `booked`, `pending_deposit`, `paid`, `attended`. `cancelled`/`no_show` free the spot.
**Remaining spots:** `capacity − count(active bookings)`, computed.

**Prisma client** is generated in `lib/generated/prisma` (not `node_modules`). Import from `@/lib/generated/prisma`.

**Prisma 7 client requires a Driver Adapter** — no URL-string constructor. Instantiate via `@prisma/adapter-pg`:
```ts
const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL });
const prisma = new PrismaClient({ adapter });
```
Runtime app code uses `DATABASE_URL` (Supabase pooler, port 6543). Migrations and the seed use `DIRECT_URL` (direct, port 5432) — wired via `prisma.config.ts`.

## Booking engine rules (§5)

Pure tested functions in `/lib`, separate from API routes (reusable by RN + cron). Test: full class, duplicate, concurrent, cancel-in-window, cancel-late, no-show burn.

1. **No overbooking.** Capacity check + insert must be **atomic** — one DB transaction with row-level lock (`SELECT … FOR UPDATE`) or conditional insert. Never read-count-then-insert.
2. **No duplicates** — rely on the partial unique index on `(userId, scheduledClassId)` WHERE `status != 'cancelled'`; show "вече си записан" on violation. The partial predicate lets a user re-book the same class after cancelling.
3. **Deposit is a ONE-OFF standing guarantee, not a per-booking fee** (`lib/deposit.ts`). Paid once — at the studio (an admin records it) or online by card — onto `User.depositBalance`; it is what makes online reserving possible and **stays** on the profile. Booking requires the balance to cover the class's deposit but **never debits it**. Source → initial status:
   - `card`    → `booked` → Fibank ECOMM (`/pay/<id>` → bank) → the return leg flips to `paid` **and records the deposit on the profile** (in `settleEcommPaymentForBooking`'s transaction, at `payment.amount` — what the bank actually took — conditional on `depositBalance < payment.amount` so replays and repeat card bookings can't stack two).
   - `balance` → `booked` (instant; the standing deposit backs it, no debit).
   - `onsite_deposit` → `pending_deposit` (paid in cash on arrival).
   - Spot is held in all three cases.
   - The **class fee** is a separate thing, always settled on site. The client picks an intended method in the booking modal (`subscription | cash | multisport`, see `lib/payments/classFeeMethods.ts`), persisted on `Booking.onsiteMethod`; staff confirm or correct it in Attendance.
4. **JIT abandoned-checkout sweep.** `createBooking` opportunistically cancels stale card holds on the same class inside the row-locked transaction: `source=card` AND `status=booked` AND no paid `Payment` AND `createdAt < now − 15min`. On-site and balance bookings are never swept.
5. **Cancellation:** studio config `cancelWindowHours` (default **4** in MVP). Before (start − window) → cancel clean, **deposit stays** (nothing to refund — it was never debited). After → `cancelled` + **burn the deposit** via `burnDeposit()`, whatever the source: the burn asks whether the client holds a standing deposit, not how the booking was made (a deposit paid in cash at the desk is just as real as a card one). A client with `depositBalance = 0` — the first-visit path — loses nothing. Admin can pass `overrideRefund` to skip the burn.
6. **Attendance:** staff sets `attended` (with the class-fee method) or `no_show`.
   - `attended` → deposit **untouched**, stays for the next booking.
   - `no_show`  → burn the deposit, once (guarded on `previousStatus` + the ledger's own claim).
   - Correcting a `no_show` back to `attended` **restores exactly what was burned**, so a mis-tap never costs the client money.
   - The engine only returns verdicts + `previousStatus`; the money moves in `app/admin/attendance/_actions.ts`.

## Roadmap (§9) — commit after each step

1. Scaffold: Next.js 16 + TS + Tailwind + shadcn; Prisma → Postgres.
2. Schema: §4 in `schema.prisma`; migrate; seed ~3 days of real export.
3. Public schedule: Agenda first, then Weekly grid; read-only, no auth.
4. Auth: SMS OTP primary + email magic-link fallback; route guard; redirect.
5. **Booking engine (`/lib`) + tests** — pure functions, fully tested, *before any booking UI*.
6. Booking UI: „Избор" sheet → deposit path; capacity + duplicate handling live.
7. Card deposit through the Fibank virtual POS → `paid`; on-site → `pending_deposit`.
8. Staff attendance: attended/no_show + deposit-burn.
9. Profile: my bookings + deposit history.
10. Polish: Framer transitions, view toggle, empty/full states, „Класът е пълен".

After step 10, MVP done. Only then consider Phase 2.

## Legal identity + policies

- The trader and GDPR controller is **ФИЗИОЛАЙФ 22 ЕООД (ЕИК 207009324)**; „FitLab Varna" is only a trade name. All of it lives in `lib/legal/company.ts` (`COMPANY`, `ACQUIRER`, `PROCESSORS`, `DPA`, `CPC`, `POLICIES_LAST_UPDATED`) — never hardcode the company anywhere else. Bump `POLICIES_LAST_UPDATED` on every policy edit.
- `/policies` renders five anchored sections: Търговец, Поверителност (GDPR Art. 13 disclosure set), Плащания и депозити (virtual POS), Общи условия, Бисквитки. Studio-specific numbers (address, phone, `cancelWindowHours`, the deposit) all come from the DB.
- Online card deposits go through the **виртуален ПОС на Първа инвестиционна банка АД (Fibank)** — card data never touches our servers.
- Trader identity must stay permanently accessible: landing-page footer line + electronic receipt („Търговец" row in `emails/BookingConfirmation.tsx`).
- `/policies` sections were rewritten for the acquirer's 07.08.2026 letter — see `fitlab-fibank-integration.md` for the requirement→location map. Anything the bank is told must stay true in the code.

## Class price

`Studio.defaultClassPrice` (€10) with an optional `Practice.priceMinor` override, resolved **only** through `classPriceMinor()` in `lib/pricing.ts`. Never read either column directly. The acquirer requires the final price of the service to be visible at every step that leads to a transaction, so it appears on the schedule card, in the booking modal, on `/pay`, on the receipt and in `/policies#prices`. Editable in Админ → Настройки and Админ → Практики.

## Deposit amount

Configurable, and shaped exactly like „Class price". Resolve **only** through `depositAmountMinor(scheduledClass, studio)` in `lib/deposit.ts` — never read either column directly:

1. `ScheduledClass.depositAmount` — per-class override, **NULL by default** (the „Депозит" field on the admin class form; empty = inherit).
2. `Studio.defaultDeposit` — the studio-wide amount, editable in Админ → Настройки. This is the knob for everyday changes.
3. `FALLBACK_DEPOSIT_MINOR` (€10) — last resort, so an amount is never missing from a screen that leads to a card transaction.

A stored **0 is a real amount** (a class needing no guarantee), not „unset"; only NULL falls through. `startEcommPaymentForBooking` refuses a 0-deposit card payment rather than registering a zero-amount transaction with the bank.

`User.depositBalance` holds **the amount the client actually paid**, in cents — deliberately not a count times a fixed unit, since with a configurable amount „two deposits" has no single value and a client who paid before a change still holds what they paid. So:

- **Burn** (`burnDeposit` in `lib/payments/depositLedger.ts`) consumes the whole standing deposit and records it on `Booking.depositBurnedMinor`; **restore** gives back exactly that. It does not look at `Booking.source` — only at whether the client has a deposit standing (see the verdict table below). Never subtract the class's amount — a client holding €10 against a class since raised to €20 would fail a `gte` guard and silently burn nothing.
- Both are idempotent through the `depositBurnedMinor` claim, so a double tap or replayed action moves money once. The three callers (attendance, admin cancel, client cancel) go through the ledger; none of them does its own arithmetic.
- The admin ± control records the studio-level amount (`studioDepositAmountMinor()`) or clears it. Admin screens show money, not a count.

## Card payments — Fibank ECOMM

- Client: `lib/payments/ecomm/` — `protocol.ts` (pure, tested: response parsing, EUR=978, amount formatting, BG→latin transliteration of `description`, IPv4 normalisation), `client.ts` (mutual-TLS POST via `node:https` + the four commands), `config.ts` (endpoints + PKCS#12 keystore from env; never throws at import).
- Flow: `bookClassAction(source: "card")` → `startEcommPaymentForBooking` registers `command=v` and stores `Payment.ecommTransId` → the client is sent to `/pay/<bookingId>`, which **POSTs** `trans_id` to ClientHandler (a POST is mandatory) → the bank returns the client to `/api/payments/ecomm/return` or `/fail` → `settleEcommPaymentForBooking` asks `command=c` and writes the result.
- **`RESULT` is the only field that decides success** (manual §4.2); `RESULT_CODE` and `3DSECURE` are informational. Every returned field is preserved on `Payment.ecomm*`, and a retry after a decline archives the superseded attempt into `Payment.ecommHistory` (append-only) before reusing the row — the manual requires every response to survive, and ECOMM refuses a second attempt on a spent `trans_id`, so retries always mean a fresh transaction.
- The return URLs are registered with the bank verbatim and **must never carry query parameters**. The booking is identified by the `ecomm_booking` cookie (`SameSite=None; Secure`, since the bank POSTs cross-site) with the `booking_id` form field as fallback.
- The card charge is the deposit resolved by **`depositAmountMinor()`** for that class (see „Deposit amount" below) — the same number quoted in the booking modal and on `/pay`. Never charge anything else.
- A settled payment tells the studio: `settleEcommPaymentForBooking` calls `notifyAdminsCardPayment()` on the `paid` transition only (bell + one email with amount, card mask, `TrnID`, RRN, approval code). The other client paths notify at booking time; the card path deliberately waits for the bank, so an admin never hears about a payment that was refused.
- Refunds go back **only** to the same card (`lib/payments/refundCardPayment.ts`, `command=k`). Payments with no `ecommTransId` (rows left from the removed Stripe integration) are reported as `unsupported` rather than silently marked refunded.
- **Stripe is gone** — `lib/stripe.ts`, `createCheckoutForBooking.ts`, `/api/stripe/webhook` and the `stripe` dependency were deleted. Its `Payment.stripe*` columns stay for historical rows. Never reintroduce a module that throws at import over a missing key: that is what broke the production build.
- **Neither gateway carries a certificate for the public host we dial**, and both chain to the bank's private CA. So `client.ts` does two things, never `rejectUnauthorized: false`:
  - pins the bank's CA — `FIBANK_CA_PEM` in `fibankCa.ts` (`CS ROOT` + `LOCAL CA`, appended to `tls.rootCertificates`). `CS ROOT` is the one the bank shipped inside our keystore, so the anchor arrived out of band; `LOCAL CA` is trusted only because it verifiably signed that `CS ROOT`. Public certs, kept in the repo — not in env, so the server can't be talked into a different anchor.
  - checks the hostname against the name each gateway really presents — `isFibankTestCertificate()` / `isFibankProductionCertificate()` in `protocol.ts` (`eur-3ds-ecomm-test.int.fibank.bg`, `3ds-v2-ecomm-prod.int.fibank.bg`). Exact per-name match; anything else gets Node's error unchanged.
  - The bank has been asked for certificates valid for `mdpay.fibank.bg` / `mdpay-test.fibank.bg`; when they arrive both name lists can go.
- **`language=default`** on `command=v`, per the acquirer's explicit instruction — not a locale like `bg`. The page's Bulgarian wording comes from the template we submitted (`fibank/cardinfo_bg.mustache.html`), not from this parameter.
- Env: `ECOMM_ENVIRONMENT`, `ECOMM_CERT_PFX_BASE64`, `ECOMM_CERT_PASSWORD`, optional `ECOMM_MERCHANT_URL` / `ECOMM_CLIENT_URL`. Merchant ID `000001512278900` for both environments; the keystore is base64 in env, never a file in the repo (`*.pkcs12` is gitignored). The **production** keystore (valid 13.08.2026–12.08.2028) replaced the first one on 13.08.2026 — details in `fitlab-fibank-integration.md` §B3.1.
- ⚠️ Vercel has no static outbound IP; if the bank requires an IP whitelist the calls need a fixed-IP proxy. Open decision — see `fitlab-fibank-integration.md` §B1.

## Profile completeness

Name **and** phone are required, and required *every time* — `isProfileComplete()` in `lib/auth/profileComplete.ts` is the single definition. Onboarding used to be a suggestion (the redirect fired only right after the OTP, and only looked at `fullName`), so closing that tab left a registered client with no name and no phone. The check now runs in `/api/auth/sync`, in `app/onboarding/page.tsx`, on `/schedule` (carrying `?openBooking` through so „Избор" still resumes), and in `bookClassAction` (`reason: "profile_incomplete"`) — the one place where it would otherwise cost a spot.

## First visit without a deposit

A client who has **never booked anything** may reserve once without paying: the „Идвам за първи път" checkbox in the booking modal → `source=onsite_deposit` → `pending_deposit`, deposit collected at the desk. Nobody should be asked for €10 before seeing the room.

- Eligibility is `isFirstVisitEligible(bookingsEver)` in `lib/booking/firstVisit.ts` — `bookingsEver === 0` over **every** status, so the privilege is once-only with no second column to keep in sync, and cancel-then-rebook earns nothing.
- `bookClassAction` re-checks it, and this is now the **only** way a client can reach `onsite_deposit`. Before the gate the source was simply never offered by the UI; anyone posting it by hand could reserve forever without a deposit.
- Recorded on `Booking.isFirstVisit`, shown as a „Първо посещение" badge in Attendance so staff explain the deposit and collect it. Admin-created bookings write their rows directly and are unaffected.

## Unfinished card deposits

`isUnfinishedCardDeposit()` in `lib/booking/unfinishedDeposit.ts`: `source=card` AND `status=booked` AND the linked `Payment` is not `paid`. Distinct from `pending_deposit`, which is a client who *chose* to pay at the desk and is expected to walk in.

Такива редове се показват **отделно** in `/admin/attendance/[classId]` — „Недовършени плащания на депозит (N)" — and are excluded from „Записани (N)", which used to count them and make a class look fuller than it was. The spot itself is not leaked: `createBooking`'s JIT sweep reclaims holds older than 15 minutes when the next client books that class.

They also get one nudge by email — see „Email reminders".

## Terms consent

`bookClassAction` refuses any booking without `acceptTerms === true` (all sources, not just `card`) and stamps `Booking.termsAcceptedAt` + `termsVersion` (= `POLICIES_LAST_UPDATED`) inside the engine's transaction. The checkbox in the booking modal is never pre-ticked, and it gates the button that leads to the bank's card-data page.

## Public schedule visibility window

Staff schedule a whole month ahead; **clients only see a rolling 7 days — today + the next 6 Sofia days**. Each weekday appears exactly once in the window, so nobody can look at „събота", book, and land on *next* week's Saturday.

- Single source of truth: `lib/schedule/publicWindow.ts` (`PUBLIC_WINDOW_DAYS`, `publicWindowEndKey`, `publicWindowEndExclusive`, `isWithinPublicWindow`) + tests.
- Applied to `/schedule` only: the agenda query, `getClassesForMonth` (days outside the window come back empty), and the Месец grid (out-of-window days inert/no dots, next-month arrow disabled).
- `/admin/**` is **not** windowed — staff keep the full month.
- **Special events are exempt.** `/events` lists them however far out they are, and `?openBooking=<id>` resolves server-side (`loadDeepLinkRow` in `app/schedule/page.tsx`) so an out-of-window event still opens its booking modal. Regular classes can only be deep-linked inside the window.
- **`?openBooking=<id>` is a shareable link, not only a post-login resume.** It opens the booking sheet for signed-out visitors too — confirming there returns `unauthenticated` and bounces to `/login?next=…` carrying the same deep link, so the visitor lands back on that class after the OTP. Staff copy it from Админ → График („Копирай линк за записване" on each class, `ScheduleList.tsx`), which warns when a regular class sits outside the window and the link would open the schedule without the sheet.

## Booking flow reference (steps 4–6)

Design intent for the „Избор" tap → confirmation flow. Do **not** build any of this until we reach those roadmap steps; this note exists so the visual reference isn't lost.

- Tapping „Избор" opens a **„Запазване на място"** modal/sheet.
- The modal shows class details: **studio, practice, date, time, duration**. (Trainer name optional; reuse what the card already shows.)
- **No deposit on the profile** → the modal explains the one-off deposit („Депозитът в размер на 10,00 € се заплаща еднократно…") + „плати депозит в студиото" nudge, and Потвърди stays disabled.
- **Deposit already on the profile** → **no deposit copy at all**; instead „Избери как ще заплатиш тренировката" (Абонаментна карта / В брой / Multisport), required before Потвърди enables.
- Visible **cancellation rules** under the choice: отписване ≥ studio.`cancelWindowHours` (default **4h** in MVP) → депозитът остава; later → усвоява се; **неявяване усвоява депозита**.
- Primary action: **Потвърди**. Spot is held the moment the booking row is created (see SPEC §5 atomicity + unique-key rules).

**Auth is SMS OTP, no passwords (D2).** The reference system we're looking at has password fields and an all-at-once registration step — **do not copy that**. Our model is:

- Not logged in → tap „Избор" → SMS OTP screen → on success, the same „Запазване на място" modal opens with the user already authenticated.
- Logged in → modal shows class details + deposit choice + Потвърди. **No password input. No email-and-password form. No combined "register + book" screen.**

Phone (E.164) is the only login identifier; email is a magic-link fallback configured later, never collected in the booking modal.

### Verdict vs money action (steps 7–8)

The booking engine in `lib/booking/` returns booleans — `depositForfeited` from `cancelBooking`, `depositBurned` + `previousStatus` from `markAttendance` — **without touching money**. They are *verdicts*, not actions.

Because the deposit is never debited at booking time, the only money action is the **burn** (and its undo):

| standing deposit   | verdict = false (timely cancel / attended) | verdict = true (late cancel / no-show) |
|--------------------|--------------------------------------------|----------------------------------------|
| `depositBalance > 0` | nothing — deposit stays on the profile    | consume the standing deposit, recorded on the booking |
| `depositBalance = 0` | nothing                                   | nothing — there was never a deposit to take |

`Booking.source` is **not** in this table any more, and `burnDeposit` no longer reads it. The old rule („`card`/`balance` only") was a proxy for „was a deposit ever recorded", true only while the card was the single way one could reach a profile. An admin recording a deposit paid in cash, and staff adding a walk-in from Attendance (which writes `onsite_deposit`), broke that pairing: the client held a real guarantee and a no-show quietly took nothing, so the money never reached „Усвоени депозити" either. The burn asks the honest question instead — does this client have a deposit standing? — and `depositBalance = 0` is what answers „no" for the „първо посещение" client. Cash for the class fee is still settled in the room; that is a separate thing.

Burns are **idempotent by construction**: `markAttendanceAction` burns only when `previousStatus !== no_show`, restores when a `no_show` is corrected to `attended`, and `lib/payments/depositLedger.ts` claims `Booking.depositBurnedMinor` before any balance moves, so a replay is a no-op. A studio-side class cancellation never burns anything.

Implication: the refund logic lives in `lib/payments/refundCardPayment.ts` and gates on `source === "card"` before doing anything. The engine never talks to the bank.

## Phase 2 — admin routes

- All admin tooling lives under `/admin/**` and is gated by `getAdminUser()` (role ∈ `{admin, super_admin}`); destructive operations (cancel class, refund all, delete trainer, super-admin role grants, edit studio config) require **`super_admin`** only. Admin pages re-check the role server-side on every request — never trust the client, never trust middleware alone.
- Admin server actions live in `app/admin/_actions.ts` and must (a) call `getAdminUser()` first, (b) validate input with a Zod schema from `lib/validation/`, (c) keep network I/O (card refunds to the bank) **outside** Prisma `$transaction` blocks.
- `/admin` is in `PROTECTED_PREFIXES` in `lib/supabase/middleware.ts` so anonymous visitors are bounced to `/login` before any Prisma query runs.
- **Attendance lives at `/admin/attendance`** (Phase 2b — Step 15). The old `/staff` routes are removed; the proxy/middleware redirects `/staff*` → `/admin/attendance*` for any saved bookmarks.
- **Coach panel.** The `coach` role gets a REDUCED `/admin` panel via `getStaffUser()` (`lib/auth/getStaffUser.ts`, role ∈ {admin, super_admin, coach}): schedule **view-only** (`readOnly` prop hides edit/cancel/delete), attendance marking (page + `markAttendanceAction` are staff-gated), and client list + **add client** (`/admin/clients/new`, `addClientAction`). Everything else — class CRUD, client detail editing, settings, partners, stats — stays behind `getAdminUser()`. Coach dashboard shows no financial KPIs.
- **Client management lives at `/admin/clients`** (Phase 2b — Step 16). The list page shows every user (with role + balance + bookings count). The detail page `/admin/clients/[userId]` lets admin edit profile fields (name, phone, role, balance), see stats, and cancel any active booking via `adminCancelBookingAction` (with optional `overrideRefund` to bypass the cancel window). Safety rules baked in: admin cannot change own role; only super_admin can grant super_admin; email is read-only (Supabase identifier); balance is bounded ≥ 0; all edits logged via `console.log("[admin-audit] …")`.
- **Card transactions are readable from the panel** — the acquirer asks, by `TrnID` and timestamp, what we recorded for a transaction. `/admin/payments` lists every ECOMM payment (admin only, no coaches) searchable by `TrnID` / RRN / approval code / card mask, and each client profile carries a „Картови транзакции" block. Both render the same pure flattening — `cardTransactionAttempts()` in `lib/payments/ecomm/transactionHistory.ts` (tested) — which lists the row's **current** attempt plus everything archived in `Payment.ecommHistory`, since the transaction the bank is asking about is often a superseded one.
- **`recheckPaymentAction` („Провери в банката")** closes the gap where a client abandons the bank's card page: the result is normally written by the return leg, so a row stays `pending` with no `RESULT` even though the bank knows the outcome. Offered only for the current attempt with `RESULT` ∈ {none, `CREATED`, `PENDING`} (`isRecheckable()`). Active booking → the full `settleEcommPaymentForBooking` path (deposit + receipt stay idempotent). Cancelled booking → **record only**: every returned field is preserved and `Payment.status` set, but the booking and `depositBalance` are never touched, and an `OK` there tells staff to refund through the panel instead of resurrecting the spot.
- **Оборот** (Админ → Статистика, per Sofia month, and „Дневен оборот" on /admin) = deposits in − deposits returned (`DepositEntry`, corrections excluded, dated by entry) + class fees paid in cash (`attended` + `onsiteMethod=cash` at `classPriceMinor()`, dated by class). `dailyStats()` / `sumDays()` in `lib/stats/turnover.ts` (tested). A booking alone is never money — the old rule counted €10 per `balance` booking. Subscription / Multisport are counted, not valued. The per-day list shows 7 days and „Покажи още".
- **Месечни справки.** Sofia months, never UTC ones — `lib/stats/monthRange.ts` (`sofiaMonthRange`, `isMonthKey`, `shiftMonthKey`) + tests; the month rides in `?month=YYYY-MM` so the pages stay server components and a link is pasteable.
  - **Приети депозити** (Админ → Статистика): `receivedDepositTotals()` in `lib/stats/receivedDeposits.ts` sums the month's **`DepositEntry`** rows and splits them по начин (в брой / с карта / ръчна корекция). See „Deposit movements ledger" below for why the balance column could not answer this.
  - **Усвоени депозити** (Админ → Статистика): `burnedDepositTotals()` in `lib/stats/burnedDeposits.ts` sums **`Booking.depositBurnedMinor`** and nothing else — never the current setting, since a client who paid €10 before a rise burned €10. A stored 0 is not a burn, so a corrected `no_show` drops out on its own. The totals also split `byOrigin` and by whether each burn has been rung up — see „Усвоеният депозит е приход" below. Every day in the summary opens **`/admin/stats/burned`** (admin only), which names the client, the class, the reason (`burnReason()` — `no_show` → „Неявяване", `cancelled` → „Отказ след срока", since a timely cancel never burns) and the exact amount taken. „Колко" is never the whole question when a client asks about their money.
  - **Отчет по инструктори** (`/admin/reports/trainers`, **super_admin only**, re-checked server-side): `trainerLedger()` / `classLedger()` in `lib/stats/trainerLedger.ts` share one counting function. Money is narrow on purpose — `cashMinor` is only `attended` + `onsiteMethod=cash` at `classPriceMinor()`; subscription and Multisport are counted, not valued. Two columns exist because they are where undeclared cash hides: **`unrecorded`** (attended, no method recorded) and **`unmarked`** (a past class's booking never resolved at all). A two-trainer class counts in full for both trainers — there is no split rule in the data — so per-trainer sums can exceed studio turnover, and the page says so.
- **`refundTransactionAction` („Върни сумата")** returns one transaction's full amount to the same card, starting from the payment rather than from the client's balance — the acquirer asks for a refund of a named `TrnID`, while `refundDepositAction`'s control only exists while `depositBalance > 0`. Rendered exactly where money can still go back (current attempt, `status=paid`, no `ecommRefundTransId` — the tested `refundable` flag), two-tap confirm, **super_admin only**. After the bank confirms, `depositBalance` drops by the refunded amount floored at 0, so a profile never claims a guarantee it no longer paid; `refundCardPayment` keeps the whole thing idempotent.

## Deposit movements ledger

`User.depositBalance` is a **state**: it says what a client holds right now,
never that it arrived, and least of all when. So a deposit paid in cash and
recorded at the desk moved that number silently and belonged to no month —
Статистика could only ever show card money, and only indirectly, through the
bookings it paid for.

`DepositEntry` is the arrival record: one signed row per movement (`amountMinor`
positive in, negative out), with `kind` (`received | returned | correction`),
`method` (`cash | card | manual`), the admin who recorded it, and the `Payment`
behind a card entry. Written **only** through `recordDepositEntry()` in
`lib/payments/depositLedger.ts`, which is best-effort by design — the caller has
already moved real money, and a bookkeeping row that fails to insert must never
undo a payment. The four writers:

- `adminAdjustClientDepositAction` (the ± control) → `cash`,
- `settleEcommPaymentForBooking`, on the `paid` transition only → `card`,
- `refundDepositAction` / `refundTransactionAction` → `returned`,
- `updateClientAction`, when the balance field actually changed → `correction`
  + `manual`, so a hand edit is never mistaken for money that came in.

**Burns are deliberately not entries.** A burn moves nothing between studio and
client; it converts a deposit already received into money kept, and it lives on
`Booking.depositBurnedMinor`, the only place that can also say which class was
missed and why. Counting it here too would count the same euro twice.

Deposits recorded before this table existed cannot be attributed to a month and
simply do not appear — the summary says so rather than inventing a date.

## Усвоеният депозит е приход — касовият апарат

A deposit sitting on a profile is a guarantee, not revenue. The moment it is
**burned** it becomes the studio's income, and income goes through the касов
апарат — where „в брой" and „с карта" are **different keys**. That is the whole
reason the burn has to remember where the money came from.

- `Booking.depositBurnedMethod` — snapshotted by `burnDeposit()` from the last
  `received` `DepositEntry` on that profile. The balance is one pot with no
  history of its own, so the origin has to be captured at the moment of the
  burn or it is gone. A deposit from before the ledger (30.08.2026) has no
  `received` entry; before the ledger one could only arrive by card (a paid
  `Payment`) or as cash at the desk, so `burnDeposit()` falls back to `card` if
  the client has a paid payment, else `cash`. Migration
  `20260930200000_backfill_burn_origin` applied the same rule to the old NULL
  rows, so „неизвестен произход" should no longer appear.
- `Booking.depositFiscalizedAt` / `depositFiscalizedMinor` — the record that it
  was rung up, written by `markDepositFiscalizedAction` (admin only). Ringing up
  is a physical act on the device; the mark only stops the same €10 being rung
  twice or missed at month end.
- **`/admin/stats/burned`** is the work list: „За касовия апарат" splits the
  queue per key, each row has „Чукнат на касата", and `?pending=1` narrows the
  chosen month to what is still to be rung up (plus the last 24h of marks, so a
  wrong tap can be undone there). **Month-scoped on purpose** — the studio only
  works the current month; earlier months are history. /admin/stats links the
  same month's queue.
- **PDF за счетоводителя** — „Изтегли PDF" on /admin/stats and
  /admin/stats/burned → `GET /admin/stats/burned/pdf?month=YYYY-MM` (admin
  only). Numbers from `buildBurnedReport()` (`lib/stats/burnedReport.ts`,
  tested), layout in `burnedReportPdf.ts` (pdfmake + its bundled Roboto for
  Cyrillic). Same scope as the page: by the class's Sofia month. `pdfmake` is in
  `serverExternalPackages` so its font paths resolve — don't bundle it.
- The amount is stored **again** on fiscalization rather than read back from
  `depositBurnedMinor`: correcting a mis-tapped `no_show` clears the burn while
  the fiscal receipt stays printed. `restoreDeposit` therefore never touches the
  fiscal columns, and such a row appears under **„Чакат сторно"** until staff
  confirm they issued one.

## Изпращане на имейли (mail transport)

Every email **this app composes** — booking confirmation, class reminders to
clients *and* to trainers, the unfinished-deposit nudge, „освободи се място",
the new-booking and card-payment notifications to admins — goes through one
door: `deliverEmail()` in `lib/email/deliver.ts`, and out through **Resend**.
No sender talks to a provider directly, and there is no second route.

- **Login codes are not ours.** The OTP / magic link is sent by Supabase Auth
  with its own SMTP configured in the Supabase dashboard (today: Resend).
  Nothing on the admin screen can affect a client's ability to sign in.
- **One provider, on purpose.** The studio-SMTP option was removed: with two
  routes an email could leave by the one nobody was watching, and a half-filled
  SMTP form was a silent way to lose mail. `resolveMailTransport()` in
  `lib/email/transport.ts` (pure, tested) now returns `resend` whenever
  `RESEND_API_KEY` is set and `none` — logged, never thrown — when it is not.
  Do **not** reintroduce a second transport.
- **The sender is configurable, the route is not.** `resolveFromAddress()`
  picks the address saved in Админ → Настройки → **Системни настройки**
  (`EmailSettings`, single row `id = "default"`, super_admin only), else
  `RESEND_FROM`, else Resend's test sender; `replyTo` rides along when saved.
  Whatever is saved must be on a domain verified in Resend — „Изпрати тестов
  имейл" is there to prove it, and it has no fallback to hide behind.
- The row's `smtp*` columns are retired and unread; a save clears them,
  password ciphertext included. `lib/crypto/secretBox.ts` +
  `SETTINGS_ENCRYPTION_KEY` are consequently unused by any live code path (the
  module and its tests stay for the next stored secret).

## Email reminders

- Class-reminder emails go through **Resend** + `@react-email/components`. Template lives at `emails/ClassReminder.tsx`; send helper at `lib/email/sendReminder.ts`. Env: `RESEND_API_KEY`, optional `RESEND_FROM`.
- **Vercel Cron** runs `/api/cron/reminders` every **15 minutes** (configured in `vercel.json`). The route is guarded by `Authorization: Bearer ${CRON_SECRET}`.
- **Abandoned card deposits** get one nudge from the same cron: `emails/DepositReminder.tsx` + `lib/email/sendDepositReminder.ts`, for card holds older than **30 min** with no paid `Payment`, class still ahead and not cancelled. Idempotent through `Booking.depositReminderSentAt`; the sender re-checks `isUnfinishedCardDeposit()` before hitting Resend, so a client who paid in the meantime is never told to pay. The button links to `/pay/<bookingId>`, which either resumes the transaction or sends them back to pick a method if the attempt is spent.
- Two reminders per booking: **24h** and **2h** before `scheduledClass.startAt`, with a ±15min window so each booking is caught once per mark. Idempotency: `Booking.reminder24hSentAt` / `Booking.reminder2hSentAt` (set only after a successful send).
- **Trainers get the same two marks**, one letter each with the roster — who is coming, spots left, „депозит на място" / „първо посещение" flags — from `lib/email/sendTrainerReminder.ts`. Only trainers with a linked account email are reachable, and a trainer only ever hears about classes they teach. The claim sits on the **class** (`ScheduledClass.trainerReminder24hSentAt` / `trainerReminder2hSentAt`), not on a booking, because the reminder is about the class; an empty class is still worth knowing about, so it is sent with „няма записани" rather than skipped. Cancelled classes and classes with no trainer are never swept.
- Reminders are only sent for active bookings (`booked | pending_deposit | paid`) on classes that aren't `cancelledAt`. The send helper re-checks status before hitting Resend.

## Hard rules

- Do not build Phase 2 features (passes/memberships, waitlist, recurring generator, SMS reminders, push, websockets, analytics, multi-location, native app, PWA). Leave seams, no code.
- Business logic in `/lib` pure functions; API routes are thin wrappers.
- Server-side role checks on every staff/admin route. Zod validation on every input. Card results are read from the bank (`command=c`), never trusted from the client. Rate-limit OTP + booking endpoints.
