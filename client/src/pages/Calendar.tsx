/** Renewal calendar (month view) with iCalendar export. */

import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';

import {
  REMINDER_EVENT_TYPES,
  REMINDER_EVENT_LABELS,
  SUBSCRIPTION_STATUSES,
  SUBSCRIPTION_STATUS_LABELS,
  type CalendarRange,
  type CategoryView,
} from '@renewradar/shared';

import { api, apiDownload, ApiError } from '../lib/api';
import { addDaysIso, formatDate, formatMoney } from '../lib/format';
import { usePermission, useSession } from '../lib/session';
import {
  Button,
  Card,
  Checkbox,
  EmptyState,
  ErrorState,
  Input,
  PageHeader,
  Select,
  Skeleton,
} from '../components/ui';
import { useToast } from '../components/Toast';

function firstOfMonth(date: string): string {
  return `${date.slice(0, 7)}-01`;
}

function lastOfMonth(date: string): string {
  const [year, month] = date.split('-').map(Number);
  return new Date(Date.UTC(year ?? 1970, month ?? 1, 0)).toISOString().slice(0, 10);
}

function addMonths(isoDate: string, months: number): string {
  const value = new Date(`${isoDate}T00:00:00.000Z`);
  value.setUTCMonth(value.getUTCMonth() + months);
  return value.toISOString().slice(0, 10);
}

