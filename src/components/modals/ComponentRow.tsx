'use client';

import React from 'react';
import { Trash2 } from 'lucide-react';
import { SearchableSelect } from '@/components/ui/SearchableSelect';
import { recipeQtyToStockQty, recipeUnitChoices } from '@/lib/conversion';

import { useLocale } from 'next-intl';

export function ComponentRow({ comp, dbIngredients, updateComponent, removeComponent, resolveCost }: any) {
    const locale = useLocale();

    const dbIng = dbIngredients.find((i: any) => i.id === comp.ingredientId);

    let lineCostStr = '$0.00';
    if (dbIng) {
        const stockQty = recipeQtyToStockQty(parseFloat(comp.quantity) || 0, comp.unit, dbIng);
        const lineCost = stockQty == null ? 0 : resolveCost(dbIng) * stockQty;
        lineCostStr = '$' + lineCost.toFixed(2);
    }

    const unitChoices = recipeUnitChoices(dbIng);
    const metricOptions = unitChoices.map(m => ({ value: m, label: m === 'Units' ? (locale === 'es' ? 'Unidades' : 'Units') : m }));

    return (
        <tr style={{ borderBottom: '1px solid var(--border)' }}>
            <td style={{ padding: '0.5rem' }}>
                <SearchableSelect
                    value={comp.ingredientId}
                    onChange={(val) => updateComponent(comp.id, 'ingredientId', val)}
                    options={dbIngredients.map((item: any) => ({ value: item.id, label: locale === 'es' && item.nameEs ? item.nameEs : item.name }))}
                    placeholder={locale === 'es' ? 'Seleccionar Insumo...' : 'Select Ingredient...'}
                />
            </td>
            <td style={{ padding: '0.5rem' }}>
                <input
                    type="number"
                    step="0.001"
                    min="0"
                    value={comp.quantity}
                    onChange={e => updateComponent(comp.id, 'quantity', e.target.value)}
                    className="input-field"
                    style={{ padding: '0.6rem', width: '100%' }}
                    required
                />
            </td>
            <td style={{ padding: '0.5rem' }}>
                <SearchableSelect
                    value={comp.unit}
                    onChange={val => updateComponent(comp.id, 'unit', val)}
                    options={metricOptions}
                    disabled={unitChoices.length === 1}
                />
            </td>
            <td style={{ padding: '0.5rem', textAlign: 'right', fontWeight: 500, color: 'var(--text-primary)' }}>
                {lineCostStr}
            </td>
            <td style={{ padding: '0.5rem', textAlign: 'center' }}>
                <button type="button" onClick={() => removeComponent(comp.id)} style={{ color: 'var(--danger)', background: 'transparent', border: 'none', cursor: 'pointer', padding: '0.5rem' }}>
                    <Trash2 size={18} />
                </button>
            </td>
        </tr>
    );
}
