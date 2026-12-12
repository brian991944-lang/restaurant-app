import EntrarClient from './EntrarClient';

export const dynamic = 'force-dynamic';

/** /entrar — the staff code screen. The middleware sends every locked page here. */
export default async function EntrarPage({ params, searchParams }: {
    params: Promise<{ locale: string }>;
    searchParams: Promise<{ next?: string | string[] }>;
}) {
    const { locale } = await params;
    const { next } = await searchParams;
    const raw = Array.isArray(next) ? next[0] : next;
    const loc = locale === 'en' ? 'en' : 'es';
    // Only send people back inside the app, never to another site.
    const safeNext = raw && raw.startsWith(`/${loc}/`) && !raw.startsWith('//') && !raw.includes('/entrar') ? raw : `/${loc}/inventory`;
    return <EntrarClient locale={loc} next={safeNext} />;
}
