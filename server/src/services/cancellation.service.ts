/**
 * Cancel-before-charge checklist.
 *
 * For every auto-renewing subscription the checklist is DERIVED from the next
 * charge date and the shared task template; only a person's status change is
 * stored. The renewal date is the only date RenewRadar knows, so the charge
 * date is labelled as the recorded renewal date, never as a confirmed charge.
 *
 * The calendar export is a plain iCalendar download, built from the same
 * projection as the screen so the file cannot disagree with the list.
 */

import { and, asc, eq, inArray, isNull } from 'drizzle-orm';

import {
  CANCELLATION_TASK_TEMPLATE,
  addDaysIso,
  daysBetweenIso,
  groupByCurrency,
  type CancellationTaskKey,
  type CancellationTaskStatus,
} from '@renewradar/shared';

import type { AppDatabase } from '../db/client.js';
import { cancellationChecklistItems, organizations, subscriptions } from '../db/schema.js';
import { notFound, unprocessable } from '../errors.js';
import { escapeIcsText, foldIcsLine } from './calendar.service.js';
import type { AuditService } from './audit.service.js';

/** Statuses that still bill. A cancelled subscription has nothing to cancel. */
const BILLED = ['active', 'trial', 'cancel_planned'] as const;

export interface ChecklistTask {
  key: CancellationTaskKey;
  label: string;
  detail: string;
  offsetDays: number;
  dueDate: string;
  status: CancellationTaskStatus;
  note: string | null;
  updatedAt: string | null;
}

export interface ChecklistSubscription {
  subscriptionId: string;
  name: string;
  vendorName: string;
  amountMinor: number;
  currency: string;
  status: string;
  chargeDate: string;
  daysUntilCharge: number;
  cancellationDeadline: string | null;
  vendorUrl: string | null;
  cancellationUrl: string | null;
  tasks: ChecklistTask[];
  completedCount: number;
  skippedCount: number;
  pendingCount: number;
  overdueCount: number;
  progressPercent: number;
}

export interface CancellationChecklist {
  asOf: string;
  horizonDays: number;
  summary: {
    subscriptions: number;
    upcomingChargesByCurrency: Array<{ currency: string; amountMinor: number }>;
    chargesThisWeekByCurrency: Array<{ currency: string; amountMinor: number }>;
    pendingTasks: number;
    overdueTasks: number;
    atRiskCount: number;
  };
  items: ChecklistSubscription[];
  taskTemplate: Array<{ key: string; label: string; detail: string; offsetDays: number }>;
  notice: string;
}

type SubscriptionRow = {
  id: string;
  name: string;
  vendorName: string;
  amountMinor: number;
  currency: string;
  status: string;
  renewalType: string;
  nextRenewalDate: string;
  trialEndDate: string | null;
  cancellationDeadline: string | null;
  vendorUrl: string | null;
  cancellationUrl: string | null;
};

export class CancellationService {
  constructor(
    private readonly db: AppDatabase,
    private readonly audit: AuditService,
  ) {}

  async checklist(
    organizationId: string,
    today: string,
    horizonDays: number,
  ): Promise<CancellationChecklist> {
    const rows = await this.liveAutoRenewals(organizationId);
    const items = await this.buildItems(organizationId, rows, today, horizonDays);

    const chargeEntries = items
      .filter((item) => item.daysUntilCharge >= 0)
      .map((item) => ({ currency: item.currency, amountMinor: item.amountMinor, days: item.daysUntilCharge }));

    return {
      asOf: today,
      horizonDays,
      summary: {
        subscriptions: items.length,
        upcomingChargesByCurrency: groupByCurrency(
          chargeEntries.map((entry) => ({ currency: entry.currency, amountMinor: entry.amountMinor })),
        ),
        chargesThisWeekByCurrency: groupByCurrency(
          chargeEntries
            .filter((entry) => entry.days <= 7)
            .map((entry) => ({ currency: entry.currency, amountMinor: entry.amountMinor })),
        ),
        pendingTasks: items.reduce((sum, item) => sum + item.pendingCount, 0),
        overdueTasks: items.reduce((sum, item) => sum + item.overdueCount, 0),
        atRiskCount: items.filter((item) => item.daysUntilCharge >= 0 && item.daysUntilCharge <= 7 && item.pendingCount > 0)
          .length,
      },
      items,
      taskTemplate: CANCELLATION_TASK_TEMPLATE.map((task) => ({
        key: task.key,
        label: task.label,
        detail: task.detail,
        offsetDays: task.offsetDays,
      })),
      notice:
        'Dates come from the renewal date you recorded. RenewRadar cannot see the vendor’s billing, so a charge date is an expectation, not a confirmed charge. Cancelling happens with the vendor - this checklist only tracks what you did.',
    };
  }

