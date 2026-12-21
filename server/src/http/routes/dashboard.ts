import { Router } from 'express';

import { dashboardQuerySchema, toCsv } from '@renewradar/shared';

import type { Services } from '../../container.js';
import { asyncHandler } from '../middleware.js';
import { validate } from '../validate.js';

const AGENDA_CSV_HEADER = [
  'section',
  'due_date',
  'days_until',
  'event',
  'subscription',
  'vendor',
  'status',
  'amount_minor',
  'currency',
];

export function dashboardRouter(services: Services): Router {
  // mergeParams keeps `:organizationId` visible to route-level validation.
  const router = Router({ mergeParams: true });

  /**
   * Overview metrics.
   *
   * Every figure is derived from the saved subscription rows inside the
   * organization's own timezone; an empty organization returns zeros and empty
   * arrays rather than a fabricated trend (Part A / A4.6, Part E / E3.1).
   *
   * `from`/`to` are validated so a malformed date is a 400 rather than a
   * silently ignored parameter. They do not filter the totals: a recurring-cost
   * figure sliced by an arbitrary date range would misrepresent what the
   * organization actually spends, so the summary is a point-in-time view of all
   * live subscriptions and the date-aware figures live on the calendar.
   */
  router.get(
    '/summary',
    validate({ query: dashboardQuerySchema }),
    asyncHandler(async (req, res) => {
      const settings = await services.reminders.settings(req.organization!.id);
      const today = new Intl.DateTimeFormat('en-CA', {
        timeZone: settings.timezone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date());

      res.json(await services.reports.dashboard(req.organization!.id, today));
    }),
  );

  /** Reminders that are due to surface in the app right now. */
  router.get(
    '/reminders/due',
    asyncHandler(async (req, res) => {
      const settings = await services.reminders.settings(req.organization!.id);
      const today = new Intl.DateTimeFormat('en-CA', {
        timeZone: settings.timezone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date());

      const agenda = await services.reports.dueAgenda(req.organization!.id, today);
      res.json({ ...agenda, emailConfigured: services.emailAdapter.deliversMessages });
    }),
  );

  /**
   * The same agenda as a spreadsheet download. Section, due date and signed
   * day count are kept so an overdue row cannot be mistaken for an upcoming
   * one once it leaves the app; `toCsv` neutralises formula-leading cells.
   */
  router.get(
    '/reminders/due.csv',
    asyncHandler(async (req, res) => {
      const settings = await services.reminders.settings(req.organization!.id);
      const today = new Intl.DateTimeFormat('en-CA', {
        timeZone: settings.timezone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date());

      const agenda = await services.reports.dueAgenda(req.organization!.id, today);
      const rows = [
        ...agenda.overdue.map((item) => ['overdue', item] as const),
        ...agenda.upcoming.map((item) => ['upcoming', item] as const),
        ...agenda.later.map((item) => ['later', item] as const),
      ].map(([section, item]) => [
        section,
        item.dueDate,
        item.daysUntil,
        item.eventType,
        item.name,
        item.vendorName,
        item.status,
        item.amountMinor,
        item.currency,
      ]);

      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="renewal-agenda-${today}.csv"`);
      res.send(toCsv(rows, AGENDA_CSV_HEADER));
    }),
  );

  return router;
}
