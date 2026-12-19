/**
 * Renewal risk score.
 *
 * A planning aid, not a prediction: every point comes from a stored fact about
 * the subscription (dates, status, decision log, price history) and the
 * returned factors explain the score. The band thresholds and weights are
 * fixed here so the server, the client and the tests always agree.
 */

import {
  OPEN_DECISIONS,
  type Decision,
  type RiskBand,
  type SubscriptionStatus,
} from './constants.js';
import { daysBetweenIso } from './dates.js';

export interface RenewalRiskFactor {
  code: string;
  label: string;
  points: number;
  detail: string;
}

export interface RenewalRisk {
  score: number;
  band: RiskBand;
  factors: RenewalRiskFactor[];
}

export interface RenewalRiskInput {
  status: SubscriptionStatus;
  renewalType: 'auto' | 'manual';
  nextRenewalDate: string;
  trialEndDate: string | null;
  cancellationDeadline: string | null;
  latestDecision: { decision: Decision; recordedAt: string; reviewOn: string | null } | null;
  /** Percentage rise of the most recent price change in the same currency, if any. */
  recentPriceIncreasePercent: number | null;
  today: string;
}

export function renewalRisk(input: RenewalRiskInput): RenewalRisk {
  const factors: RenewalRiskFactor[] = [];
  const add = (code: string, label: string, points: number, detail: string) => {
    if (points > 0) factors.push({ code, label, points, detail });
  };

  // Paused and cancelled subscriptions do not bill, so an imminent or passed
  // renewal date is not a risk for them.
  const billsOnSchedule = input.status !== 'paused' && input.status !== 'cancelled';
  const daysToRenewal = daysBetweenIso(input.today, input.nextRenewalDate);
  if (!billsOnSchedule) {
    // No renewal factors for a subscription that is not billing.
  } else if (daysToRenewal < 0) {
    add(
      'renewal_passed',
      'Renewal date has passed',
      20,
      `The recorded renewal date was ${Math.abs(daysToRenewal)} day(s) ago. Confirm what the vendor charged and update the date.`,
    );
  } else if (input.renewalType === 'auto') {
    if (daysToRenewal <= 3) {
      add('charge_imminent', 'Auto-renewal is within 3 days', 30, 'A charge is imminent unless you cancel now.');
    } else if (daysToRenewal <= 7) {
      add('charge_soon', 'Auto-renewal is within 7 days', 24, 'Cancel or confirm the renewal this week.');
    } else if (daysToRenewal <= 14) {
      add('charge_two_weeks', 'Auto-renewal is within 14 days', 16, 'Start the cancellation process if you do not need it.');
    } else if (daysToRenewal <= 30) {
      add('charge_month', 'Auto-renewal is within 30 days', 8, 'Review it before the next charge.');
    }
  } else if (daysToRenewal <= 7) {
    add('manual_renewal_due', 'Manual renewal due within 7 days', 8, 'Renew it yourself or the service lapses.');
  }

  if (input.trialEndDate) {
    const daysToTrialEnd = daysBetweenIso(input.today, input.trialEndDate);
    if (daysToTrialEnd < 0 && input.status === 'trial') {
      add('trial_passed', 'Trial end date has passed', 20, 'The trial may already have converted into a paid plan.');
    } else if (daysToTrialEnd >= 0 && daysToTrialEnd <= 7) {
      add('trial_ending', 'Trial ends within 7 days', 25, 'It converts to a paid plan unless you cancel.');
    } else if (daysToTrialEnd > 7 && daysToTrialEnd <= 14) {
      add('trial_soon', 'Trial ends within 14 days', 15, 'Decide before it converts.');
    }
  }

  if (!input.latestDecision) {
    add('never_reviewed', 'Never reviewed', 10, 'No keep/review/cancel decision has been recorded.');
  } else if (OPEN_DECISIONS.includes(input.latestDecision.decision)) {
    add(
      'open_decision',
      'Decision still open',
      15,
      `The last decision was "${input.latestDecision.decision}". Finish it or record the outcome.`,
    );
  } else if (input.latestDecision.reviewOn && input.latestDecision.reviewOn <= input.today) {
    add('review_due', 'Review date has arrived', 12, `You planned to review this on ${input.latestDecision.reviewOn}.`);
  }

  if (input.cancellationDeadline) {
    const daysToDeadline = daysBetweenIso(input.today, input.cancellationDeadline);
    if (daysToDeadline < 0) {
      add(
        'deadline_missed',
        'Cancellation deadline has passed',
        25,
        'You may be locked in for another term. Check the contract now.',
      );
    } else if (daysToDeadline <= 7) {
      add('deadline_soon', 'Cancellation deadline within 7 days', 20, 'The last day to cancel is close.');
    } else if (daysToDeadline <= 14) {
      add('deadline_two_weeks', 'Cancellation deadline within 14 days', 10, 'Prepare the cancellation.');
    }
  }

  if (input.recentPriceIncreasePercent !== null && input.recentPriceIncreasePercent > 0) {
    const percent = input.recentPriceIncreasePercent;
    add(
      'price_increase',
      'Recent price increase',
      percent >= 20 ? 15 : percent >= 10 ? 10 : 5,
      `The price rose ${percent.toFixed(1)}% in the most recent change. Worth renegotiating or cancelling.`,
    );
  }

  if (input.status === 'cancel_planned') {
    add(
      'still_billing',
      'Cancellation planned but still billed',
      10,
      'The status is only an intention: the vendor still renews until you confirm the cancellation.',
    );
  }

  const score = Math.min(100, factors.reduce((sum, factor) => sum + factor.points, 0));
  return { score, band: bandFor(score), factors };
}

export function bandFor(score: number): RiskBand {
  if (score >= 70) return 'critical';
  if (score >= 40) return 'high';
  if (score >= 20) return 'medium';
  return 'low';
}