  /** Records a checklist status change. `pending` clears the stored row. */
  async updateItem(
    organizationId: string,
    userId: string,
    input: {
      subscriptionId: string;
      cycleDate: string;
      taskKey: CancellationTaskKey;
      status: CancellationTaskStatus;
      note?: string | null;
    },
    options: { today: string; requestId?: string | null; ipAddress?: string | null },
  ): Promise<{ subscriptionId: string; cycleDate: string; taskKey: string; status: string; note: string | null }> {
    const rows = await this.liveAutoRenewals(organizationId);
    const row = rows.find((entry) => entry.id === input.subscriptionId);
    if (!row) throw notFound('Subscription');

    const chargeDate = chargeDateOf(row, options.today);
    if (input.cycleDate !== chargeDate) {
      throw unprocessable(
        `The next charge date is ${chargeDate}. Reload the checklist before updating it.`,
      );
    }

    const note = input.note?.trim() ? input.note.trim() : null;

    if (input.status === 'pending') {
      await this.db
        .delete(cancellationChecklistItems)
        .where(
          and(
            eq(cancellationChecklistItems.organizationId, organizationId),
            eq(cancellationChecklistItems.subscriptionId, input.subscriptionId),
            eq(cancellationChecklistItems.cycleDate, input.cycleDate),
            eq(cancellationChecklistItems.taskKey, input.taskKey),
          ),
        );
    } else {
      await this.db
        .insert(cancellationChecklistItems)
        .values({
          organizationId,
          subscriptionId: input.subscriptionId,
          cycleDate: input.cycleDate,
          taskKey: input.taskKey,
          status: input.status,
          note,
          updatedBy: userId,
        })
        .onConflictDoUpdate({
          target: [
            cancellationChecklistItems.subscriptionId,
            cancellationChecklistItems.cycleDate,
            cancellationChecklistItems.taskKey,
          ],
          set: { status: input.status, note, updatedBy: userId, updatedAt: new Date() },
        });
    }

    await this.audit.record({
      organizationId,
      actorUserId: userId,
      action: 'cancellation_checklist.updated',
      entityType: 'subscription',
      entityId: input.subscriptionId,
      metadata: { taskKey: input.taskKey, cycleDate: input.cycleDate, status: input.status },
      requestId: options.requestId ?? null,
      ipAddress: options.ipAddress ?? null,
    });

    return {
      subscriptionId: input.subscriptionId,
      cycleDate: input.cycleDate,
      taskKey: input.taskKey,
      status: input.status,
      note,
    };
  }

  /**
   * iCalendar download with one all-day event per pending checklist step and
   * one for the expected charge. CRLF line endings, folded at 75 octets.
   */
  async toIcs(
    organizationId: string,
    today: string,
    horizonDays: number,
    stamp: Date,
  ): Promise<{ body: string; filename: string; eventCount: number }> {
    const checklist = await this.checklist(organizationId, today, horizonDays);
    const organization = (
      await this.db
        .select({ name: organizations.name })
        .from(organizations)
        .where(eq(organizations.id, organizationId))
        .limit(1)
    )[0];

    const lines: string[] = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//RenewRadar//Cancel Before Charge//EN',
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH',
      `X-WR-CALNAME:${escapeIcsText(`${organization?.name ?? 'RenewRadar'} cancel-before-charge`)}`,
    ];

    let eventCount = 0;
    for (const item of checklist.items) {
      lines.push(
        'BEGIN:VEVENT',
        `UID:${item.subscriptionId}-${item.chargeDate}-charge@renewradar-checklist`,
        `DTSTART;VALUE=DATE:${compactDate(item.chargeDate)}`,
        `DTEND;VALUE=DATE:${compactDate(addDaysIso(item.chargeDate, 1))}`,
        `DTSTAMP:${compactStamp(stamp)}`,
        `SUMMARY:${escapeIcsText(`Expected charge: ${item.name}`)}`,
        `DESCRIPTION:${escapeIcsText(
          `${item.vendorName} · ${item.amountMinor} minor units ${item.currency}. Renewal date recorded in RenewRadar - confirm the charge with the vendor.`,
        )}`,
        'TRANSP:TRANSPARENT',
        'END:VEVENT',
      );
      eventCount += 1;

      for (const task of item.tasks) {
        if (task.status !== 'pending') continue;
        lines.push(
          'BEGIN:VEVENT',
          `UID:${item.subscriptionId}-${item.chargeDate}-${task.key}@renewradar-checklist`,
          `DTSTART;VALUE=DATE:${compactDate(task.dueDate)}`,
          `DTEND;VALUE=DATE:${compactDate(addDaysIso(task.dueDate, 1))}`,
          `DTSTAMP:${compactStamp(stamp)}`,
          `SUMMARY:${escapeIcsText(`Cancel before charge: ${item.name} - ${task.label}`)}`,
          `DESCRIPTION:${escapeIcsText(
            `${task.detail}\nCharge expected ${item.chargeDate} (${item.amountMinor} minor units ${item.currency}).`,
          )}`,
          'TRANSP:TRANSPARENT',
          'END:VEVENT',
        );
        eventCount += 1;
      }
    }
    lines.push('END:VCALENDAR');

