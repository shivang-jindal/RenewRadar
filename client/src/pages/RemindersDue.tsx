/**
 * "What is due" - the renewal agenda.
 *
 * Every row is derived from a saved subscription (renewal, trial end or
 * cancellation deadline). RenewRadar cannot see whether a vendor actually
 * charged, so a passed date is labelled as passed, never as a failed payment.
 */

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';

import {
  REMINDER_EVENT_LABELS,
  REMINDER_EVENT_TYPES,
  type RenewalAgenda,
  type RenewalAgendaItem,
} from '@renewradar/shared';

import { api } from '../lib/api';
import { formatDate, formatMoney } from '../lib/format';
import { useSession } from '../lib/session';
import {
  Badge,
  buttonClass,
  Card,
  EmptyState,
  ErrorState,
  PageHeader,
  Select,
  Skeleton,
} from '../components/ui';
import { SubscriptionStatusBadge } from '../components/patterns';

export function RemindersDuePage() {
  const { activeOrganizationId } = useSession();
  const [eventType, setEventType] = useState('all');

  const due = useQuery({
    queryKey: ['renewradar', activeOrganizationId, 'reminders-due'],
    queryFn: () => api.get<RenewalAgenda>(`/${activeOrganizationId}/dashboard/reminders/due`),
    enabled: Boolean(activeOrganizationId),
  });

  if (due.isLoading) {
    return (
      <>
        <PageHeader title="What is due" description="Loading your renewal agenda…" />
        <div className="space-y-4" role="status" aria-label="Loading what is due">
          {[0, 1, 2].map((index) => (
            <Card key={index}>
              <Skeleton className="h-5 w-40" />
              <div className="mt-4 space-y-2">
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
              </div>
            </Card>
          ))}
        </div>
      </>
    );
  }

  if (due.isError) {
    return (
      <>
        <PageHeader title="What is due" />
        <Card>
          <ErrorState message="Could not load what is due." onRetry={() => void due.refetch()} />
        </Card>
      </>
    );
  }

  const data = due.data;
  const filter = (items: RenewalAgendaItem[] = []) =>
    eventType === 'all' ? items : items.filter((item) => item.eventType === eventType);

  return (
    <>
      <PageHeader
        title="What is due"
        description={
          data
            ? `As of ${formatDate(data.asOf)} in ${data.timezone}. Renewals, trial ends and cancellation deadlines, straight from your saved subscriptions.`
            : 'Loading…'
        }
        actions={
          <div className="flex flex-wrap items-end gap-2">
            <div>
              <label htmlFor="due-event" className="mb-1 block text-meta font-medium text-ink-muted">
                Event
              </label>
              <Select id="due-event" value={eventType} onChange={(event) => setEventType(event.target.value)}>
                <option value="all">All events</option>
                {REMINDER_EVENT_TYPES.map((value) => (
                  <option key={value} value={value}>
                    {REMINDER_EVENT_LABELS[value]}
                  </option>
                ))}
              </Select>
            </div>
            <a
              className={buttonClass('secondary')}
              href={`/api/v1/${activeOrganizationId}/dashboard/reminders/due.csv`}
              download
            >
              Export CSV
            </a>
          </div>
        }
      />

      <div className="space-y-4">
        <AgendaSection
          title="Overdue"
          description="These dates have already passed. RenewRadar cannot tell you whether the vendor charged you."
          items={filter(data?.overdue)}
          organizationId={activeOrganizationId}
          overdue
        />

        <AgendaSection
          title={`Next ${data?.upcomingDays ?? 30} days`}
          description="The window where a decision is still cheap to make."
          items={filter(data?.upcoming)}
          organizationId={activeOrganizationId}
        />

        <AgendaSection
          title={`Days ${(data?.upcomingDays ?? 30) + 1}–${data?.laterDays ?? 90}`}
          description="The rest of the 90-day horizon, for planning rather than acting today."
          items={filter(data?.later)}
          organizationId={activeOrganizationId}
          muted
        />

        {data?.note ? (
          <p className="rounded-lg border border-line bg-surface-sunken px-3 py-2 text-body-sm text-ink-muted">
            {data.note}
            {data.emailConfigured
              ? ' Email is configured for reminders.'
              : ' Email is not configured, so reminders stay in-app only.'}
          </p>
        ) : null}
      </div>
    </>
  );
}

function AgendaSection({
  title,
  description,
  items,
  organizationId,
  overdue = false,
  muted = false,
}: {
  title: string;
  description: string;
  items: RenewalAgendaItem[];
  organizationId: string | null;
  overdue?: boolean;
  muted?: boolean;
}) {
  return (
    <Card
      title={title}
      description={description}
      actions={
        <Badge tone={overdue ? 'danger' : items.length > 0 ? 'brand' : 'neutral'}>
          {items.length} {items.length === 1 ? 'item' : 'items'}
        </Badge>
      }
    >
      {items.length === 0 ? (
        <EmptyState
          title={overdue ? 'Nothing overdue' : 'Nothing here'}
          description={
            overdue
              ? 'No recorded date has passed without being dealt with.'
              : 'No renewal, trial end or deadline falls in this window.'
          }
        />
      ) : (
        <ul className="divide-y divide-line">
          {items.map((item) => (
            <li
              key={`${item.subscriptionId}:${item.eventType}:${item.dueDate}`}
              className="flex flex-wrap items-center justify-between gap-3 py-2.5"
            >
              <div className="min-w-0">
                <Link
                  to={`/${organizationId}/subscriptions/${item.subscriptionId}`}
                  className="block truncate text-body-sm font-medium text-ink underline"
                >
                  {item.name}
                </Link>
                <p className="text-meta text-ink-muted">
                  {item.vendorName} · {item.eventTypeLabel}
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-end gap-3">
                <SubscriptionStatusBadge status={item.status} />
                <span className="tabular text-body-sm">{formatDate(item.dueDate)}</span>
                <span
                  className={
                    overdue
                      ? 'tabular text-meta font-semibold text-danger'
                      : muted
                        ? 'tabular text-meta text-ink-subtle'
                        : 'tabular text-meta text-ink-muted'
                  }
                >
                  {dayLabel(item.daysUntil)}
                </span>
                <span className="tabular text-body-sm font-medium">
                  {formatMoney(item.amountMinor, item.currency)}
                </span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function dayLabel(daysUntil: number): string {
  if (daysUntil === 0) return 'today';
  if (daysUntil < 0) return `${-daysUntil} day${-daysUntil === 1 ? '' : 's'} overdue`;
  return `in ${daysUntil} day${daysUntil === 1 ? '' : 's'}`;
}
