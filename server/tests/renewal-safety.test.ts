/**
 * Renewal risk score and the cancel-before-charge checklist.
 *
 * The risk score is a pure function of stored facts, so it is tested directly;
 * the checklist is derived from real subscription rows, so these tests create
 * real subscriptions, tick steps through the service and read the generated
 * iCalendar document.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { addDaysIso, renewalRisk, todayIso } from '@renewradar/shared';

import { memberships } from '../src/db/schema.js';
import { createTestContext, loginAs, seedTenant, subscriptionInput, TEST_PASSWORD, type SeededTenant, type TestContext } from './harness.js';

let context: TestContext;
let checklistTenant: SeededTenant;
let riskTenant: SeededTenant;
let otherTenant: SeededTenant;
let viewerEmail: string;
let ownerAgent: Awaited<ReturnType<typeof loginAs>>;

const today = todayIso('UTC');

beforeAll(async () => {
  context = await createTestContext();
  checklistTenant = await seedTenant(context, { email: 'safety-owner@test.local', organizationName: 'Safety Co' });
  riskTenant = await seedTenant(context, { email: 'risk-owner@test.local', organizationName: 'Risk Co' });
  otherTenant = await seedTenant(context, { email: 'other-owner@test.local', organizationName: 'Other Co' });
  ownerAgent = await loginAs(context.app, 'safety-owner@test.local');

  viewerEmail = 'safety-viewer@test.local';
  const { user: viewer } = await context.services.auth.register({
    email: viewerEmail,
    password: TEST_PASSWORD,
    displayName: 'Read Only',
  });
  await context.handle.db.insert(memberships).values({
    organizationId: checklistTenant.organization.id,
    userId: viewer.id,
    role: 'viewer',
  });
});

afterAll(async () => {
  await context.close();
});

async function createSubscription(
  tenant: SeededTenant,
  overrides: Parameters<typeof subscriptionInput>[0] = {},
) {
  return context.services.subscriptions.create(
    tenant.organization.id,
    tenant.user.id,
    subscriptionInput({
      startDate: addDaysIso(today, -180),
      nextRenewalDate: addDaysIso(today, 5),
      ...overrides,
    }),
  );
}

describe('renewal risk score (pure)', () => {
  const base = {
    status: 'active' as const,
    renewalType: 'auto' as const,
    nextRenewalDate: addDaysIso(today, 60),
    trialEndDate: null,
    cancellationDeadline: null,
    latestDecision: { decision: 'keep' as const, recordedAt: `${today}T00:00:00.000Z`, reviewOn: null },
    recentPriceIncreasePercent: null,
    today,
  };

  it('stays low for a distant renewal that was reviewed', () => {
    const risk = renewalRisk(base);
    expect(risk.band).toBe('low');
    expect(risk.factors).toHaveLength(0);
  });

  it('raises the score as the auto-renewal gets close', () => {
    const risk = renewalRisk({ ...base, nextRenewalDate: addDaysIso(today, 2) });
    expect(risk.factors.map((factor) => factor.code)).toContain('charge_imminent');
    // A keep decision exists, so the only factor is the imminent charge.
    expect(risk.score).toBe(30);
    expect(risk.band).toBe('medium');
  });

  it('does not flag renewals for paused or cancelled subscriptions', () => {
    for (const status of ['paused', 'cancelled'] as const) {
      const risk = renewalRisk({ ...base, status, nextRenewalDate: addDaysIso(today, 2) });
      expect(risk.factors.map((factor) => factor.code)).not.toContain('charge_imminent');
      expect(risk.score).toBe(0);
    }
    // A renewal date in the past is not "overdue" when the subscription is not billing.
    const cancelled = renewalRisk({ ...base, status: 'cancelled', nextRenewalDate: addDaysIso(today, -10) });
    expect(cancelled.factors.map((factor) => factor.code)).not.toContain('renewal_passed');
  });

  it('adds trial conversion, an open decision, a missed deadline and a price rise', () => {
    const risk = renewalRisk({
      ...base,
      nextRenewalDate: addDaysIso(today, 2),
      trialEndDate: addDaysIso(today, 4),
      cancellationDeadline: addDaysIso(today, -1),
      latestDecision: { decision: 'cancel_planned', recordedAt: `${today}T00:00:00.000Z`, reviewOn: null },
      recentPriceIncreasePercent: 25,
      status: 'cancel_planned',
    });
    const codes = risk.factors.map((factor) => factor.code);
    expect(codes).toEqual(
      expect.arrayContaining(['charge_imminent', 'trial_ending', 'open_decision', 'deadline_missed', 'price_increase', 'still_billing']),
    );
    // 30 + 25 + 15 + 25 + 15 + 10 = 120 -> capped
    expect(risk.score).toBe(100);
    expect(risk.band).toBe('critical');
  });

  it('flags a passed renewal date and a never-reviewed subscription', () => {
    const risk = renewalRisk({
      ...base,
      nextRenewalDate: addDaysIso(today, -3),
      latestDecision: null,
    });
    const codes = risk.factors.map((factor) => factor.code);
    expect(codes).toContain('renewal_passed');
    expect(codes).toContain('never_reviewed');
  });
});

describe('renewal risk report', () => {
  it('scores live subscriptions and groups exposure by currency', async () => {
    await createSubscription(riskTenant, {
      name: 'Imminent Renewal',
      amountMinor: 25000,
      currency: 'USD',
      nextRenewalDate: addDaysIso(today, 2),
    });
    await createSubscription(riskTenant, {
      name: 'Distant Renewal',
      amountMinor: 5000,
      currency: 'EUR',
      nextRenewalDate: addDaysIso(today, 200),
    });

    const report = await context.services.reports.renewalRiskReport(
      riskTenant.organization.id,
      today,
    );
    expect(report.summary.scored).toBe(2);
    expect(report.items[0]?.name).toBe('Imminent Renewal');
    expect(report.items[0]?.risk.band).not.toBe('low');
    expect(report.summary.exposureByCurrency.some((entry) => entry.currency === 'USD')).toBe(true);
    expect(report.method.length).toBeGreaterThan(0);

    const criticalOnly = await context.services.reports.renewalRiskReport(
      riskTenant.organization.id,
      today,
      'critical',
    );
    expect(criticalOnly.items.every((item) => item.risk.band === 'critical')).toBe(true);

    const riskAgent = await loginAs(context.app, 'risk-owner@test.local');
    const response = await riskAgent
      .get(`/api/v1/${riskTenant.organization.id}/reports/renewal-risk?band=high`)
      .expect(200);
    expect(Array.isArray(response.body.items)).toBe(true);
    expect(response.body.summary.byBand).toBeTruthy();
  });
});

describe('cancel-before-charge checklist', () => {
  it('derives every step from the charge date with overdue steps marked', async () => {
    await createSubscription(checklistTenant, { name: 'Checklist Sub', amountMinor: 12000 });
    const checklist = await context.services.cancellations.checklist(
      checklistTenant.organization.id,
      today,
      45,
    );
    const item = checklist.items.find((entry) => entry.name === 'Checklist Sub');
    expect(item?.tasks).toHaveLength(5);
    expect(item?.chargeDate).toBe(addDaysIso(today, 5));
    // check_notice (-14), decide (-10) and request_cancel (-7) are already past.
    expect(item?.overdueCount).toBe(3);
    expect(item?.progressPercent).toBe(0);
    expect(checklist.summary.pendingTasks).toBeGreaterThanOrEqual(5);
    expect(checklist.summary.upcomingChargesByCurrency.some((entry) => entry.currency === 'USD')).toBe(true);
  });

  it('stores a status change and clears it when set back to pending', async () => {
    const checklist = await context.services.cancellations.checklist(
      checklistTenant.organization.id,
      today,
      45,
    );
    const item = checklist.items.find((entry) => entry.name === 'Checklist Sub')!;
    const cycleDate = item.chargeDate;

    await context.services.cancellations.updateItem(
      checklistTenant.organization.id,
      checklistTenant.user.id,
      { subscriptionId: item.subscriptionId, cycleDate, taskKey: 'request_cancel', status: 'done', note: 'Emailed support' },
      { today },
    );
    let reloaded = await context.services.cancellations.checklist(checklistTenant.organization.id, today, 45);
    let step = reloaded.items
      .find((entry) => entry.subscriptionId === item.subscriptionId)
      ?.tasks.find((task) => task.key === 'request_cancel');
    expect(step?.status).toBe('done');
    expect(step?.note).toBe('Emailed support');

    await context.services.cancellations.updateItem(
      checklistTenant.organization.id,
      checklistTenant.user.id,
      { subscriptionId: item.subscriptionId, cycleDate, taskKey: 'request_cancel', status: 'pending' },
      { today },
    );
    reloaded = await context.services.cancellations.checklist(checklistTenant.organization.id, today, 45);
    step = reloaded.items
      .find((entry) => entry.subscriptionId === item.subscriptionId)
      ?.tasks.find((task) => task.key === 'request_cancel');
    expect(step?.status).toBe('pending');
    expect(step?.note).toBeNull();
  });

  it('refuses a stale cycle date and a manual-renewal subscription', async () => {
    const checklist = await context.services.cancellations.checklist(
      checklistTenant.organization.id,
      today,
      45,
    );
    const item = checklist.items.find((entry) => entry.name === 'Checklist Sub')!;
    await expect(
      context.services.cancellations.updateItem(
        checklistTenant.organization.id,
        checklistTenant.user.id,
        { subscriptionId: item.subscriptionId, cycleDate: addDaysIso(today, 6), taskKey: 'decide', status: 'done' },
        { today },
      ),
    ).rejects.toThrow(/next charge date/);

    const manual = await createSubscription(checklistTenant, {
      name: 'Manual Renewal',
      renewalType: 'manual',
      nextRenewalDate: addDaysIso(today, 3),
    });
    const after = await context.services.cancellations.checklist(checklistTenant.organization.id, today, 45);
    expect(after.items.some((entry) => entry.subscriptionId === manual.id)).toBe(false);
  });

  it('exports an iCalendar file with one event per pending step and the charge', async () => {
    const file = await context.services.cancellations.toIcs(
      checklistTenant.organization.id,
      today,
      45,
      new Date('2026-01-02T03:04:05.000Z'),
    );
    expect(file.body.startsWith('BEGIN:VCALENDAR')).toBe(true);
    expect(file.body.endsWith('\r\n')).toBe(true);
    expect(file.body).toContain('DTSTAMP:20260102T030405Z');
    expect(file.body).toContain('SUMMARY:Expected charge: Checklist Sub');
    expect(file.body).toContain('SUMMARY:Cancel before charge: Checklist Sub');
    expect(file.body.match(/BEGIN:VEVENT/g)?.length).toBe(file.eventCount);
    expect(file.eventCount).toBeGreaterThanOrEqual(6);
    expect(file.filename).toMatch(/\.ics$/);
  });

  it('enforces permissions, validates input and hides foreign subscriptions', async () => {
    const checklist = await context.services.cancellations.checklist(
      checklistTenant.organization.id,
      today,
      45,
    );
    const item = checklist.items.find((entry) => entry.name === 'Checklist Sub')!;
    const path = `/api/v1/${checklistTenant.organization.id}/cancellation-checklist`;
    const body = {
      subscriptionId: item.subscriptionId,
      cycleDate: item.chargeDate,
      taskKey: 'confirm_cancel',
      status: 'done',
    };

    const viewerAgent = await loginAs(context.app, viewerEmail);
    await viewerAgent.put(`${path}/items`).send(body).expect(403);
    await viewerAgent.get(path).expect(200);
    await viewerAgent.get(`${path}/checklist.ics`).expect(403);

    await ownerAgent.put(`${path}/items`).send(body).expect(200);
    const ics = await ownerAgent.get(`${path}/checklist.ics`).expect(200);
    expect(ics.headers['content-type']).toContain('text/calendar');
    expect(ics.headers['x-event-count']).toBeTruthy();

    const invalid = await ownerAgent
      .put(`${path}/items`)
      .send({ ...body, taskKey: 'not_a_task' })
      .expect(400);
    expect(invalid.body.error.code).toBe('VALIDATION_ERROR');

    const foreign = await ownerAgent
      .put(`${path}/items`)
      .send({ ...body, subscriptionId: otherTenant.organization.id })
      .expect(404);
    expect(foreign.body.error.code).toBe('NOT_FOUND');
  });
});