    return {
      body: `${lines.map(foldIcsLine).join('\r\n')}\r\n`,
      filename: `renewradar-cancel-before-charge-${today}.ics`,
      eventCount,
    };
  }

  /* ---------------------------------------------------------------------- */

  private async liveAutoRenewals(organizationId: string): Promise<SubscriptionRow[]> {
    return this.db
      .select({
        id: subscriptions.id,
        name: subscriptions.name,
        vendorName: subscriptions.vendorName,
        amountMinor: subscriptions.amountMinor,
        currency: subscriptions.currency,
        status: subscriptions.status,
        renewalType: subscriptions.renewalType,
        nextRenewalDate: subscriptions.nextRenewalDate,
        trialEndDate: subscriptions.trialEndDate,
        cancellationDeadline: subscriptions.cancellationDeadline,
        vendorUrl: subscriptions.vendorUrl,
        cancellationUrl: subscriptions.cancellationUrl,
      })
      .from(subscriptions)
      .where(
        and(
          eq(subscriptions.organizationId, organizationId),
          isNull(subscriptions.archivedAt),
          inArray(subscriptions.status, [...BILLED]),
          eq(subscriptions.renewalType, 'auto'),
        ),
      )
      .orderBy(asc(subscriptions.nextRenewalDate));
  }

  private async buildItems(
    organizationId: string,
    rows: SubscriptionRow[],
    today: string,
    horizonDays: number,
  ): Promise<ChecklistSubscription[]> {
    const withCharge = rows
      .map((row) => ({ row, chargeDate: chargeDateOf(row, today) }))
      .filter(({ chargeDate }) => {
        const days = daysBetweenIso(today, chargeDate);
        // Keep a week of recently passed charges visible: those steps matter most.
        return days >= -7 && days <= horizonDays;
      });
    if (withCharge.length === 0) return [];

    const stored = await this.db
      .select()
      .from(cancellationChecklistItems)
      .where(
        and(
          eq(cancellationChecklistItems.organizationId, organizationId),
          inArray(
            cancellationChecklistItems.subscriptionId,
            withCharge.map(({ row }) => row.id),
          ),
        ),
      );
    const byKey = new Map(stored.map((item) => [`${item.subscriptionId}:${item.cycleDate}:${item.taskKey}`, item]));

    return withCharge
      .map(({ row, chargeDate }) => {
        const tasks: ChecklistTask[] = CANCELLATION_TASK_TEMPLATE.map((task) => {
          const saved = byKey.get(`${row.id}:${chargeDate}:${task.key}`);
          return {
            key: task.key,
            label: task.label,
            detail: task.detail,
            offsetDays: task.offsetDays,
            dueDate: addDaysIso(chargeDate, task.offsetDays),
            status: (saved?.status as CancellationTaskStatus | undefined) ?? 'pending',
            note: saved?.note ?? null,
            updatedAt: saved?.updatedAt ? saved.updatedAt.toISOString() : null,
          };
        });
        const completedCount = tasks.filter((task) => task.status === 'done').length;
        const skippedCount = tasks.filter((task) => task.status === 'skipped').length;
        const pending = tasks.filter((task) => task.status === 'pending');
        return {
          subscriptionId: row.id,
          name: row.name,
          vendorName: row.vendorName,
          amountMinor: row.amountMinor,
          currency: row.currency,
          status: row.status,
          chargeDate,
          daysUntilCharge: daysBetweenIso(today, chargeDate),
          cancellationDeadline: row.cancellationDeadline,
          vendorUrl: row.vendorUrl,
          cancellationUrl: row.cancellationUrl,
          tasks,
          completedCount,
          skippedCount,
          pendingCount: pending.length,
          overdueCount: pending.filter((task) => task.dueDate < today).length,
          progressPercent: Math.round(((completedCount + skippedCount) / tasks.length) * 100),
        };
      })
      .sort((a, b) => a.chargeDate.localeCompare(b.chargeDate) || a.name.localeCompare(b.name));
  }
}

/**
 * The date the next charge is expected: a running trial converts on its trial
 * end, everything else renews on the recorded renewal date.
 */
export function chargeDateOf(
  row: { status: string; trialEndDate: string | null; nextRenewalDate: string },
  today: string,
): string {
  if (row.status === 'trial' && row.trialEndDate && row.trialEndDate >= today) {
    return row.trialEndDate;
  }
  return row.nextRenewalDate;
}

function compactDate(value: string): string {
  return value.replace(/-/g, '');
}

function compactStamp(value: Date): string {
  return value.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}
