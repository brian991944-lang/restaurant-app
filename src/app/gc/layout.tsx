import type { Metadata, Viewport } from 'next';

// Public gift-card claim page (/gc/<token>). Lives outside [locale] on
// purpose, like /menu: no AppLayout, no AdminContext, no next-intl — the page
// carries both languages itself. No shared root layout exists, so this one
// renders <html>/<body>.
export const metadata: Metadata = {
    title: 'Fusionista — Gift Card',
    description: 'Your Fusionista gift card',
    robots: { index: false, follow: false },
    other: { google: 'notranslate' },
};

export const viewport: Viewport = {
    width: 'device-width',
    initialScale: 1,
    themeColor: '#12afa7',
};

export default function GcLayout({ children }: { children: React.ReactNode }) {
    return (
        <html lang="en">
            <body style={{ margin: 0, background: '#f6f1e8', color: '#1f2937', fontFamily: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" }}>
                {children}
            </body>
        </html>
    );
}
