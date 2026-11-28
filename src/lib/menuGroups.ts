/**
 * Top-level navigation of the public menu.
 *
 * The guest sees six tabs (Drinks, Starters, Main Courses, Sides, Desserts,
 * Kids Menu).
 * Each tab is a GROUP of MenuCategory rows; the categories of a group are
 * printed one after another on the same page, and the sub-navigation under the
 * tabs scrolls to each of them.
 *
 * A category belongs to a group by id, and the order of `categoryIds` is the
 * order on the page (MenuCategory.sortOrder is not used inside a group). A
 * category that is listed nowhere becomes its own tab after these six, so a
 * section created in the admin is never silently hidden — add its id here to
 * file it under a group.
 */
import type { MenuCategoryData } from '@/app/menu/offline/types';

export const MENU_GROUPS: { key: string; en: string; es: string; categoryIds: string[] }[] = [
    {
        key: 'drinks',
        en: 'Drinks',
        es: 'Bebidas',
        categoryIds: [
            'cmu55nobi0006z8ab4rrkz3ub', // Drinks
            'cmu55nmjy0001z8abol3tu9ci', // Mocktails
        ],
    },
    {
        key: 'starters',
        en: 'Starters',
        es: 'Entradas',
        categoryIds: [
            'cmu55no3m0005z8ab07l5xfr2', // Appetizers
            'cmcevichesa7f3c91d5e2b648', // Ceviches
            'cmr3x221z0001sh82grtlx4su', // Tapas
            'cmsoupsaladsbef4d89e8d9ab', // Soups and Salads
        ],
    },
    {
        key: 'mains',
        en: 'Main Courses',
        es: 'Platos de Fondo',
        categoryIds: [
            'cmu55nnfx0003z8aba5gtv45y', // Fusionista Specials
            'cmu55nnvq0004z8abgs6bnen6', // Peruvian Classics
            'cmu55nmby0000z8ab1lx47qhf', // Prix Fixe
        ],
    },
    {
        key: 'sides',
        en: 'Sides',
        es: 'Acompañamientos',
        categoryIds: ['cmu55nn800002z8ab93niwvom'],
    },
    {
        key: 'desserts',
        en: 'Desserts',
        es: 'Postres',
        categoryIds: ['cmr3x229n0003sh820f09vb0i'],
    },
    {
        key: 'kids',
        en: 'Kids Menu',
        es: 'Menú Infantil',
        categoryIds: ['cmr3x22l40006sh82h94wp55b'],
    },
];

export type MenuGroup = { key: string; en: string; es: string; sections: MenuCategoryData[] };

export function groupMenu(categories: MenuCategoryData[]): MenuGroup[] {
    const byId = new Map(categories.map(c => [c.id, c]));
    const filed = new Set<string>();
    const groups: MenuGroup[] = [];
    for (const g of MENU_GROUPS) {
        const sections = g.categoryIds
            .map(id => byId.get(id))
            .filter((c): c is MenuCategoryData => !!c);
        sections.forEach(c => filed.add(c.id));
        if (sections.length > 0) groups.push({ key: g.key, en: g.en, es: g.es, sections });
    }
    for (const c of categories) {
        if (!filed.has(c.id)) groups.push({ key: c.id, en: c.nameEn, es: c.nameEs, sections: [c] });
    }
    return groups;
}
