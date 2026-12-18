/**
 * Renewal safety: the renewal risk score and the cancel-before-charge
 * checklist.
 *
 * Both panels are derived from saved data. The risk score is explained factor
 * by factor, and a checklist step is only shown as done when the server stored
 * that status - the checkbox is disabled for read-only roles.
 */

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import {
  RISK_BAND_LABELS,
  type CancellationTaskKey,
  type CancellationTaskStatus,
  type RiskBand,
} from '@renewradar/shared';

import { CurrencyAmounts, DataTable, DecisionBadge, MetricCard } from '../components/patterns';
import { useToast } from '../components/Toast';
import {
  Badge,
  Button,
  Card,
  Checkbox,
  EmptyState,
  ErrorState,
  Field,
  Input,
  PageHeader,
  Select,
  Skeleton,
  type BadgeTone,
} from '../components/ui';
import { api, apiDownload, ApiError } from '../lib/api';
import { formatDate, formatMoney } from '../lib/format';
import { usePermission, useSession } from '../lib/session';

interface RiskFactor {
  code: string;
  label: string;
  points: number;
  detail: string;
}

interface RiskItem {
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
  risk: { score: number; band: RiskBand; factors: RiskFactor[] };
}

interface RiskReport {
  asOf: string;
  summary: {
    scored: number;
    byBand: Record<RiskBand, number>;
    exposureByCurrency: Array<{ currency: string; amountMinor: number }>;
    nearestCharge: { subscriptionId: string; name: string; date: string; daysUntil: number } | null;
  };
  items: RiskItem[];
  method: string[];
}

interface ChecklistTask {
  key: CancellationTaskKey;
  label: string;
  detail: string;
  offsetDays: number;
  dueDate: string;
  status: CancellationTaskStatus;
  note: string | null;
  updatedAt: string | null;
}

interface ChecklistSubscription {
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

interface Checklist {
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

const BAND_TONES: Record<RiskBand, BadgeTone> = {
  low: 'success',
  medium: 'info',
  high: 'warning',
  critical: 'danger',
};

export function RenewalSafetyPage() {
  const { activeOrganizationId } = useSession();
  const [tab, setTab] = useState<'risk' | 'checklist'>('risk');

  return (
    <>
      <PageHeader
        title="Renewal safety"
        description="Which renewals deserve attention now, and what to do before the next charge."
      />
      <div className="mb-4 flex gap-1 rounded-lg border border-line bg-surface-raised p-1" role="tablist" aria-label="Renewal safety view">
        {(['risk', 'checklist'] as const).map((key) => (
          <button
            key={key}
            role="tab"
            type="button"
            aria-selected={tab === key}
            className={`flex-1 rounded-md px-3 py-1.5 text-[13px] font-medium ${
              tab === key ? 'bg-accent text-on-accent' : 'text-ink-muted hover:bg-surface-sunken'
            }`}
            onClick={() => setTab(key)}
          >
            {key === 'risk' ? 'Renewal risk' : 'Cancel before charge'}
          </button>
        ))}
      </div>
      {tab === 'risk' ? (
        <RiskPanel organizationId={activeOrganizationId ?? ''} />
      ) : (
        <ChecklistPanel organizationId={activeOrganizationId ?? ''} />
      )}
    </>
  );
}

/* -------------------------------------------------------------------------- */
/* Renewal risk                                                               */
/* -------------------------------------------------------------------------- */

function RiskPanel({ organizationId }: { organizationId: string }) {
  const [band, setBand] = useState<'all' | RiskBand>('all');
  const report = useQuery({
    queryKey: ['renewal-risk', organizationId, band],
    queryFn: () => api.get<RiskReport>(`/${organizationId}/reports/renewal-risk?band=${band}`),
    enabled: Boolean(organizationId),
  });

  if (report.isLoading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-24" />
        <Card>
          <Skeleton className="h-48" />
        </Card>
      </div>
    );
  }
  if (report.error || !report.data) {
    return (
      <ErrorState
        message="The renewal risk report could not be loaded."
        onRetry={() => void report.refetch()}
      />
    );
  }

