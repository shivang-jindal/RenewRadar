# Renewal workflows

How RenewRadar models the life of a subscription, and what each screen can and
cannot do. The short version: RenewRadar is a register and a decision log. It
never contacts a vendor, never cancels a contract, and never claims that a
charge happened.

## Statuses

| Status | Meaning | Counts as recurring spend | Ordinary renewal reminders |
| --- | --- | --- | --- |
| `active` | Renewing as normal | Yes | Yes |
| `trial` | In a trial that has not ended | Yes | Yes |
| `paused` | Temporarily not in use | No | No |
| `cancel_planned` | You intend to cancel, but have not done it yet | Yes - it still renews | Yes |
| `cancelled` | You confirmed the cancellation with the vendor | No | No |

Archiving is separate: an archived subscription is hidden from the working
views, keeps its history, and produces no reminders at all.

`cancel_planned` and `cancelled` are deliberately different. A button click can
only ever produce the first one. The second requires the date you confirmed the
cancellation with the vendor, and it is recorded in the append-only decision
log.

## Pausing and resuming

`POST /api/v1/:organizationId/subscriptions/:id/pause` (permission
`subscription.edit`):

1. Refuses a cancelled or archived subscription, and refuses a second pause.
2. Sets the status to `paused`.
3. Marks the subscription's queued reminders as `skipped` with the message
   "The subscription was paused." The rows are kept, not deleted, so the plan
   stays auditable.
4. Writes `subscription.paused` to the audit log with the optional reason.

`POST .../resume`:

1. Only works on a paused subscription.
2. Restores `trial` when the recorded trial end is still in the future,
   otherwise `active`.
3. Re-queues the reminders this pause skipped when their target date is still
   ahead. Rows skipped for other reasons (edited dates, archived) stay skipped.
4. Re-plans anything missing and writes `subscription.resumed`.

A pause is a local record. It does not pause billing at the vendor - only the
vendor can do that.

## What is due (renewal agenda)

`GET /api/v1/:organizationId/dashboard/reminders/due` turns saved subscriptions
into dated commitments:

- **Renewal** - `nextRenewalDate`, for subscriptions that still bill
  (`active`, `trial`, `cancel_planned`).
- **Trial end** - `trialEndDate`, while the subscription is a trial or the date
  is still ahead.
- **Cancellation deadline** - `cancellationDeadline`, when it is still ahead or
  the cancellation is planned (a missed deadline matters most then).

Paused, cancelled and archived subscriptions contribute nothing. Each item is
bucketed by the organization's local date:

- **Overdue** - before today.
- **Upcoming** - today through 30 days.
- **Later** - the rest of the 90-day horizon.

`daysUntil` is signed: `-2` means two days overdue. A passed date means the
recorded date passed - not that a payment failed, because RenewRadar cannot see
the vendor's billing.

## Spend insights

`GET /api/v1/:organizationId/reports/spend` derives everything from saved rows:

- **Monthly recurring** - each charge normalised to a monthly equivalent with
  the formulas in `shared/src/recurrence.ts` (`weekly × 52/12`,
  `quarterly / 3`, `yearly / 12`, `custom × 30/365`), grouped by currency.
- **Annualised estimate** - the monthly figure × 12. An estimate, not a bill
  forecast.
- **Spend by cadence** - the same normalisation split by billing interval.
- **Most expensive subscriptions** - ranked by monthly equivalent *within each
  currency*. Sorting minor units across currencies would compare amounts that
  are not comparable.
- **Six-month renewal forecast** - projects each saved renewal date forward
  with the stored cadence and today's price. It ignores price changes, taxes,
  proration and cancellations, so it is a planning estimate.
- **Price change log** - price-history rows with a previous amount. A currency
  change alone is never reported as an increase or decrease.

No exchange-rate source exists, so amounts in different currencies are listed
side by side and never added together.

## Reminder rules

Rules are `(event type, days before, channel)` tuples. The unique index on the
same four columns (including organization) means a duplicate is a `409`, not a
silent second row. Rules control *planning*; the organization-level pause
controls whether anything is planned at all. The reminder log shows what was
planned, what a provider accepted, and what failed - an accepted message is
never labelled as delivered.

## Where this lives

- `shared/src/recurrence.ts` - recurrence, monthly equivalent, status rules.
- `server/src/services/subscription.service.ts` - pause/resume, decisions,
  price history.
- `server/src/services/report.service.ts` - agenda and insights.
- `server/src/services/reminder.service.ts` - reminder planning and dedupe.
- `server/src/http/routes/{subscriptions,dashboard,report,reminder}.ts` - the
  HTTP surface.
