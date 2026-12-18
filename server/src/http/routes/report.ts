/**
 * Read-only spend reports (Part E / E3.1, E3.7).
 *
 * Every figure is derived from the caller's own organization; a report never
 * accepts an organization id from the browser beyond the one already checked
 * by `requireOrganization` on the mount path.
 */

import { Router } from 'express';

import { renewalRiskQuerySchema } from '@renewradar/shared';

import type { Services } from '../../container.js';
import { asyncHandler } from '../middleware.js';
import { validate } from '../validate.js';

export function reportRouter(services: Services): Router {
  const router = Router({ mergeParams: true });

  /** Renewal risk score for every live, billing subscription. */
  router.get(
    '/renewal-risk',
    validate({ query: renewalRiskQuerySchema }),
    asyncHandler(async (req, res) => {
      const { band } = req.query as unknown as {
        band: 'all' | 'low' | 'medium' | 'high' | 'critical';
      };
      res.json(
        await services.reports.renewalRiskReport(
          req.organization!.id,
          todayIn(req.organization!.timezone),
          band,
        ),
      );
    }),
  );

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

function todayIn(timezone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}
