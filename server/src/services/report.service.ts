/**
 * Overview and reports (Part E / E3.1, E3.7).
 *
 * Every figure is derived from persisted subscription rows. Nothing is
 * fabricated: an empty organization returns zeros and empty arrays, and the UI
 * renders an honest empty state.
 *
 * Currency rule (Part E / E7): amounts are **grouped by currency**. No exchange
 * rate source is implemented, so no total ever mixes two currencies.
 */

import { and, asc, desc, eq, gte, isNotNull, isNull, sql } from 'drizzle-orm';

import type {
  DashboardSummary,
  RenewalAgenda,
  RenewalAgendaItem,
  SpendForecastMonth,
  SpendInsights,
} from '@renewradar/shared';
import {
  addDaysIso,
  anchorDayOf,
  daysBetweenIso,
  groupByCurrency,
  renewalRisk,
  type RenewalRisk,
  type RiskBand,
  INTERVAL_UNIT_LABELS,
  INTERVAL_UNITS,
  monthlyEquivalentMinor,
  nextRenewalDate as nextRenewal,
  priceDelta,
  producesRenewalReminder,
  REMINDER_EVENT_LABELS,
  type Decision,
  type IntervalUnit,
  type PriceSource,
  type ReminderEventType,
  type SubscriptionStatus,
} from '@renewradar/shared';

import type { AppDatabase } from '../db/client.js';
import {
  categories,
  organizations,
  subscriptionDecisions,
  subscriptionPriceHistory,
  subscriptions,
} from '../db/schema.js';

/** Statuses that still generate recurring cost. */
const BILLED = ['active', 'trial', 'cancel_planned'] as const;

export const ANNUALIZED_CAVEAT =
  'The annualized estimate assumes today\'s price and billing cadence continue unchanged for twelve months. It is not a bill forecast: it ignores price changes, trials converting, proration, taxes, one-off charges and currency conversion.';

export const CURRENCY_GROUPING_NOTICE =
  'Amounts are grouped by currency and never added together. RenewRadar has no exchange-rate source, so no cross-currency total is shown.';

export class ReportService {
  constructor(private readonly db: AppDatabase) {}

