/**
 * Cancel-before-charge checklist and its iCalendar download.
 *
 * Reading is open to every member; ticking a step needs `subscription.edit`
 * and downloading the calendar file needs `report.export`, the same permission
 * the renewal calendar export uses.
 */

import { Router } from 'express';

import { cancellationChecklistItemSchema, cancellationChecklistQuerySchema } from '@renewradar/shared';

import type { Services } from '../../container.js';
import { asyncHandler, requirePermission } from '../middleware.js';
import { validate } from '../validate.js';

export function cancellationRouter(services: Services): Router {
  const router = Router({ mergeParams: true });

  router.get(
    '/',
    validate({ query: cancellationChecklistQuerySchema }),
    asyncHandler(async (req, res) => {
      const { horizonDays } = req.query as unknown as { horizonDays: number };
      res.json(
        await services.cancellations.checklist(
          req.organization!.id,
          todayIn(req.organization!.timezone),
          horizonDays,
        ),
      );
    }),
  );

  router.get(
    '/checklist.ics',
    requirePermission('report.export'),
    validate({ query: cancellationChecklistQuerySchema }),
    asyncHandler(async (req, res) => {
      const { horizonDays } = req.query as unknown as { horizonDays: number };
      const file = await services.cancellations.toIcs(
        req.organization!.id,
        todayIn(req.organization!.timezone),
        horizonDays,
        new Date(),
      );
      res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
      res.setHeader('X-Event-Count', String(file.eventCount));
      res.status(200).send(file.body);
    }),
  );

  router.put(
    '/items',
    requirePermission('subscription.edit'),
    validate({ body: cancellationChecklistItemSchema }),
    asyncHandler(async (req, res) => {
      res.json({
        item: await services.cancellations.updateItem(
          req.organization!.id,
          req.principal!.user.id,
          req.body as {
            subscriptionId: string;
            cycleDate: string;
            taskKey: 'check_notice' | 'decide' | 'request_cancel' | 'confirm_cancel' | 'verify_charge';
            status: 'pending' | 'done' | 'skipped';
            note?: string | null;
          },
          {
            today: todayIn(req.organization!.timezone),
            requestId: req.requestId,
            ipAddress: req.clientIp,
          },
        ),
      });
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
