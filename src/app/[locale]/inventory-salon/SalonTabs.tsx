'use client';

import { useTranslations } from 'next-intl';
import type { SalonTab, SalonView } from '@/lib/salon/tabs';

/** Bebidas / Artículos de cocina / Lista de compras switch above the Salón tables. */
export default function SalonTabs<T extends SalonView>({ value, onChange, counts, withShopping, shoppingCount }: {
    value: T;
    onChange: (tab: T) => void;
    counts: Record<SalonTab, number>;
    /** Show the Lista de compras tab (the Salón page; not the count/delivery modals). */
    withShopping?: boolean;
    /** Items on the shopping list, once known. */
    shoppingCount?: number | null;
}) {
    const t = useTranslations('SalonLive');
    const tabs: [SalonView, string, number | null][] = [
        ['drinks', t('tabDrinks'), counts.drinks],
        ['kitchen', t('tabKitchen'), counts.kitchen],
        ...(withShopping ? [['shopping', t('tabShopping'), shoppingCount ?? null] as [SalonView, string, number | null]] : [])
    ];
    return (
        <div role="tablist" style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', borderBottom: '1px solid var(--border)' }}>
            {tabs.map(([key, label, count]) => {
                const active = key === value;
                return (
                    <button
                        key={key}
                        role="tab"
                        aria-selected={active}
                        onClick={() => onChange(key as T)}
                        style={{
                            padding: '0.8rem 1.3rem', minHeight: '52px', fontSize: '1.05rem', fontWeight: 600,
                            background: 'none', border: 'none', cursor: 'pointer', marginBottom: '-1px',
                            color: active ? 'var(--accent-primary)' : 'var(--text-secondary)',
                            borderBottom: `3px solid ${active ? 'var(--accent-primary)' : 'transparent'}`
                        }}
                    >
                        {label}{count !== null && <> <span style={{ fontWeight: 500, opacity: 0.8 }}>({count})</span></>}
                    </button>
                );
            })}
        </div>
    );
}