  async dashboard(organizationId: string, today: string): Promise<DashboardSummary> {
    const organization = (
      await this.db.select({ timezone: organizations.timezone }).from(organizations).where(eq(organizations.id, organizationId)).limit(1)
    )[0];

    const all = await this.db
      .select({
        id: subscriptions.id,
        name: subscriptions.name,
        vendorName: subscriptions.vendorName,
        categoryId: subscriptions.categoryId,
        amountMinor: subscriptions.amountMinor,
        currency: subscriptions.currency,
        intervalUnit: subscriptions.intervalUnit,
        intervalCount: subscriptions.intervalCount,
        nextRenewalDate: subscriptions.nextRenewalDate,
        trialEndDate: subscriptions.trialEndDate,
        status: subscriptions.status,
        archivedAt: subscriptions.archivedAt,
      })
      .from(subscriptions)
      .where(eq(subscriptions.organizationId, organizationId))
      .orderBy(asc(subscriptions.nextRenewalDate));

    const live = all.filter((row) => row.archivedAt === null);
    const billed = live.filter((row) => (BILLED as readonly string[]).includes(row.status));

    const monthlyEntries = billed.map((row) => ({
      currency: row.currency,
      amountMinor: monthlyEquivalentMinor({
        amountMinor: row.amountMinor,
        unit: row.intervalUnit as IntervalUnit,
        intervalCount: row.intervalCount,
      }),
    }));
    const monthlyRecurringByCurrency = groupByCurrency(monthlyEntries);
    const annualizedByCurrency = monthlyRecurringByCurrency.map((entry) => ({
      currency: entry.currency,
      amountMinor: entry.amountMinor * 12,
    }));

    /* ---------------- renewals in 7 / 30 / 90 days ---------------- */
    const renewalsIn = (days: number) =>
      billed
        .filter((row) => {
          if (!row.nextRenewalDate) return false;
          const delta = daysBetweenIso(today, row.nextRenewalDate);
          return delta >= 0 && delta <= days;
        })
        .map((row) => ({
          subscriptionId: row.id,
          name: row.name,
          date: row.nextRenewalDate!,
          amountMinor: row.amountMinor,
          currency: row.currency,
        }));

    /* ---------------- price increases ---------------- */
    // The most recent history row per subscription, keeping the ones that are a
    // genuine increase in the same currency. `selectDistinctOn` is used through
    // the query builder rather than `db.execute({ text, values })`, which is a
    // node-postgres-only shape and throws on the embedded PGlite driver.
    const latestPriceRows = await this.db
      .selectDistinctOn([subscriptionPriceHistory.subscriptionId], {
        subscriptionId: subscriptionPriceHistory.subscriptionId,
        subscriptionName: subscriptions.name,
        oldAmountMinor: subscriptionPriceHistory.oldAmountMinor,
        oldCurrency: subscriptionPriceHistory.oldCurrency,
        newAmountMinor: subscriptionPriceHistory.newAmountMinor,
        currency: subscriptionPriceHistory.currency,
        effectiveDate: subscriptionPriceHistory.effectiveDate,
        source: subscriptionPriceHistory.source,
      })
      .from(subscriptionPriceHistory)
      .innerJoin(
        subscriptions,
        and(
          eq(subscriptions.id, subscriptionPriceHistory.subscriptionId),
          eq(subscriptions.organizationId, subscriptionPriceHistory.organizationId),
        ),
      )
      .where(
        and(
          eq(subscriptionPriceHistory.organizationId, organizationId),
          isNull(subscriptions.archivedAt),
        ),
      )
      .orderBy(
        subscriptionPriceHistory.subscriptionId,
        desc(subscriptionPriceHistory.effectiveDate),
        desc(subscriptionPriceHistory.createdAt),
        desc(subscriptionPriceHistory.id),
      );

    const priceIncreases = latestPriceRows
      .map((row) => {
        const delta = priceDelta({
          oldAmountMinor: row.oldAmountMinor,
          newAmountMinor: row.newAmountMinor,
          oldCurrency: row.oldCurrency,
          newCurrency: row.currency,
        });
        return {
          subscriptionId: row.subscriptionId,
          name: row.subscriptionName,
          previousAmountMinor: row.oldAmountMinor,
          amountMinor: row.newAmountMinor,
          currency: row.currency,
          effectiveDate: row.effectiveDate,
          changePercent: delta.changePercent,
          source: row.source as PriceSource,
        };
      })
      // A currency change alone is never reported as an increase, and an
      // opening price has no previous amount to compare against. `flatMap`
      // keeps the surviving rows narrowed to a real previous amount, so the
      // response type stays honest instead of `number | null`.
      .flatMap((row) =>
        row.previousAmountMinor !== null && row.changePercent !== null && row.changePercent > 0
          ? [{ ...row, previousAmountMinor: row.previousAmountMinor, changePercent: row.changePercent }]
          : [],
      )
      .sort((a, b) => b.changePercent - a.changePercent)
      .slice(0, 10);

    /* ---------------- trial expirations ---------------- */
    const trialExpirations = live
      .filter((row) => row.trialEndDate !== null && row.trialEndDate >= today)
      .sort((a, b) => (a.trialEndDate ?? '').localeCompare(b.trialEndDate ?? ''))
      .slice(0, 10)
      .map((row) => ({ subscriptionId: row.id, name: row.name, date: row.trialEndDate! }));

    /* ---------------- marked for review ---------------- */
    // The newest decision per subscription, via `DISTINCT ON`. The previous
    // `MAX(d2.id)` formulation is invalid SQL: PostgreSQL has no `max(uuid)`
    // aggregate. Ordering by uuid is supported, so `id DESC` is a safe tie
    // breaker.
    const reviewRows = (
      await this.db
        .selectDistinctOn([subscriptionDecisions.subscriptionId], {
          subscriptionId: subscriptionDecisions.subscriptionId,
          decision: subscriptionDecisions.decision,
          reason: subscriptionDecisions.reason,
          reviewOn: subscriptionDecisions.reviewOn,
          name: subscriptions.name,
          nextRenewalDate: subscriptions.nextRenewalDate,
        })
        .from(subscriptionDecisions)
        .innerJoin(
          subscriptions,
          and(
            eq(subscriptions.id, subscriptionDecisions.subscriptionId),
            eq(subscriptions.organizationId, subscriptionDecisions.organizationId),
          ),
        )
        .where(
          and(
            eq(subscriptionDecisions.organizationId, organizationId),
            isNull(subscriptions.archivedAt),
            sql`${subscriptionDecisions.decision} in ('review', 'downgrade', 'cancel_planned')`,
          ),
        )
        .orderBy(
          subscriptionDecisions.subscriptionId,
          desc(subscriptionDecisions.recordedAt),
          desc(subscriptionDecisions.id),
        )
        .limit(25)
    ).sort((a, b) => a.nextRenewalDate.localeCompare(b.nextRenewalDate));

    /* ---------------- spend by category ---------------- */
    const spendByCategory = await this.categorySpend(organizationId, billed);

    return {
      monthlyRecurringByCurrency,
      annualizedByCurrency,
      annualizedCaveat: ANNUALIZED_CAVEAT,
      activeCount: live.filter((row) => row.status === 'active').length,
      trialCount: live.filter((row) => row.status === 'trial').length,
      pausedCount: live.filter((row) => row.status === 'paused').length,
      cancelPlannedCount: live.filter((row) => row.status === 'cancel_planned').length,
      cancelledCount: live.filter((row) => row.status === 'cancelled').length,
      unassignedCount: live.filter((row) => row.categoryId === null).length,
      renewals: {
        next7Days: renewalsIn(7),
        next30Days: renewalsIn(30),
        next90Days: renewalsIn(90),
      },
      priceIncreases,
      trialExpirations,
      markedForReview: reviewRows.map((row) => ({
        subscriptionId: row.subscriptionId,
        name: row.name,
        nextRenewalDate: row.nextRenewalDate,
        decision: row.decision as Decision,
        reviewOn: row.reviewOn,
        reason: row.reason,
      })),
      spendByCategory,
      generatedAt: new Date().toISOString(),
      timezone: organization?.timezone ?? 'UTC',
      currencyGroupingNotice: CURRENCY_GROUPING_NOTICE,
    };
  }

