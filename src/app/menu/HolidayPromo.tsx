'use client';

import { useEffect, useState } from 'react';
import type { MenuPromoData } from './offline/types';

// Christmas Eve takeout bundle — a pop-up over the installed tablet menu.
//
// Who sees it: only the installed (standalone) iPads on the floor. A guest's
// phone and the website embed never do. Add ?promo=1 to /menu to preview it in
// any browser tab.
// When: at launch, and again once the tablet has sat untouched for IDLE_MS, so
// the next table that picks it up sees it, and again when the folio lid is
// opened after the iPad slept for at least WAKE_MIN_MS (a quick close-and-open
// at the same table doesn't bring it back). Once closed, a "Christmas Catering"
// pill in the top-right corner reopens it. It all stops on its own at the order
// deadline (PROMO_ENDS_AT) — nothing to remember to turn off.
//
// Uploaded pop-up: once the admin uploads an image in Menú > Popup iPad, it
// replaces this coded one. The admin's switch turns it on or off and an
// optional end time stops it; the timing above (launch, idle, lid, corner
// pill) is the same, and the pill reads the admin's label. With nothing
// uploaded (promo null), the coded Nochebuena pop-up below shows as before.
//
// Sizing: every length in menu.css's .mp-promo-* rules is a multiple of --pu,
// one 1024th of the card's width, so the 1024x768 design scales to any tablet
// without a transform (see the house rule on transforms above modals).
const PROMO_ENDS_AT = Date.parse('2026-12-23T12:00:00-05:00');
const IDLE_MS = 5 * 60 * 1000;
const WAKE_MIN_MS = 2 * 60 * 1000;

type Lang = 'en' | 'es';

const PROMO_TEXT: Record<Lang, {
    eyebrow: string; headline: string; sub: string;
    forFour: string; forSix: string; dinner: string; perPerson: string;
    rows: string[]; note: string; pill: string;
    toOrder: string; call: string; swap: string; more: string; close: string;
    logoAlt: string; reopen: string;
}> = {
    en: {
        eyebrow: 'Christmas Eve takeout / December 24 pickup',
        headline: 'Let us cook for you.',
        sub: 'Bring a little of Peru to your table this Christmas.',
        forFour: 'For four',
        forSix: 'For six',
        dinner: 'Dinner',
        perPerson: 'Under $40 per person',
        rows: [
            'Lomo Saltado or Salmon a la Maracuyá',
            'Chaufa: chicken, shrimp, Amazónico',
            'Ají de Gallina Croquettes',
            'Pasta al Pesto Peruano',
            'Desserts',
            'Pitchers of Chicha or Passion Fruit',
        ],
        note: 'Pesto contains almonds and walnuts. Ask for a nut-free swap.',
        pill: 'Takeout only · Order by Dec 23 at noon · Pickup Dec 24, 11 am to 3 pm',
        toOrder: 'To order',
        call: 'Tell your server or call (862) 846-4874',
        swap: 'Want to swap a main or an appetizer? Give us a call and we’ll send you a personalized quote.',
        more: 'More than six guests? Call us for a custom order.',
        close: 'Close',
        logoAlt: 'Fusionista — Modern Peruvian Cuisine',
        reopen: 'Christmas Catering',
    },
    es: {
        eyebrow: 'Nochebuena para llevar / Recojo el 24 de diciembre',
        headline: 'Cocinamos por ti.',
        sub: 'Lleva un poco del Perú a tu mesa esta Navidad.',
        forFour: 'Para cuatro',
        forSix: 'Para seis',
        dinner: 'Cena',
        perPerson: 'Menos de $40 por persona',
        rows: [
            'Lomo Saltado o Salmón a la Maracuyá',
            'Chaufa: pollo, camarones o Amazónico',
            'Croquetas de Ají de Gallina',
            'Pasta al Pesto Peruano',
            'Postres',
            'Jarras de Chicha o Maracuyá',
        ],
        note: 'El pesto contiene almendras y nueces. Pide el cambio sin frutos secos.',
        pill: 'Solo para llevar · Ordena hasta el 23 dic, 12 pm · Recojo 24 dic, 11 am a 3 pm',
        toOrder: 'Para ordenar',
        call: 'Avísale a tu mesero o llama al (862) 846-4874',
        swap: '¿Quieres cambiar un plato de fondo o una entrada? Llámanos y te enviamos una cotización personalizada.',
        more: '¿Más de seis personas? Llámanos para un pedido a medida.',
        close: 'Cerrar',
        logoAlt: 'Fusionista — Cocina Peruana Moderna',
        reopen: 'Catering de Navidad',
    },
};

