/**
 * The Salón list is split in two subtabs: drinks first, everything else
 * (napkins, gloves, containers and other supplies) under "Artículos de cocina".
 * A group lands in the drinks tab when its name is one of these, any case.
 */
export type SalonTab = 'drinks' | 'kitchen';

/** The subtabs on screen: the two stock tabs plus the shopping list. */
export type SalonView = SalonTab | 'shopping';

const DRINK_GROUPS = new Set([
    'sodas', 'soda', 'water', 'agua', 'aguas', 'bebidas', 'drinks',
    'jugos', 'juices', 'cerveza', 'cervezas', 'beer', 'vino', 'vinos', 'wine'
]);

export const salonTabOf = (group: string | null | undefined): SalonTab =>
    DRINK_GROUPS.has((group ?? '').trim().toLowerCase()) ? 'drinks' : 'kitchen';