  /**
   * Upcoming renewals for the reminder engine. Used by the scheduler so it only
   * sees records the user can also see.
   */
  async renewalsBetween(
    organizationId: string,
    from: string,
    to: string,
  ): Promise<Array<{ id: string; name: string; date: string; amountMinor: number; currency: string }>> {
    const rows = await this.db
      .select({
        id: subscriptions.id,
        name: subscriptions.name,
        nextRenewalDate: subscriptions.nextRenewalDate,
        amountMinor: subscriptions.amountMinor,
        currency: subscriptions.currency,
      })
      .from(subscriptions)
      .where(
        and(
          eq(subscriptions.organizationId, organizationId),
          isNull(subscriptions.archivedAt),
          sql`${subscriptions.status} in ('active', 'trial', 'cancel_planned')`,
          sql`${subscriptions.nextRenewalDate} between ${from} and ${to}`,
        ),
      )
      .orderBy(asc(subscriptions.nextRenewalDate));
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      date: row.nextRenewalDate,
      amountMinor: row.amountMinor,
      currency: row.currency,
    }));
  }

  /** Total monthly cost per currency for a filtered set (reports screen). */
  async monthlyTotalsByCurrency(organizationId: string): Promise<Array<{ currency: string; amountMinor: number }>> {
    const rows = await this.db
      .select({
        currency: subscriptions.currency,
        amountMinor: subscriptions.amountMinor,
        intervalUnit: subscriptions.intervalUnit,
        intervalCount: subscriptions.intervalCount,
      })
      .from(subscriptions)
      .where(
        and(
          eq(subscriptions.organizationId, organizationId),
          isNull(subscriptions.archivedAt),
          sql`${subscriptions.status} in ('active', 'trial', 'cancel_planned')`,
        ),
      );
    return groupByCurrency(
      rows.map((row) => ({
        currency: row.currency,
        amountMinor: monthlyEquivalentMinor({
          amountMinor: row.amountMinor,
          unit: row.intervalUnit as IntervalUnit,
          intervalCount: row.intervalCount,
        }),
      })),
    );
  }

  /** Full price-change log across the organization (price-history report). */
  async priceChangeLog(organizationId: string, limit = 100) {
    const rows = await this.db
      .select({
        subscriptionId: subscriptionPriceHistory.subscriptionId,
        subscriptionName: subscriptions.name,
        oldAmountMinor: subscriptionPriceHistory.oldAmountMinor,
        newAmountMinor: subscriptionPriceHistory.newAmountMinor,
        oldCurrency: subscriptionPriceHistory.oldCurrency,
        currency: subscriptionPriceHistory.currency,
        effectiveDate: subscriptionPriceHistory.effectiveDate,
        source: subscriptionPriceHistory.source,
        note: subscriptionPriceHistory.note,
      })
      .from(subscriptionPriceHistory)
      .innerJoin(
        subscriptions,
        and(
          eq(subscriptions.id, subscriptionPriceHistory.subscriptionId),
          eq(subscriptions.organizationId, subscriptionPriceHistory.organizationId),
        ),
      )
      .where(
        and(
          eq(subscriptionPriceHistory.organizationId, organizationId),
          isNotNull(subscriptionPriceHistory.oldAmountMinor),
        ),
      )
      .orderBy(desc(subscriptionPriceHistory.effectiveDate), desc(subscriptionPriceHistory.createdAt))
      .limit(limit);

    return rows.map((row) => {
      const delta = priceDelta({
        oldAmountMinor: row.oldAmountMinor === null ? null : Number(row.oldAmountMinor),
        newAmountMinor: Number(row.newAmountMinor),
        oldCurrency: row.oldCurrency,
        newCurrency: row.currency,
      });
      return {
        subscriptionId: row.subscriptionId,
        subscriptionName: row.subscriptionName,
        effectiveDate: row.effectiveDate,
        source: row.source as PriceSource,
        note: row.note,
        changeMinor: delta.changeMinor,
        changePercent: delta.changePercent,
        direction: delta.direction,
        currencyChanged: delta.currencyChanged,
      };
    });
  }

  /**
   * Renewal agenda ("what is due").
   *
   * One row per dated commitment derived from the saved subscriptions - the
   * next renewal, a trial end or a cancellation deadline - split into overdue,
   * the next 30 days and the rest of the 90-day horizon. RenewRadar cannot see
   * whether a vendor actually charged, so a passed date is labelled as such and
   * never as a failed payment.
   */
  async dueAgenda(
    organizationId: string,
    today: string,
  ): Promise<Omit<RenewalAgenda, 'emailConfigured'>> {
    const upcomingDays = 30;
    const laterDays = 90;

    const rows = await this.db
      .select({
        id: subscriptions.id,
        name: subscriptions.name,
        vendorName: subscriptions.vendorName,
        status: subscriptions.status,
        nextRenewalDate: subscriptions.nextRenewalDate,
        trialEndDate: subscriptions.trialEndDate,
        cancellationDeadline: subscriptions.cancellationDeadline,
        amountMinor: subscriptions.amountMinor,
        currency: subscriptions.currency,
      })
      .from(subscriptions)
      .where(and(eq(subscriptions.organizationId, organizationId), isNull(subscriptions.archivedAt)))
      .orderBy(asc(subscriptions.nextRenewalDate));

    const items: RenewalAgendaItem[] = [];
    for (const row of rows) {
      // Paused and cancelled subscriptions have no live dates. A *planned*
      // cancellation still does: the user has to act before it renews.
      if (row.status === 'paused' || row.status === 'cancelled') continue;
      const status = row.status as SubscriptionStatus;

      const push = (eventType: ReminderEventType, dueDate: string | null) => {
        if (!dueDate) return;
        items.push({
          subscriptionId: row.id,
          name: row.name,
          vendorName: row.vendorName,
          eventType,
          eventTypeLabel: REMINDER_EVENT_LABELS[eventType],
          dueDate,
          daysUntil: daysBetweenIso(today, dueDate),
          amountMinor: row.amountMinor,
          currency: row.currency,
          status,
        });
      };

      if (producesRenewalReminder(status)) push('renewal', row.nextRenewalDate);
      // A trial that already ended is history unless the subscription is still
      // recorded as a trial (in which case the missed end date is important).
      if (status === 'trial' || (row.trialEndDate && row.trialEndDate >= today)) {
        push('trial_end', row.trialEndDate);
      }
      // A missed deadline stays visible for a planned cancellation; for
      // everything else only a future deadline is actionable.
      if (
        row.cancellationDeadline &&
        (row.cancellationDeadline >= today || status === 'cancel_planned')
      ) {
        push('cancellation_deadline', row.cancellationDeadline);
      }
    }

    items.sort(
      (a, b) =>
        a.dueDate.localeCompare(b.dueDate) ||
        a.name.localeCompare(b.name) ||
        a.eventType.localeCompare(b.eventType),
    );

    const organization = (
      await this.db
        .select({ timezone: organizations.timezone })
        .from(organizations)
        .where(eq(organizations.id, organizationId))
        .limit(1)
    )[0];

    return {
      asOf: today,
      timezone: organization?.timezone ?? 'UTC',
      overdue: items.filter((item) => item.daysUntil < 0),
      upcoming: items.filter((item) => item.daysUntil >= 0 && item.daysUntil <= upcomingDays),
      later: items.filter((item) => item.daysUntil > upcomingDays && item.daysUntil <= laterDays),
      upcomingDays,
      laterDays,
      note: 'Dates come from the subscriptions you recorded. RenewRadar cannot see whether a vendor actually charged you, and a passed date does not mean a payment failed.',
    };
  }

  /**
   * Spend insights (Part E / E3.1, E3.7).
   *
   * Everything is derived from saved rows. Amounts are grouped per currency and
   * the forecast is explicitly an estimate of future renewals at today's price
   * and cadence, not a bill.
   */
  async spendInsights(organizationId: string, today: string): Promise<SpendInsights> {
    const organization = (
      await this.db
        .select({ timezone: organizations.timezone })
        .from(organizations)
        .where(eq(organizations.id, organizationId))
        .limit(1)
    )[0];

    const all = await this.db
      .select({
        id: subscriptions.id,
        name: subscriptions.name,
        vendorName: subscriptions.vendorName,
        categoryId: subscriptions.categoryId,
        amountMinor: subscriptions.amountMinor,
        currency: subscriptions.currency,
        intervalUnit: subscriptions.intervalUnit,
        intervalCount: subscriptions.intervalCount,
        startDate: subscriptions.startDate,
        nextRenewalDate: subscriptions.nextRenewalDate,
        status: subscriptions.status,
        archivedAt: subscriptions.archivedAt,
      })
      .from(subscriptions)
      .where(eq(subscriptions.organizationId, organizationId))
      .orderBy(asc(subscriptions.nextRenewalDate));

    const billed = all.filter(
      (row) => row.archivedAt === null && (BILLED as readonly string[]).includes(row.status),
    );
    const monthlyOf = (row: (typeof billed)[number]) =>
      monthlyEquivalentMinor({
        amountMinor: row.amountMinor,
        unit: row.intervalUnit as IntervalUnit,
        intervalCount: row.intervalCount,
      });

    const monthlyByCurrency = groupByCurrency(
      billed.map((row) => ({ currency: row.currency, amountMinor: monthlyOf(row) })),
    );
    const annualizedByCurrency = monthlyByCurrency.map((entry) => ({
      currency: entry.currency,
      amountMinor: entry.amountMinor * 12,
    }));

    const byCadence = INTERVAL_UNITS.flatMap((unit) => {
      const rows = billed.filter((row) => row.intervalUnit === unit);
      if (rows.length === 0) return [];
      return [
        {
          intervalUnit: unit,
          label: INTERVAL_UNIT_LABELS[unit],
          subscriptionCount: rows.length,
          monthlyByCurrency: groupByCurrency(
            rows.map((row) => ({ currency: row.currency, amountMinor: monthlyOf(row) })),
          ),
        },
      ];
    });

    const byCategory = await this.categorySpend(organizationId, billed);

    // One ranking per currency: sorting minor units across currencies would
    // compare amounts that are not comparable.
    const topByCurrency = [...new Set(billed.map((row) => row.currency))]
      .sort()
      .map((currency) => ({
        currency,
        items: billed
          .filter((row) => row.currency === currency)
          .sort((a, b) => monthlyOf(b) - monthlyOf(a) || a.name.localeCompare(b.name))
          .slice(0, 5)
          .map((row) => ({
            subscriptionId: row.id,
            name: row.name,
            vendorName: row.vendorName,
            amountMinor: row.amountMinor,
            currency: row.currency,
            monthlyEquivalentMinor: monthlyOf(row),
            intervalLabel: `${INTERVAL_UNIT_LABELS[row.intervalUnit as IntervalUnit]}${
              row.intervalCount > 1 ? ` × ${row.intervalCount}` : ''
            }`,
            nextRenewalDate: row.nextRenewalDate,
          })),
      }));

    /* ---------------- 6-month renewal forecast ---------------- */
    const months = monthKeys(today, 6);
    const horizonEnd = endOfMonth(months[months.length - 1]!);
    const buckets = new Map<string, Map<string, number>>();
    const counts = new Map<string, number>();
    for (const month of months) {
      buckets.set(month, new Map());
      counts.set(month, 0);
    }

    for (const row of billed) {
      if (!row.nextRenewalDate) continue;
      const anchorDay = anchorDayOf(row.startDate);
      let cursor: string | null = row.nextRenewalDate;
      // Guard against a pathological cadence; 2000 steps covers decades of a
      // weekly cadence, so a stale renewal date is still projected correctly.
      for (let guard = 0; cursor && cursor <= horizonEnd && guard < 2000; guard += 1) {
        if (cursor >= today) {
          const bucket = buckets.get(cursor.slice(0, 7));
          if (bucket) {
            bucket.set(row.currency, (bucket.get(row.currency) ?? 0) + row.amountMinor);
            counts.set(cursor.slice(0, 7), (counts.get(cursor.slice(0, 7)) ?? 0) + 1);
          }
        }
        cursor = nextRenewal({
          current: cursor,
          anchorDay,
          unit: row.intervalUnit as IntervalUnit,
          intervalCount: row.intervalCount,
        });
      }
    }

    const renewalForecast: SpendForecastMonth[] = months.map((month) => ({
      month,
      label: monthLabel(month),
      renewalCount: counts.get(month) ?? 0,
      byCurrency: [...(buckets.get(month) ?? new Map<string, number>()).entries()]
        .map(([currency, amountMinor]) => ({ currency, amountMinor }))
        .sort((a, b) => a.currency.localeCompare(b.currency)),
    }));

    const priceChanges = await this.priceChangeLog(organizationId, 20);

    return {
      asOf: today,
      timezone: organization?.timezone ?? 'UTC',
      currencyGroupingNotice: CURRENCY_GROUPING_NOTICE,
      monthlyByCurrency,
      annualizedByCurrency,
      byCadence,
      byCategory,
      topByCurrency,
      renewalForecast,
      priceChanges,
      notes: {
        forecast:
          'Projects the recorded renewal dates forward with the saved cadence and today\'s price. It ignores price changes, taxes, proration and cancellations, so it is a planning estimate, not a bill.',
        top: 'Ranked within each currency by monthly-equivalent cost. RenewRadar has no exchange rates, so currencies are never ranked against each other.',
        priceChanges:
          'Only price-history rows with a previous amount are listed. A currency change alone is not shown as an increase or decrease.',
      },
    };
  }

  /**
   * Renewal risk score for every live, billing subscription.
   *
   * The score is derived in `shared/src/risk.ts` from stored facts only: dates,
   * status, the latest decision and the latest price change. Nothing is
   * persisted, so the score can never go stale, and every point is explained by
   * a returned factor.
   */
  async renewalRiskReport(
    organizationId: string,
    today: string,
    band: 'all' | RiskBand = 'all',
  ): Promise<{
    asOf: string;
    summary: {
      scored: number;
      byBand: Record<RiskBand, number>;
      exposureByCurrency: Array<{ currency: string; amountMinor: number }>;
      nearestCharge: { subscriptionId: string; name: string; date: string; daysUntil: number } | null;
    };
    items: Array<{
      subscriptionId: string;
      name: string;
      vendorName: string;
      amountMinor: number;
      currency: string;
      status: string;
      renewalType: string;
      nextRenewalDate: string;
      trialEndDate: string | null;
      cancellationDeadline: string | null;
      latestDecision: string | null;
      risk: RenewalRisk;
    }>;
    method: string[];
  }> {
    const rows = await this.db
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
      })
      .from(subscriptions)
      .where(
        and(
          eq(subscriptions.organizationId, organizationId),
          isNull(subscriptions.archivedAt),
          sql`${subscriptions.status} in ('active', 'trial', 'cancel_planned')`,
        ),
      )
      .orderBy(asc(subscriptions.nextRenewalDate));

    const decisions = await this.db
      .select({
        subscriptionId: subscriptionDecisions.subscriptionId,
        decision: subscriptionDecisions.decision,
        recordedAt: subscriptionDecisions.recordedAt,
        reviewOn: subscriptionDecisions.reviewOn,
      })
      .from(subscriptionDecisions)
      .where(eq(subscriptionDecisions.organizationId, organizationId))
      .orderBy(desc(subscriptionDecisions.recordedAt));
    const latestDecision = new Map<string, (typeof decisions)[number]>();
    for (const row of decisions) {
      if (!latestDecision.has(row.subscriptionId)) latestDecision.set(row.subscriptionId, row);
    }

    const priceRows = await this.db
      .select({
        subscriptionId: subscriptionPriceHistory.subscriptionId,
        oldAmountMinor: subscriptionPriceHistory.oldAmountMinor,
        newAmountMinor: subscriptionPriceHistory.newAmountMinor,
        currency: subscriptionPriceHistory.currency,
        oldCurrency: subscriptionPriceHistory.oldCurrency,
        effectiveDate: subscriptionPriceHistory.effectiveDate,
      })
      .from(subscriptionPriceHistory)
      .where(
        and(
          eq(subscriptionPriceHistory.organizationId, organizationId),
          gte(subscriptionPriceHistory.effectiveDate, addDaysIso(today, -90)),
        ),
      )
      .orderBy(desc(subscriptionPriceHistory.effectiveDate));
    const latestIncrease = new Map<string, number>();
    for (const row of priceRows) {
      if (latestIncrease.has(row.subscriptionId)) continue;
      if (!row.oldAmountMinor || row.oldAmountMinor <= 0) continue;
      // A currency change alone is never an increase.
      if (row.oldCurrency && row.oldCurrency !== row.currency) continue;
      latestIncrease.set(
        row.subscriptionId,
        ((row.newAmountMinor - row.oldAmountMinor) / row.oldAmountMinor) * 100,
      );
    }

    const byBand: Record<RiskBand, number> = { low: 0, medium: 0, high: 0, critical: 0 };
    const exposure = new Map<string, number>();
    const items = rows.map((row) => {
      const decision = latestDecision.get(row.id);
      const risk = renewalRisk({
        status: row.status as SubscriptionStatus,
        renewalType: row.renewalType as 'auto' | 'manual',
        nextRenewalDate: row.nextRenewalDate,
        trialEndDate: row.trialEndDate,
        cancellationDeadline: row.cancellationDeadline,
        latestDecision: decision
          ? {
              decision: decision.decision as Decision,
              recordedAt: decision.recordedAt.toISOString(),
              reviewOn: decision.reviewOn,
            }
          : null,
        recentPriceIncreasePercent: latestIncrease.get(row.id) ?? null,
        today,
      });
      byBand[risk.band] += 1;
      if (risk.band === 'high' || risk.band === 'critical') {
        exposure.set(row.currency, (exposure.get(row.currency) ?? 0) + row.amountMinor);
      }
      return {
        subscriptionId: row.id,
        name: row.name,
        vendorName: row.vendorName,
        amountMinor: row.amountMinor,
        currency: row.currency,
        status: row.status,
        renewalType: row.renewalType,
        nextRenewalDate: row.nextRenewalDate,
        trialEndDate: row.trialEndDate,
        cancellationDeadline: row.cancellationDeadline,
        latestDecision: decision?.decision ?? null,
        risk,
      };
    });

    const sorted = items.sort(
      (a, b) =>
        b.risk.score - a.risk.score ||
        a.nextRenewalDate.localeCompare(b.nextRenewalDate) ||
        a.name.localeCompare(b.name),
    );
    const nearest = rows
      .filter((row) => row.nextRenewalDate >= today)
      .sort((a, b) => a.nextRenewalDate.localeCompare(b.nextRenewalDate))[0];

    return {
      asOf: today,
      summary: {
        scored: items.length,
        byBand,
        exposureByCurrency: [...exposure.entries()]
          .map(([currency, amountMinor]) => ({ currency, amountMinor }))
          .sort((a, b) => a.currency.localeCompare(b.currency)),
        nearestCharge: nearest
          ? {
              subscriptionId: nearest.id,
              name: nearest.name,
              date: nearest.nextRenewalDate,
              daysUntil: daysBetweenIso(today, nearest.nextRenewalDate),
            }
          : null,
      },
      items: band === 'all' ? sorted : sorted.filter((item) => item.risk.band === band),
      method: [
        'Points come from stored facts: days to the next charge, trial end, cancellation deadline, the latest decision, a price increase in the last 90 days and a planned-but-unconfirmed cancellation.',
        'Bands: 0-19 low, 20-39 medium, 40-69 high, 70-100 critical. The score is capped at 100.',
        'Exposure groups the amount of high and critical subscriptions per currency. It is what could be charged, not what was charged.',
        'The score is a planning aid. RenewRadar cannot see the vendor’s billing system, so it does not predict whether a charge will happen.',
      ],
    };
  }

  /** Monthly spend per category, grouped by currency. Shared by the dashboard and insights. */
  private async categorySpend(
    organizationId: string,
    rows: Array<{
      categoryId: string | null;
      amountMinor: number;
      currency: string;
      intervalUnit: string;
      intervalCount: number;
    }>,
  ): Promise<
    Array<{
      categoryId: string | null;
      categoryName: string;
      colorToken: string | null;
      monthlyByCurrency: Array<{ currency: string; amountMinor: number }>;
    }>
  > {
    const categoryNames = await this.db
      .select({ id: categories.id, name: categories.name, colorToken: categories.colorToken })
      .from(categories)
      .where(eq(categories.organizationId, organizationId));

    const byCategory = new Map<string, Array<{ currency: string; amountMinor: number }>>();
    for (const row of rows) {
      const entry = {
        currency: row.currency,
        amountMinor: monthlyEquivalentMinor({
          amountMinor: row.amountMinor,
          unit: row.intervalUnit as IntervalUnit,
          intervalCount: row.intervalCount,
        }),
      };
      const key = row.categoryId ?? '__none__';
      const list = byCategory.get(key) ?? [];
      list.push(entry);
      byCategory.set(key, list);
    }

    return [
      ...categoryNames.map((category) => ({
        categoryId: category.id,
        categoryName: category.name,
        colorToken: category.colorToken as string | null,
        monthlyByCurrency: groupByCurrency(byCategory.get(category.id) ?? []),
      })),
      {
        categoryId: null,
        categoryName: 'Uncategorized',
        colorToken: null,
        monthlyByCurrency: groupByCurrency(byCategory.get('__none__') ?? []),
      },
    ]
      .filter((entry) => entry.monthlyByCurrency.length > 0)
      .sort((a, b) => {
        const aMax = a.monthlyByCurrency[0]?.amountMinor ?? 0;
        const bMax = b.monthlyByCurrency[0]?.amountMinor ?? 0;
        return bMax - aMax;
      });
  }
}

/** `YYYY-MM` keys for `count` months starting with the month of `today`. */
function monthKeys(today: string, count: number): string[] {
  const [year = 1970, month = 1] = today.split('-').map(Number);
  const keys: string[] = [];
  for (let index = 0; index < count; index += 1) {
    keys.push(new Date(Date.UTC(year, month - 1 + index, 1)).toISOString().slice(0, 7));
  }
  return keys;
}

/** Last calendar day of a `YYYY-MM` month. */
function endOfMonth(month: string): string {
  const [year = 1970, monthNumber = 1] = month.split('-').map(Number);
  return new Date(Date.UTC(year, monthNumber, 0)).toISOString().slice(0, 10);
}

function monthLabel(month: string): string {
  return new Intl.DateTimeFormat('en', { month: 'short', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(`${month}-01T00:00:00.000Z`),
  );
}