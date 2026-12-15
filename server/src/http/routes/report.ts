/**
 * Read-only spend reports (Part E / E3.1, E3.7).
 *
 * Every figure is derived from the caller's own organization; a report never
 * accepts an organization id from the browser beyond the one already checked
 * by `requireOrganization` on the mount path.
 */

import { Router } from 'express';

import type { Services } from '../../container.js';
import { asyncHandler } from '../middleware.js';

export function reportRouter(services: Services): Router {
  const router = Router({ mergeParams: true });

  /** Spend analytics: cadence split, per-currency ranking and a 6-month forecast. */
  router.get(
    '/spend',
    asyncHandler(async (req, res) => {
      const settings = await services.reminders.settings(req.organization!.id);
      const today = new Intl.DateTimeFormat('en-CA', {
        timeZone: settings.timezone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date());
      res.json(await services.reports.spendInsights(req.organization!.id, today));
    }),
  );

  return router;
}
