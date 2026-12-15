/**
 * Renewal agenda and spend insights (Part E / E3.1, E3.7).
 *
 * The projections are checked against the same saved rows the UI reads, so a
 * figure can only exist if the database actually contains it.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { addDaysIso, todayIso } from '@renewradar/shared';

import {
  createTestContext,
  seedTenant,
  subscriptionInput,
  type SeededTenant,
  type TestContext,
} from './harness.js';

let context: TestContext;

beforeAll(async () => {
  context = await createTestContext();
});

afterAll(async () => {
  await context.close();
});

const today = todayIso('UTC');

function create(tenant: SeededTenant, overrides: Parameters<typeof subscriptionInput>[0] = {}) {
  return context.services.subscriptions.create(
    tenant.organization.id,
    tenant.user.id,
    subscriptionInput(overrides),
  );
}

function tenant(email: string, name: string): Promise<SeededTenant> {
  return seedTenant(context, { email, organizationName: name, timezone: 'UTC' });
}

describe('renewal agenda', () => {
  it('buckets renewal, trial-end and deadline events by date and excludes paused rows', async () => {
    const org = await tenant('agenda@test.local', 'Agenda Co');
    await create(org, {
      name: 'Past Renewal',
      startDate: addDaysIso(today, -40),
      nextRenewalDate: addDaysIso(today, -2),
    });
    await create(org, {
      name: 'Soon Renewal',
      startDate: today,
      nextRenewalDate: addDaysIso(today, 5),
    });
    await create(org, {
      name: 'Later Renewal',
      startDate: today,
      nextRenewalDate: addDaysIso(today, 60),
    });
    await create(org, {
      name: 'Paused Renewal',
      status: 'paused',
      startDate: today,
      nextRenewalDate: addDaysIso(today, 3),
    });
    await create(org, {
      name: 'Trial Ends Soon',
      status: 'trial',
      startDate: today,
      nextRenewalDate: addDaysIso(today, 9),
      trialEndDate: addDaysIso(today, 2),
    });

    const agenda = await context.services.reports.dueAgenda(org.organization.id, today);
    expect(agenda.asOf).toBe(today);
    expect(agenda.timezone).toBe('UTC');
    expect(agenda.upcomingDays).toBe(30);
    expect(agenda.laterDays).toBe(90);

    const overdue = agenda.overdue.find((item) => item.name === 'Past Renewal')!;
    expect(overdue.daysUntil).toBe(-2);
    expect(overdue.eventType).toBe('renewal');

    expect(agenda.upcoming.map((item) => item.name)).toEqual(
      expect.arrayContaining(['Soon Renewal', 'Trial Ends Soon']),
    );
    expect(
      agenda.upcoming.some((item) => item.name === 'Trial Ends Soon' && item.eventType === 'trial_end'),
    ).toBe(true);
    expect(agenda.later.map((item) => item.name)).toContain('Later Renewal');
    expect([...agenda.overdue, ...agenda.upcoming, ...agenda.later].map((item) => item.name)).not.toContain(
      'Paused Renewal',
    );
  });
});

describe('spend insights', () => {
  it('groups by currency, splits by cadence and projects six months of renewals', async () => {
    const org = await tenant('insights@test.local', 'Insights Co');
    const monthly = await create(org, {
      name: 'Monthly USD',
      amountMinor: 1000,
      currency: 'USD',
      intervalUnit: 'monthly',
      intervalCount: 1,
      startDate: today,
      nextRenewalDate: addDaysIso(today, 2),
    });
    await create(org, {
      name: 'Yearly EUR',
      amountMinor: 12_000,
      currency: 'EUR',
      intervalUnit: 'yearly',
      intervalCount: 1,
      startDate: today,
      nextRenewalDate: addDaysIso(today, 40),
    });
    await create(org, {
      name: 'Paused USD',
      status: 'paused',
      amountMinor: 9_999,
      currency: 'USD',
      startDate: today,
      nextRenewalDate: addDaysIso(today, 2),
    });

    const insights = await context.services.reports.spendInsights(org.organization.id, today);

    expect(insights.monthlyByCurrency).toEqual([
      { currency: 'EUR', amountMinor: 1000 },
      { currency: 'USD', amountMinor: 1000 },
    ]);
    expect(insights.annualizedByCurrency).toEqual([
      { currency: 'EUR', amountMinor: 12_000 },
      { currency: 'USD', amountMinor: 12_000 },
    ]);
    expect(insights.currencyGroupingNotice).toMatch(/never added together/i);
    expect(insights.byCadence.map((row) => row.intervalUnit).sort()).toEqual(['monthly', 'yearly']);

    // The paused subscription (9999) never enters the forecast: the USD total
    // stays a whole number of the monthly 1000.
    const usdForecast = insights.renewalForecast.reduce(
      (sum, month) => sum + (month.byCurrency.find((entry) => entry.currency === 'USD')?.amountMinor ?? 0),
      0,
    );
    expect(usdForecast).toBeGreaterThanOrEqual(5_000);
    expect(usdForecast % 1000).toBe(0);

    const eurMonths = insights.renewalForecast.filter((month) =>
      month.byCurrency.some((entry) => entry.currency === 'EUR'),
    );
    expect(eurMonths).toHaveLength(1);
    expect(eurMonths[0]!.byCurrency.find((entry) => entry.currency === 'EUR')!.amountMinor).toBe(12_000);

    // Ranking happens inside a currency, never across currencies.
    expect(insights.topByCurrency.map((group) => group.currency)).toEqual(['EUR', 'USD']);
    for (const group of insights.topByCurrency) {
      expect(group.items.every((item) => item.currency === group.currency)).toBe(true);
    }
    expect(insights.topByCurrency.flatMap((group) => group.items.map((item) => item.name))).not.toContain(
      'Paused USD',
    );

    // A real price change becomes a price-history insight, not a guess.
    await context.services.subscriptions.update(org.organization.id, org.user.id, monthly.id, {
      amountMinor: 1500,
    });
    const repriced = await context.services.reports.spendInsights(org.organization.id, today);
    expect(repriced.priceChanges[0]).toMatchObject({
      subscriptionId: monthly.id,
      direction: 'increase',
      changeMinor: 500,
      changePercent: 50,
    });
  });

  it('returns honest empty structures for an organization with nothing recorded', async () => {
    const org = await tenant('empty-insights@test.local', 'Empty Insights');
    const insights = await context.services.reports.spendInsights(org.organization.id, today);

    expect(insights.monthlyByCurrency).toEqual([]);
    expect(insights.annualizedByCurrency).toEqual([]);
    expect(insights.byCadence).toEqual([]);
    expect(insights.byCategory).toEqual([]);
    expect(insights.topByCurrency).toEqual([]);
    expect(insights.priceChanges).toEqual([]);
    expect(insights.renewalForecast).toHaveLength(6);
    expect(
      insights.renewalForecast.every((month) => month.renewalCount === 0 && month.byCurrency.length === 0),
    ).toBe(true);
  });
});
