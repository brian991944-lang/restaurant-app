'use client';

import { useTranslations } from 'next-intl';
import type { SalonTab } from '@/lib/salon/tabs';

/** Bebidas / Artículos de cocina switch above the Salón tables. */
export default function SalonTabs({ value, onChange, counts }: {
    value: SalonTab;
    onChange: (tab: SalonTab) => void;
    counts: Record<SalonTab, number>;
}) {
    const t = useTranslations('SalonLive');
    const tabs: [SalonTab, string][] = [['drinks', t('tabDrinks')], ['kitchen', t('tabKitchen')]];
    return (
        <div role="tablist" style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', borderBottom: '1px solid var(--border)' }}>
            {tabs.map(([key, label]) => {
                const active = key === value;
                return (
                    <button
                        key={key}
                        role="tab"
                        aria-selected={active}
                        onClick={() => onChange(key)}
                        style={{
                            padding: '0.8rem 1.3rem', minHeight: '52px', fontSize: '1.05rem', fontWeight: 600,
                            background: 'none', border: 'none', cursor: 'pointer', marginBottom: '-1px',
                            color: active ? 'var(--accent-primary)' : 'var(--text-secondary)',
                            borderBottom: `3px solid ${active ? 'var(--accent-primary)' : 'transparent'}`
                        }}
                    >
                        {label} <span style={{ fontWeight: 500, opacity: 0.8 }}>({counts[key]})</span>
                    </button>
                );
            })}
        </div>
    );
}
