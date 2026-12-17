/**
 * Sections of the Salón shopping list, in the order they show and are shared.
 * Stored as these keys; the labels come from the SalonShopping catalog.
 */
export const SHOPPING_SECTIONS = ['drinks', 'dining', 'bathroom', 'cleaning', 'tea', 'other'] as const;
export type ShoppingSection = typeof SHOPPING_SECTIONS[number];

export const isShoppingSection = (value: string): value is ShoppingSection =>
    (SHOPPING_SECTIONS as readonly string[]).includes(value);

export interface ShoppingItem {
    id: string;
    name: string;
    section: ShoppingSection;
    qty: string | null;
    checked: boolean;
    sortOrder: number;
    ingredientId: string | null;
}
