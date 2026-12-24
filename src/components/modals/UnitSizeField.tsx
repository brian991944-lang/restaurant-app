'use client';

import React from 'react';
import { ALLOWED_METRICS } from '@/lib/conversion';

/**
 * "One unit holds…" for an ingredient counted in Units: stock stays in units,
 * recipes can then ask for it by weight or volume.
 */
export default function UnitSizeField({ size, unit, onSize, onUnit, label, hint }: {
    size: string;
    unit: string;
    onSize: (val: string) => void;
    onUnit: (val: string) => void;
    label: string;
    hint: string;
}) {
    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
            <label style={{ fontSize: '0.9rem', color: 'var(--text-secondary)' }}>{label}</label>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
                <input
                    type="number"
                    step="0.01"
                    min="0"
                    className="input-field"
                    placeholder="32"
                    value={size}
                    onChange={e => onSize(e.target.value)}
                />
                <select className="input-field" value={unit} onChange={e => onUnit(e.target.value)}>
                    {ALLOWED_METRICS.filter(m => m.toLowerCase() !== 'units').map(m => (
                        <option key={m} value={m}>{m}</option>
                    ))}
                </select>
            </div>
            <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>{hint}</span>
        </div>
    );
}