export function CalendarPage() {
  const { activeOrganizationId } = useSession();
  const canExport = usePermission('report.export');
  const toast = useToast();

  const today = new Date().toISOString().slice(0, 10);
  const [from, setFrom] = useState(firstOfMonth(today));
  const [to, setTo] = useState(addMonths(firstOfMonth(today), 2));
  const [categoryId, setCategoryId] = useState('');
  const [status, setStatus] = useState('all');
  const [eventType, setEventType] = useState('all');
  const [showEmptyDays, setShowEmptyDays] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const rangeInvalid = Boolean(from && to && from > to);

  const categories = useQuery({
    queryKey: ['renewradar', activeOrganizationId, 'categories'],
    queryFn: () => api.get<CategoryView[]>(`/${activeOrganizationId}/categories`),
    enabled: Boolean(activeOrganizationId),
  });

  const calendar = useQuery({
    queryKey: ['renewradar', activeOrganizationId, 'calendar', from, to, categoryId, status, eventType],
    queryFn: () =>
      api.get<CalendarRange>(
        `/${activeOrganizationId}/calendar/events?${new URLSearchParams({
          from,
          to,
          status,
          eventType,
          ...(categoryId ? { categoryId } : {}),
        })}`,
      ),
    enabled: Boolean(activeOrganizationId && from && to && !rangeInvalid),
  });

  const byDate = useMemo(() => {
    const grouped = new Map<string, CalendarRange['events']>();
    for (const event of calendar.data?.events ?? []) {
      const list = grouped.get(event.date) ?? [];
      list.push(event);
      grouped.set(event.date, list);
    }
    return grouped;
  }, [calendar.data]);

  const days = useMemo(() => {
    const result: string[] = [];
    const cursor = new Date(`${from}T00:00:00.000Z`);
    const end = new Date(`${to}T00:00:00.000Z`);
    while (cursor <= end) {
      result.push(cursor.toISOString().slice(0, 10));
      cursor.setUTCDate(cursor.getUTCDate() + 1);
    }
    return result;
  }, [from, to]);

  // A 90-day range has ~90 mostly empty cards. By default only days that
  // actually carry an event are rendered; the toggle brings the full range back.
  const visibleDays = useMemo(
    () => (showEmptyDays ? days : days.filter((day) => (byDate.get(day) ?? []).length > 0)),
    [days, byDate, showEmptyDays],
  );

  return (
    <>
      <PageHeader
        title="Calendar"
        description="Every renewal, trial end and cancellation deadline in one view."
        actions={
          canExport && calendar.data?.icsAvailable ? (
            <Button
              variant="secondary"
              onClick={async () => {
                setExportError(null);
                try {
                  await apiDownload(
                    `/${activeOrganizationId}/calendar/events.ics?${new URLSearchParams({ from, to })}`,
                    'renewradar-renewals.ics',
                  );
                  toast.success('Calendar file downloaded.');
                } catch (error) {
                  setExportError(error instanceof ApiError ? error.message : 'Export failed.');
                }
              }}
            >
              Download .ics
            </Button>
          ) : null
        }
      />

      <Card className="mb-4">
        <div className="flex flex-wrap items-end gap-3">
          <div className="flex flex-wrap gap-1">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setFrom(firstOfMonth(today));
                setTo(lastOfMonth(today));
              }}
            >
              This month
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setFrom(today);
                setTo(addDaysIso(today, 29));
              }}
            >
              Next 30 days
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setFrom(today);
                setTo(addDaysIso(today, 89));
              }}
            >
              Next 90 days
            </Button>
          </div>
          <div>
            <label htmlFor="calendar-from" className="mb-1 block text-meta font-medium text-ink-muted">From</label>
            <Input
              id="calendar-from"
              type="date"
              value={from}
              onChange={(event) => setFrom(event.target.value)}
            />
          </div>
          <div>
            <label htmlFor="calendar-to" className="mb-1 block text-meta font-medium text-ink-muted">To</label>
            <Input
              id="calendar-to"
              type="date"
              value={to}
              onChange={(event) => setTo(event.target.value)}
            />
          </div>
          <div>
            <label htmlFor="calendar-category" className="mb-1 block text-meta font-medium text-ink-muted">Category</label>
            <Select id="calendar-category" value={categoryId} onChange={(event) => setCategoryId(event.target.value)}>
              <option value="">All categories</option>
              {(categories.data ?? []).map((category) => (
                <option key={category.id} value={category.id}>{category.name}</option>
              ))}
            </Select>
          </div>
          <div>
            <label htmlFor="calendar-status" className="mb-1 block text-meta font-medium text-ink-muted">Status</label>
            <Select id="calendar-status" value={status} onChange={(event) => setStatus(event.target.value)}>
              <option value="all">Any status</option>
              {SUBSCRIPTION_STATUSES.map((value) => (
                <option key={value} value={value}>{SUBSCRIPTION_STATUS_LABELS[value]}</option>
              ))}
            </Select>
          </div>
          <div>
            <label htmlFor="calendar-event" className="mb-1 block text-meta font-medium text-ink-muted">Event</label>
            <Select id="calendar-event" value={eventType} onChange={(event) => setEventType(event.target.value)}>
              <option value="all">All events</option>
              {REMINDER_EVENT_TYPES.map((value) => (
                <option key={value} value={value}>{REMINDER_EVENT_LABELS[value]}</option>
              ))}
            </Select>
          </div>
          <div className="pb-2">
            <Checkbox
              label="Show empty days"
              checked={showEmptyDays}
              onChange={(event) => setShowEmptyDays(event.target.checked)}
            />
          </div>
        </div>
        {rangeInvalid ? (
          <p role="alert" className="mt-2 text-body-sm text-danger">
            The start date must be on or before the end date.
          </p>
        ) : null}
        {calendar.data ? (
          <p className="mt-2 text-meta text-ink-subtle" aria-live="polite">
            {calendar.data.events.length} event{calendar.data.events.length === 1 ? '' : 's'} in this
            range, shown in {calendar.data.timezone}.
          </p>
        ) : null}
        {exportError ? (
          <p role="alert" className="mt-2 text-body-sm text-danger">{exportError}</p>
        ) : null}
        {calendar.data && !calendar.data.icsAvailable ? (
          <p className="mt-2 text-body-sm text-ink-muted">{calendar.data.icsNotice}</p>
        ) : null}
      </Card>

      {calendar.isLoading ? (
        <div
          className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"
          role="status"
          aria-label="Loading calendar"
        >
          {Array.from({ length: 4 }, (_, index) => (
            <Card key={index}>
              <Skeleton className="h-4 w-24" />
              <div className="mt-3 space-y-2">
                <Skeleton className="h-12 w-full" />
                <Skeleton className="h-12 w-full" />
              </div>
            </Card>
          ))}
        </div>
      ) : null}

      {calendar.isError ? (
        <Card>
          <ErrorState message="Could not load the calendar." onRetry={() => void calendar.refetch()} />
        </Card>
      ) : null}

      {calendar.data && calendar.data.events.length === 0 ? (
        <Card>
          <EmptyState
            title="Nothing in this range"
            description="No renewal, trial end or deadline falls between these dates."
          />
        </Card>
      ) : null}

      {visibleDays.length > 0 ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {visibleDays.map((day) => {
            const events = byDate.get(day) ?? [];
            return (
              <Card key={day}>
                <h2 className="mb-2 text-body-sm font-semibold text-ink">{formatDate(day)}</h2>
                {events.length === 0 ? (
                  <p className="text-meta text-ink-subtle">—</p>
                ) : (
                  <ul className="space-y-1.5">
                    {events.map((event) => (
                      <li key={event.id} className="rounded-lg border border-line p-2">
                        <Link
                          to={`/${activeOrganizationId}/subscriptions/${event.subscriptionId}`}
                          className="block text-body-sm font-medium text-ink underline"
                        >
                          {event.subscriptionName}
                        </Link>
                        <p className="text-meta text-ink-muted">
                          {REMINDER_EVENT_LABELS[event.eventType]}
                          {event.categoryName ? ` · ${event.categoryName}` : ''}
                        </p>
                        <p className="tabular text-meta text-ink">
                          {formatMoney(event.amountMinor, event.currency)}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            );
          })}
        </div>
      ) : null}

      {calendar.data ? (
        <p className="mt-3 text-meta text-ink-subtle">
          Dates are shown in {calendar.data.timezone}. An amount is the value of that one
          renewal; RenewRadar never converts between currencies.
        </p>
      ) : null}
    </>
  );
}