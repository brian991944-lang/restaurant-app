'use client';

import { Delete } from 'lucide-react';

/**
 * Big-button number pad for the tablet. Shows one dot per digit typed (Toast codes are 3 to 8 digits), never the digits.
 * The parent owns the value; Enter is the parent's submit button.
 */
export default function PinPad({ value, onChange, maxLength = 8, disabled }: {
    value: string;
    onChange: (v: string) => void;
    maxLength?: number;
    disabled?: boolean;
}) {
    const press = (d: string) => { if (!disabled && value.length < maxLength) onChange(value + d); };
    const back = () => { if (!disabled) onChange(value.slice(0, -1)); };
    const key: React.CSSProperties = {
        height: 72, borderRadius: 16, fontSize: '1.75rem', fontWeight: 600,
        background: 'var(--bg-secondary)', color: 'var(--text-primary)', border: '1px solid var(--border)',
        display: 'flex', alignItems: 'center', justifyContent: 'center', userSelect: 'none'
    };
    return (
        <div style={{ width: '100%', maxWidth: 320 }}>
            <div style={{ display: 'flex', justifyContent: 'center', gap: 12, height: 28, marginBottom: 20 }} aria-live="polite">
                {value.length === 0
                    ? <span style={{ width: 48, height: 2, alignSelf: 'center', background: 'var(--text-secondary)', opacity: 0.5 }} />
                    : Array.from({ length: value.length }).map((_, i) => (
                        <span key={i} style={{
                            width: 16, height: 16, borderRadius: '50%', alignSelf: 'center',
                            background: 'var(--text-primary)'
                        }} />
                    ))}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 12 }}>
                {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map(d => (
                    <button key={d} type="button" style={key} onClick={() => press(d)} disabled={disabled}>{d}</button>
                ))}
                <span />
                <button type="button" style={key} onClick={() => press('0')} disabled={disabled}>0</button>
                <button type="button" style={key} onClick={back} disabled={disabled} aria-label="Delete"><Delete size={28} /></button>
            </div>
        </div>
    );
}