// Bundle for four / bundle for six, in the same order as PROMO_TEXT.rows.
const QUANTITIES: [number, number][] = [[2, 3], [2, 3], [2, 3], [2, 3], [4, 6], [2, 4]];

export default function HolidayPromo({ lang, standalone, promo }: { lang: Lang; standalone: boolean; promo: MenuPromoData | null }) {
    // Which pop-up runs and until when. 'none' = an uploaded one switched off.
    const kind: 'coded' | 'upload' | 'none' = !promo ? 'coded' : promo.enabled ? 'upload' : 'none';
    const parsedEnd = promo?.endsAt ? Date.parse(promo.endsAt) : NaN;
    const endsAt = kind === 'coded' ? PROMO_ENDS_AT : Number.isFinite(parsedEnd) ? parsedEnd : Infinity;
    const [open, setOpen] = useState(false);
    // True on the tablets (or with ?promo=1) while the promo runs: the pill in
    // the corner is offered whenever the pop-up is closed.
    const [active, setActive] = useState(false);

    useEffect(() => {
        const preview = new URLSearchParams(window.location.search).get('promo') === '1';
        if (!standalone && !preview) return;
        if (kind === 'none' || Date.now() >= endsAt) {
            setActive(false);
            setOpen(false);
            return;
        }
        setActive(true);
        // A beat after launch, so the menu paints first and the pop-up fades in over it.
        const first = window.setTimeout(() => setOpen(true), 400);
        // Stop offering the pill at the deadline even if the app stays open.
        const end = Number.isFinite(endsAt)
            ? window.setTimeout(() => {
                setActive(false);
                setOpen(false);
            }, Math.min(endsAt - Date.now(), 2 ** 31 - 1))
            : null;

        let timer: number | null = null;
        const arm = () => {
            if (timer !== null) window.clearTimeout(timer);
            timer = window.setTimeout(() => {
                if (Date.now() < endsAt) setOpen(true);
            }, IDLE_MS);
        };
        const events = ['pointerdown', 'keydown', 'scroll'] as const;
        events.forEach(e => window.addEventListener(e, arm, { passive: true }));
        arm();

        // Folio lid: closing it hides the page, opening it shows it again
        // (Safari resumes the page, it does not reload it, so the launch timer
        // above doesn't run again). Bring the pop-up back on wake if the lid
        // stayed shut for WAKE_MIN_MS or more.
        let hiddenAt: number | null = null;
        const onVisibility = () => {
            if (document.visibilityState === 'hidden') {
                hiddenAt = Date.now();
                return;
            }
            const slept = hiddenAt !== null ? Date.now() - hiddenAt : 0;
            hiddenAt = null;
            if (slept >= WAKE_MIN_MS && Date.now() < endsAt) setOpen(true);
            arm();
        };
        document.addEventListener('visibilitychange', onVisibility);

        return () => {
            window.clearTimeout(first);
            if (end !== null) window.clearTimeout(end);
            if (timer !== null) window.clearTimeout(timer);
            events.forEach(e => window.removeEventListener(e, arm));
            document.removeEventListener('visibilitychange', onVisibility);
        };
    }, [standalone, kind, endsAt]);

    // Same pattern as the dish lightbox: lock the page behind, close on Escape.
    useEffect(() => {
        if (!open) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setOpen(false);
        };
        window.addEventListener('keydown', onKey);
        const prevOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        return () => {
            window.removeEventListener('keydown', onKey);
            document.body.style.overflow = prevOverflow;
        };
    }, [open]);

    const t = PROMO_TEXT[lang];
    if (!active || kind === 'none') return null;
    const uploaded = kind === 'upload' && promo ? promo : null;
    const label = uploaded ? (lang === 'es' ? uploaded.labelEs : uploaded.labelEn) || t.reopen : t.reopen;
    if (!open) {
        return (
            <button className="mp-promo-reopen" onClick={() => setOpen(true)}>
                <span className="mp-promo-reopen-star" aria-hidden="true">✦</span>
                {label}
            </button>
        );
    }

    if (uploaded) {
        return (
            <div className="mp-promo" role="dialog" aria-modal="true" aria-label={label} onClick={() => setOpen(false)}>
                <div className="mp-promo-upload" onClick={e => e.stopPropagation()}>
                    <img className="mp-promo-upload-img" src={uploaded.imageUrl} alt={label} />
                    <button className="mp-promo-close" onClick={() => setOpen(false)} aria-label={t.close}>
                        <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true">
                            <path d="M4 4l12 12M16 4L4 16" />
                        </svg>
                    </button>
                </div>
            </div>
        );
    }

    return (
        <div className="mp-promo" role="dialog" aria-modal="true" aria-label={t.headline} onClick={() => setOpen(false)}>
            <div className="mp-promo-card" onClick={e => e.stopPropagation()}>
                <img className="mp-promo-bg" src="/menu/promo/nochebuena-bg.jpg" alt="" aria-hidden="true" />
                <img className="mp-promo-logo" src="/menu/promo/nochebuena-logo.png" alt={t.logoAlt} />

                <div className="mp-promo-body">
                    <p className="mp-promo-eyebrow">{t.eyebrow}</p>
                    <h2 className="mp-promo-headline">{t.headline}</h2>
                    <p className="mp-promo-sub">{t.sub}</p>
                    <div className="mp-promo-rule" aria-hidden="true"><span /><i /><span /></div>

                    <div className="mp-promo-table">
                        <div className="mp-promo-prices">
                            <div className="mp-promo-price">
                                <span className="mp-promo-label">{t.forFour}</span>
                                <span className="mp-promo-amount">$159</span>
                            </div>
                            <div className="mp-promo-price">
                                <span className="mp-promo-dinner">{t.dinner}</span>
                                <span className="mp-promo-perperson">{t.perPerson}</span>
                            </div>
                            <div className="mp-promo-price">
                                <span className="mp-promo-label">{t.forSix}</span>
                                <span className="mp-promo-amount">$239</span>
                            </div>
                        </div>
                        <div className="mp-promo-rows">
                            {t.rows.map((row, i) => (
                                <div className="mp-promo-row" key={row}>
                                    <span className="mp-promo-qty">{QUANTITIES[i][0]}</span>
                                    <span>{row}</span>
                                    <span className="mp-promo-qty">{QUANTITIES[i][1]}</span>
                                </div>
                            ))}
                        </div>
                        <p className="mp-promo-note">{t.note}</p>
                        <p className="mp-promo-pill">{t.pill}</p>
                    </div>
                </div>

                <div className="mp-promo-footer">
                    <p className="mp-promo-toorder">{t.toOrder}</p>
                    <p className="mp-promo-call">{t.call}</p>
                    <p className="mp-promo-small">{t.swap}</p>
                    <p className="mp-promo-small">{t.more}</p>
                </div>

                <button className="mp-promo-close" onClick={() => setOpen(false)} aria-label={t.close}>
                    <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true">
                        <path d="M4 4l12 12M16 4L4 16" />
                    </svg>
                </button>
            </div>
        </div>
    );
}
