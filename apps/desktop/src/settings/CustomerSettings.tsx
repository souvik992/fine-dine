import { formatINR, type CustomerList, type CustomerView } from '@dinepos/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useApp } from '../app-context.js';
import { SectionHeader } from './common.js';

const TYPE: Record<CustomerView['lastType'], string> = { dine_in: 'Dine-in', takeaway: 'Takeaway', delivery: 'Delivery', online: 'Online' };

const day = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
};

/** Settings › Customers: everybody who gave a name or mobile on an order, with what they spent. Owner / admin only. */
export function CustomerSettings() {
  const { api } = useApp();
  const [query, setQuery] = useState('');
  // ask the server a moment after typing stops, not on every key
  const [q, setQ] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setQ(query.trim()), 250);
    return () => clearTimeout(t);
  }, [query]);

  const list = useQuery({
    queryKey: ['customers', q],
    queryFn: () => api.get<CustomerList>(`/v1/customers${q ? `?${new URLSearchParams({ q })}` : ''}`),
    placeholderData: keepPreviousData,
  });
  const customers = list.data?.customers;
  const total = list.data?.total ?? 0;

  return (
    <>
      <SectionHeader
        title="Customers"
        subtitle="Everyone who gave a name or mobile number on an order (takeaway, delivery, online, or at the bill). The same mobile number counts as one customer, however it was typed."
      />
      <div className="relative mb-3">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
        <input
          className="input w-full pl-9"
          placeholder="Search by name or mobile number"
          aria-label="Search customers"
          maxLength={60}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && query) {
              e.stopPropagation();
              setQuery('');
            }
          }}
        />
      </div>
      {customers ? (
        <p className="mb-2 text-xs text-muted-foreground" role="status">
          {total === 1 ? '1 customer' : `${total} customers`}
          {q ? ` ${total === 1 ? 'matches' : 'match'} “${q}”` : ''}
          {total > customers.length ? ` · showing the latest ${customers.length}; search to narrow down` : ''}
        </p>
      ) : null}
      <div className="overflow-x-auto rounded-xl border border-border bg-card">
        <table className="w-full text-sm" aria-label="Customers">
          <thead className="bg-muted text-left">
            <tr>
              <th className="p-3">Name</th>
              <th>Mobile</th>
              <th>Address</th>
              <th>GSTIN</th>
              <th className="text-right">Orders</th>
              <th className="text-right">Spent</th>
              <th className="text-right">Points</th>
              <th className="pl-4">First visit</th>
              <th className="pr-3">Last visit</th>
            </tr>
          </thead>
          <tbody>
            {!customers ? (
              <tr>
                <td colSpan={9} className="p-6 text-center text-muted-foreground">
                  {list.isError ? 'Could not load the customers.' : 'Loading…'}
                </td>
              </tr>
            ) : customers.length === 0 ? (
              <tr>
                <td colSpan={9} className="p-6 text-center text-muted-foreground">
                  {q ? 'No customer with this name or mobile number.' : 'No customers yet. They appear here once a name or mobile is typed on an order.'}
                </td>
              </tr>
            ) : (
              customers.map((c) => (
                <tr key={c.key} className="border-t border-border align-top" data-customer={c.key}>
                  <td className="p-3 font-semibold">{c.name ?? <span className="font-normal text-muted-foreground">No name</span>}</td>
                  <td className="py-3 tabular-nums whitespace-nowrap">{c.phone ?? '—'}</td>
                  <td className="max-w-64 py-3 text-xs">{c.address ?? '—'}</td>
                  <td className="py-3 font-mono text-xs">{c.gstin ?? '—'}</td>
                  <td className="py-3 text-right tabular-nums">{c.orders}</td>
                  <td className="py-3 text-right tabular-nums whitespace-nowrap">{formatINR(c.spentPaise)}</td>
                  <td className="py-3 text-right tabular-nums">{c.points || '—'}</td>
                  <td className="py-3 pl-4 whitespace-nowrap">{day(c.firstVisit)}</td>
                  <td className="py-3 pr-3 whitespace-nowrap">
                    {day(c.lastVisit)}
                    <span className="block text-xs text-muted-foreground">{TYPE[c.lastType]}</span>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}
