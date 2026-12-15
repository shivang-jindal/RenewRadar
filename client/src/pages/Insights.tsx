/**
 * Spend insights (Part E / E3.1, E3.7).
 *
 * Every figure comes from the saved subscriptions. Amounts are always grouped
 * per currency - RenewRadar stores no exchange rates - and the forecast is
 * labelled as an estimate, not a bill.
 */

import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';

import type { CurrencyAmount, SpendInsights } from '@renewradar/shared';

import { api } from '../lib/api';
import { formatDate, formatMoney } from '../lib/format';
import { useSession } from '../lib/session';
import { Card, EmptyState, ErrorState, PageHeader, Skeleton } from '../components/ui';
import { CurrencyAmounts, MetricCard } from '../components/patterns';

export function InsightsPage() {
  const { activeOrganizationId } = useSession();

  const insights = useQuery({
    queryKey: ['renewradar', activeOrganizationId, 'insights'],
    queryFn: () => api.get<SpendInsights>(`/${activeOrganizationId}/reports/spend`),
    enabled: Boolean(activeOrganizationId),
  });

  if (insights.isError) {
    return (
      <>
        <PageHeader title="Insights" />
        <Card>
          <ErrorState
            message="Could not load your spend insights."
            onRetry={() => void insights.refetch()}
          />
        </Card>
      </>
    );
  }

  if (insights.isLoading) {
    return (
      <>
        <PageHeader title="Insights" description="Loading your spend picture…" />
        <div className="space-y-4" role="status" aria-label="Loading spend insights">
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {[0, 1, 2, 3].map((index) => (
              <Card key={index}>
                <Skeleton className="h-4 w-24" />
                <Skeleton className="mt-3 h-7 w-32" />
              </Card>
            ))}
          </div>
          <Card>
            <Skeleton className="h-5 w-40" />
            <div className="mt-4 space-y-2">
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
            </div>
          </Card>
          <div className="grid gap-4 lg:grid-cols-2">
            {[0, 1].map((index) => (
              <Card key={index}>
                <Skeleton className="h-5 w-40" />
                <div className="mt-4 space-y-2">
                  <Skeleton className="h-8 w-full" />
                  <Skeleton className="h-8 w-full" />
                </div>
              </Card>
            ))}
          </div>
        </div>
      </>
    );
  }

  const data = insights.data;
  const forecastRenewals = (data?.renewalForecast ?? []).reduce(
    (sum, month) => sum + month.renewalCount,
    0,
  );

  return (
    <>
      <PageHeader
        title="Insights"
        description={
          data
            ? `Derived from your saved subscriptions, as of ${formatDate(data.asOf)} (${data.timezone}).`
            : 'Loading your spend picture…'
        }
      />

      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <MetricCard
            label="Monthly recurring"
            value={
              <CurrencyAmounts
                amounts={data?.monthlyByCurrency ?? []}
                format={formatMoney}
                emptyLabel="No spend yet"
              />
            }
            hint="Normalised estimate, grouped per currency."
          />
          <MetricCard
            label="Annualised estimate"
            value={
              <CurrencyAmounts
                amounts={data?.annualizedByCurrency ?? []}
                format={formatMoney}
                emptyLabel="Nothing to annualise"
              />
            }
            hint="Monthly figure × 12, not a bill forecast."
          />
          <MetricCard
            label="Currencies tracked"
            value={data?.monthlyByCurrency.length ?? 0}
            hint="Each is reported separately; never summed."
          />
          <MetricCard
            label="Renewals next 6 months"
            value={forecastRenewals}
            hint="Projected from the recorded cadence."
          />
        </div>

        <Card
          title="Spend by billing cadence"
          description="Monthly-equivalent cost per cadence, grouped by currency."
        >
          {(data?.byCadence ?? []).length === 0 ? (
            <EmptyState
              title="Nothing to break down"
              description="Add a subscription and its cadence appears here."
            />
          ) : (
            <div className="overflow-x-auto"><table className="w-full text-left text-body-sm">
              <caption className="sr-only">Monthly-equivalent spend per billing cadence</caption>
              <thead>
                <tr className="border-b border-line text-meta text-ink-muted uppercase">
                  <th scope="col" className="py-2 font-semibold">Cadence</th>
                  <th scope="col" className="py-2 text-right font-semibold">Subscriptions</th>
                  <th scope="col" className="py-2 text-right font-semibold">Monthly equivalent</th>
                </tr>
              </thead>
              <tbody>
                {data!.byCadence.map((row) => (
                  <tr key={row.intervalUnit} className="border-b border-line last:border-0">
                    <td className="py-2 text-ink">{row.label}</td>
                    <td className="tabular py-2 text-right">{row.subscriptionCount}</td>
                    <td className="tabular py-2 text-right">
                      {row.monthlyByCurrency
                        .map((entry) => formatMoney(entry.amountMinor, entry.currency))
                        .join(' · ')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          )}
        </Card>

        <div className="grid gap-4 lg:grid-cols-2">
          <Card
            title="Most expensive subscriptions"
            description={data?.notes.top ?? 'Ranked within each currency.'}
          >
            {(data?.topByCurrency ?? []).length === 0 ? (
              <EmptyState title="Nothing recorded" description="No live subscription has a cost yet." />
            ) : (
              <div className="space-y-4">
                {data!.topByCurrency.map((group) => (
                  <section key={group.currency}>
                    <h3 className="mb-1 text-meta font-semibold tracking-wide text-ink-muted uppercase">
                      {group.currency}
                    </h3>
                    <ul className="divide-y divide-line">
                      {group.items.map((item) => (
                        <li key={item.subscriptionId} className="flex items-center justify-between gap-3 py-2">
                          <div className="min-w-0">
                            <Link
                              to={`/${activeOrganizationId}/subscriptions/${item.subscriptionId}`}
                              className="block truncate text-body-sm font-medium text-ink underline"
                            >
                              {item.name}
                            </Link>
                            <p className="text-meta text-ink-muted">
                              {item.vendorName} · {item.intervalLabel}
                              {item.nextRenewalDate ? ` · renews ${formatDate(item.nextRenewalDate)}` : ''}
                            </p>
                          </div>
                          <span className="tabular shrink-0 text-body-sm font-medium">
                            {formatMoney(item.monthlyEquivalentMinor, item.currency)}
                            <span className="text-meta font-normal text-ink-subtle">/mo</span>
                          </span>
                        </li>
                      ))}
                    </ul>
                  </section>
                ))}
              </div>
            )}
          </Card>

          <Card title="Six-month renewal forecast" description={data?.notes.forecast}>
            {(data?.renewalForecast ?? []).length === 0 ? (
              <EmptyState title="Nothing to forecast" description="No live subscription has a renewal date." />
            ) : (
              <div className="overflow-x-auto"><table className="w-full text-left text-body-sm">
                <caption className="sr-only">Projected renewals per month, grouped by currency</caption>
                <thead>
                  <tr className="border-b border-line text-meta text-ink-muted uppercase">
                    <th scope="col" className="py-2 font-semibold">Month</th>
                    <th scope="col" className="py-2 text-right font-semibold">Renewals</th>
                    <th scope="col" className="py-2 text-right font-semibold">Projected</th>
                  </tr>
                </thead>
                <tbody>
                  {data!.renewalForecast.map((month) => (
                    <tr key={month.month} className="border-b border-line last:border-0">
                      <td className="py-2 text-ink">{month.label}</td>
                      <td className="tabular py-2 text-right">{month.renewalCount}</td>
                      <td className="tabular py-2 text-right">
                        {month.byCurrency.length === 0 ? (
                          <span className="text-ink-subtle">—</span>
                        ) : (
                          month.byCurrency
                            .map((entry) => formatMoney(entry.amountMinor, entry.currency))
                            .join(' · ')
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table></div>
            )}
          </Card>
        </div>

        <div className="grid gap-4 lg:grid-cols-2">
          <Card
            title="Spend by category"
            description="Monthly equivalent, grouped per currency."
          >
            {(data?.byCategory ?? []).length === 0 ? (
              <EmptyState title="No categorized spend" description="Assign a category to a subscription to see the split." />
            ) : (
              <div className="overflow-x-auto"><table className="w-full text-left text-body-sm">
                <caption className="sr-only">Monthly spend per category, by currency</caption>
                <thead>
                  <tr className="border-b border-line text-meta text-ink-muted uppercase">
                    <th scope="col" className="py-2 font-semibold">Category</th>
                    <th scope="col" className="py-2 text-right font-semibold">Monthly</th>
                  </tr>
                </thead>
                <tbody>
                  {data!.byCategory.map((category) => (
                    <tr key={category.categoryId ?? 'uncategorized'} className="border-b border-line last:border-0">
                      <td className="py-2 text-ink">{category.categoryName}</td>
                      <td className="tabular py-2 text-right">{amountList(category.monthlyByCurrency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table></div>
            )}
          </Card>

          <Card title="Price change log" description={data?.notes.priceChanges}>
            {(data?.priceChanges ?? []).length === 0 ? (
              <EmptyState
                title="No price changes"
                description="A change is recorded whenever an amount is edited or imported."
              />
            ) : (
              <div className="overflow-x-auto"><table className="w-full text-left text-body-sm">
                <caption className="sr-only">Recorded price changes</caption>
                <thead>
                  <tr className="border-b border-line text-meta text-ink-muted uppercase">
                    <th scope="col" className="py-2 font-semibold">Subscription</th>
                    <th scope="col" className="py-2 font-semibold">Effective</th>
                    <th scope="col" className="py-2 text-right font-semibold">Change</th>
                  </tr>
                </thead>
                <tbody>
                  {data!.priceChanges.map((row, index) => (
                    <tr key={`${row.subscriptionId}-${row.effectiveDate}-${index}`} className="border-b border-line last:border-0">
                      <td className="py-2">
                        <Link
                          to={`/${activeOrganizationId}/subscriptions/${row.subscriptionId}`}
                          className="text-ink underline"
                        >
                          {row.subscriptionName}
                        </Link>
                        <span className="block text-meta text-ink-subtle">{row.source.replace(/_/g, ' ')}</span>
                      </td>
                      <td className="tabular py-2">{formatDate(row.effectiveDate)}</td>
                      <td className="tabular py-2 text-right">
                        {row.currencyChanged ? (
                          <span className="text-meta text-warning">currency changed</span>
                        ) : (
                          <span
                            className={
                              row.direction === 'increase'
                                ? 'text-danger'
                                : row.direction === 'decrease'
                                  ? 'text-success'
                                  : 'text-ink-muted'
                            }
                          >
                            {row.changeMinor > 0 ? '+' : ''}
                            {row.changeMinor} minor units
                            {row.changePercent !== null ? ` (${row.changePercent > 0 ? '+' : ''}${row.changePercent}%)` : ''}
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table></div>
            )}
          </Card>
        </div>

        {data ? (
          <p className="rounded-lg border border-line bg-surface-sunken px-3 py-2 text-body-sm text-ink-muted">
            {data.currencyGroupingNotice}
          </p>
        ) : null}
      </div>
    </>
  );
}

function amountList(amounts: CurrencyAmount[]): string {
  if (amounts.length === 0) return '—';
  return amounts.map((entry) => formatMoney(entry.amountMinor, entry.currency)).join(' · ');
}