  const data = report.data;
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard label="Subscriptions scored" value={String(data.summary.scored)} hint="Live, billing subscriptions" />
        <MetricCard
          label="High + critical exposure"
          value={<CurrencyAmounts amounts={data.summary.exposureByCurrency} format={formatMoney} emptyLabel="Nothing flagged" />}
          hint="Amount that could be charged, per currency"
        />
        <MetricCard
          label="Nearest charge"
          value={data.summary.nearestCharge ? `${data.summary.nearestCharge.daysUntil} day(s)` : 'None'}
          hint={data.summary.nearestCharge ? data.summary.nearestCharge.name : 'No upcoming renewal'}
        />
        <MetricCard
          label="By band"
          value={
            <span className="flex flex-wrap gap-1">
              {(Object.entries(data.summary.byBand) as Array<[RiskBand, number]>).map(([key, count]) => (
                <Badge key={key} tone={BAND_TONES[key]}>
                  {RISK_BAND_LABELS[key]} {count}
                </Badge>
              ))}
            </span>
          }
          hint="0-19 low · 20-39 medium · 40-69 high · 70+ critical"
        />
      </div>

      <Card
        title="Risk by subscription"
        description={`As of ${formatDate(data.asOf)}. Every point comes from a stored fact and is listed with the score.`}
        actions={
          <Field label="Band" className="w-40">
            {({ id }) => (
              <Select id={id} value={band} onChange={(event) => setBand(event.target.value as 'all' | RiskBand)}>
                <option value="all">All bands</option>
                {(Object.keys(RISK_BAND_LABELS) as RiskBand[]).map((key) => (
                  <option key={key} value={key}>
                    {RISK_BAND_LABELS[key]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        }
        bodyClassName="p-0"
      >
        <DataTable
          caption="Renewal risk per subscription"
          rows={data.items}
          getRowKey={(row) => row.subscriptionId}
          rowHref={(row) => `/${organizationId}/subscriptions/${row.subscriptionId}`}
          columns={[
            {
              key: 'name',
              header: 'Subscription',
              render: (row) => (
                <div>
                  <p className="font-medium">{row.name}</p>
                  <p className="text-xs text-ink-subtle">{row.vendorName}</p>
                </div>
              ),
            },
            {
              key: 'amount',
              header: 'Amount',
              align: 'right',
              render: (row) => <span className="tabular">{formatMoney(row.amountMinor, row.currency)}</span>,
            },
            {
              key: 'renewal',
              header: 'Renewal',
              render: (row) => (
                <div>
                  <p>{formatDate(row.nextRenewalDate)}</p>
                  <p className="text-xs text-ink-subtle capitalize">{row.renewalType} renew</p>
                </div>
              ),
            },
            {
              key: 'decision',
              header: 'Latest decision',
              render: (row) => <DecisionBadge decision={row.latestDecision} />,
            },
            {
              key: 'score',
              header: 'Risk',
              render: (row) => (
                <div className="flex items-center gap-2">
                  <Badge tone={BAND_TONES[row.risk.band]}>
                    {RISK_BAND_LABELS[row.risk.band]} · {row.risk.score}
                  </Badge>
                </div>
              ),
            },
            {
              key: 'factors',
              header: 'Why',
              render: (row) =>
                row.risk.factors.length === 0 ? (
                  <span className="text-ink-subtle">No risk factors</span>
                ) : (
                  <ul className="space-y-0.5 text-xs text-ink-muted">
                    {row.risk.factors.map((factor) => (
                      <li key={factor.code} title={factor.detail}>
                        {factor.label} <span className="text-ink-subtle">+{factor.points}</span>
                      </li>
                    ))}
                  </ul>
                ),
            },
          ]}
          empty={
            <EmptyState
              title="Nothing to score yet"
              description="Add a subscription and it appears here with its renewal risk."
            />
          }
        />
      </Card>

      <Card title="How the score works">
        <ul className="list-disc space-y-1 pl-5 text-[13px] text-ink-muted">
          {data.method.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </Card>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Cancel before charge                                                       */
/* -------------------------------------------------------------------------- */

function ChecklistPanel({ organizationId }: { organizationId: string }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const canEdit = usePermission('subscription.edit');
  const canExport = usePermission('report.export');
  const [horizonDays, setHorizonDays] = useState(45);

  const checklist = useQuery({
    queryKey: ['cancellation-checklist', organizationId, horizonDays],
    queryFn: () =>
      api.get<Checklist>(`/${organizationId}/cancellation-checklist?horizonDays=${horizonDays}`),
    enabled: Boolean(organizationId),
  });

  const updateItem = useMutation({
    mutationFn: (input: {
      subscriptionId: string;
      cycleDate: string;
      taskKey: CancellationTaskKey;
      status: CancellationTaskStatus;
      note?: string | null;
    }) => api.put(`/${organizationId}/cancellation-checklist/items`, input),
    onSuccess: async () => {
      await queryClient.invalidateQueries();
    },
    onError: (error: unknown) =>
      toast.error(error instanceof ApiError ? error.message : 'The checklist step could not be updated.'),
  });

  const exportCalendar = () => {
    void apiDownload(
      `/${organizationId}/cancellation-checklist/checklist.ics?horizonDays=${horizonDays}`,
      'renewradar-cancel-before-charge.ics',
    ).catch((error: unknown) =>
      toast.error(error instanceof ApiError ? error.message : 'The calendar file could not be generated.'),
    );
  };

  if (checklist.isLoading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-24" />
        <Card>
          <Skeleton className="h-48" />
        </Card>
      </div>
    );
  }
  if (checklist.error || !checklist.data) {
    return (
      <ErrorState
        message="The cancel-before-charge checklist could not be loaded."
        onRetry={() => void checklist.refetch()}
      />
    );
  }

  const data = checklist.data;
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard
          label="Charging within 7 days"
          value={<CurrencyAmounts amounts={data.summary.chargesThisWeekByCurrency} format={formatMoney} emptyLabel="Nothing this week" />}
          hint="Recorded renewal dates, per currency"
        />
        <MetricCard label="Pending steps" value={String(data.summary.pendingTasks)} hint={`${data.summary.overdueTasks} already overdue`} />
        <MetricCard label="At risk" value={String(data.summary.atRiskCount)} hint="Charges within 7 days with steps left" />
        <MetricCard label="Subscriptions" value={String(data.summary.subscriptions)} hint={`Charge within ${data.horizonDays} days`} />
      </div>

      <Card
        title="Cancel-before-charge checklist"
        description={data.notice}
        actions={
          <div className="flex flex-wrap items-end gap-2">
            <Field label="Horizon" className="w-36">
              {({ id }) => (
                <Select id={id} value={horizonDays} onChange={(event) => setHorizonDays(Number(event.target.value))}>
                  <option value={14}>14 days</option>
                  <option value={30}>30 days</option>
                  <option value={45}>45 days</option>
                  <option value={90}>90 days</option>
                </Select>
              )}
            </Field>
            <Button
              variant="secondary"
              disabled={!canExport || data.items.length === 0}
              title={canExport ? undefined : 'Your role cannot export files.'}
              onClick={exportCalendar}
            >
              Export to calendar (.ics)
            </Button>
          </div>
        }
      >
        {data.items.length === 0 ? (
          <EmptyState
            title="No auto-renewing charges in this window"
            description="Only subscriptions with automatic renewal and a recorded renewal date inside the horizon appear here."
          />
        ) : (
          <ul className="space-y-4">
            {data.items.map((item) => (
              <li key={item.subscriptionId} className="rounded-lg border border-line">
                <header className="flex flex-wrap items-start justify-between gap-2 border-b border-line px-4 py-3">
                  <div className="min-w-0">
                    <p className="font-medium text-ink">{item.name}</p>
                    <p className="text-xs text-ink-subtle">
                      {item.vendorName} · {formatMoney(item.amountMinor, item.currency)} · charge expected{' '}
                      {formatDate(item.chargeDate)}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge tone={item.daysUntilCharge <= 7 ? 'danger' : item.daysUntilCharge <= 14 ? 'warning' : 'info'}>
                      {item.daysUntilCharge < 0
                        ? `${Math.abs(item.daysUntilCharge)} day(s) past`
                        : item.daysUntilCharge === 0
                          ? 'Today'
                          : `${item.daysUntilCharge} day(s) left`}
                    </Badge>
                    {item.overdueCount > 0 ? <Badge tone="warning">{item.overdueCount} overdue step(s)</Badge> : null}
                  </div>
                </header>

                <div className="px-4 py-3">
                  <div className="mb-3 flex items-center gap-2 text-xs text-ink-subtle">
                    <span className="h-2 flex-1 overflow-hidden rounded-full bg-surface-sunken" aria-hidden="true">
                      <span className="block h-full rounded-full bg-brand-500" style={{ width: `${item.progressPercent}%` }} />
                    </span>
                    <span className="tabular">
                      {item.completedCount + item.skippedCount}/{item.tasks.length}
                    </span>
                  </div>

                  <ul className="space-y-3">
                    {item.tasks.map((task) => (
                      <li key={task.key} className="rounded-md bg-surface-sunken px-3 py-2">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <Checkbox
                            label={task.label}
                            hint={task.detail}
                            checked={task.status === 'done'}
                            disabled={!canEdit || updateItem.isPending}
                            onChange={(event) =>
                              updateItem.mutate({
                                subscriptionId: item.subscriptionId,
                                cycleDate: item.chargeDate,
                                taskKey: task.key,
                                status: event.target.checked ? 'done' : 'pending',
                                note: task.note,
                              })
                            }
                          />
                          <div className="flex shrink-0 items-center gap-2 pl-6">
                            <span className={`text-xs ${task.dueDate < data.asOf && task.status === 'pending' ? 'font-medium text-danger' : 'text-ink-subtle'}`}>
                              {task.dueDate < data.asOf && task.status === 'pending' ? 'Overdue · ' : ''}
                              {formatDate(task.dueDate)}
                            </span>
                            {task.status === 'pending' ? (
                              <Button
                                size="sm"
                                variant="ghost"
                                disabled={!canEdit || updateItem.isPending}
                                onClick={() =>
                                  updateItem.mutate({
                                    subscriptionId: item.subscriptionId,
                                    cycleDate: item.chargeDate,
                                    taskKey: task.key,
                                    status: 'skipped',
                                    note: task.note,
                                  })
                                }
                              >
                                Skip
                              </Button>
                            ) : (
                              <Badge tone={task.status === 'done' ? 'success' : 'neutral'}>{task.status}</Badge>
                            )}
                          </div>
                        </div>
                        {task.status !== 'pending' && canEdit ? (
                          <Input
                            key={`${task.key}-${task.note ?? ''}`}
                            className="mt-2"
                            aria-label={`Note for ${task.label}`}
                            placeholder="Add a note (saved when you leave the field)"
                            defaultValue={task.note ?? ''}
                            maxLength={500}
                            onBlur={(event) => {
                              const note = event.target.value.trim();
                              if (note === (task.note ?? '')) return;
                              updateItem.mutate({
                                subscriptionId: item.subscriptionId,
                                cycleDate: item.chargeDate,
                                taskKey: task.key,
                                status: task.status,
                                note: note || null,
                              });
                            }}
                          />
                        ) : task.note ? (
                          <p className="mt-1 pl-6 text-xs text-ink-muted">{task.note}</p>
                        ) : null}
                      </li>
                    ))}
                  </ul>

                  <div className="mt-3 flex flex-wrap gap-3 text-xs">
                    {item.vendorUrl ? (
                      <a href={item.vendorUrl} target="_blank" rel="noreferrer">
                        Vendor account
                      </a>
                    ) : null}
                    {item.cancellationUrl ? (
                      <a href={item.cancellationUrl} target="_blank" rel="noreferrer">
                        Cancellation page
                      </a>
                    ) : null}
                    {item.cancellationDeadline ? (
                      <span className="text-ink-subtle">Cancellation deadline: {formatDate(item.cancellationDeadline)}</span>
                    ) : null}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
