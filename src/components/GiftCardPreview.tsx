'use client';

import { DESIGN_GEOMETRY, designImageUrl, type GiftCardDesign } from '@/lib/giftCard/designs';

/**
 * Live preview of a gift card: the chosen design with the values laid on its
 * lines, using the same geometry the PDF uses. Sizes follow the box width
 * (container query units), so it is faithful at any width. Used by the staff
 * form and by the customer's claim page, so it takes plain strings only — no
 * translation namespace, no money parsing.
 */
export default function GiftCardPreview({ design, to, amount, from, expires, code, codePlaceholder = false, maxWidth = '760px' }: {
    design: GiftCardDesign;
    to: string;
    /** Already formatted ("$150.00"), or empty. */
    amount: string;
    from: string;
    /** MM/DD/YYYY. */
    expires: string;
    code: string;
    /** Draw the code faded (not known yet). */
    codePlaceholder?: boolean;
    maxWidth?: string;
}) {
    const geo = DESIGN_GEOMETRY[design];
    const values: Record<keyof typeof geo.rows, string> = { to: to.trim(), amount, from: from.trim(), expires, code };
    const color = `rgb(${geo.color[0]}, ${geo.color[1]}, ${geo.color[2]})`;
    return (
        <div style={{ containerType: 'inline-size', width: '100%', maxWidth }}>
            <style>{`@font-face { font-family: 'Belleza GC'; src: url('/gift-card/Belleza-Regular.ttf') format('truetype'); font-display: swap; }`}</style>
            <div style={{ position: 'relative', width: '100%', aspectRatio: '1536 / 1024', borderRadius: '10px', overflow: 'hidden', boxShadow: '0 2px 10px rgba(0,0,0,0.2)', background: '#e5e7eb' }}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={designImageUrl(design)} alt="" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', display: 'block' }} />
                {(Object.keys(geo.rows) as (keyof typeof geo.rows)[]).map(k => {
                    const line = geo.rows[k];
                    const v = values[k];
                    if (!v) return null;
                    return (
                        <span
                            key={k}
                            style={{
                                position: 'absolute',
                                left: `${(line.x0 / 1536) * 100}%`,
                                width: `${((line.x1 - line.x0) / 1536) * 100}%`,
                                bottom: `${((1024 - line.y + 9) / 1024) * 100}%`,
                                fontFamily: "'Belleza GC', 'Belleza', sans-serif",
                                fontSize: `${(geo.fontSize / 1536) * 100}cqw`,
                                lineHeight: 1,
                                color,
                                textAlign: 'center',
                                whiteSpace: 'nowrap',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                padding: '0 0.5%',
                                boxSizing: 'border-box',
                                opacity: k === 'code' && codePlaceholder ? 0.45 : 1,
                            }}
                        >
                            {v}
                        </span>
                    );
                })}
            </div>
        </div>
    );
}
