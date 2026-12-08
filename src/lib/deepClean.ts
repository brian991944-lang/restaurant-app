// Limpieza Profunda tasks are the TASK items whose category is named
// "Limpieza Profunda" (accents and case ignored). Matched by name, like the
// Descongelar category, so no new column is needed on Ingredient or Category.
export const isDeepCleanCategory = (name: string | null | undefined): boolean =>
    !!name && name.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().includes('limpieza profunda');
