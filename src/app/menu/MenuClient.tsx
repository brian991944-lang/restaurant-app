'use client';

import { Fragment, useEffect, useRef, useState } from 'react';
import { MENU_TAGS } from '@/lib/menuTags';
import { allergenLabel, normalizeAllergens, TAG_TO_ALLERGEN } from '@/lib/allergens';
import { MENU_GLOSSARY } from '@/lib/menuGlossary';
import { groupMenu } from '@/lib/menuGroups';
import { coverOf, hasMedia, photosOf, type MediaVariant } from './offline/media';
import { useOfflineMenu } from './offline/useOfflineMenu';
import StaffPanel, { formatClock } from './offline/StaffPanel';
import HolidayPromo from './HolidayPromo';
import type { MenuCategoryData, MenuItemData, MenuPromoData, SyncState } from './offline/types';

const THEME_STORAGE_KEY = 'fusionista-menu-theme';
const LANG_STORAGE_KEY = 'fusionista-menu-lang';

// Runs while the HTML is still parsing (before first paint) so the body class
// matches the visitor's stored theme even though layout.tsx pre-applies
// menu-dark. Default (nothing stored) is light.
const THEME_SYNC_SCRIPT = `try{document.body.classList.toggle('menu-dark',localStorage.getItem('${THEME_STORAGE_KEY}')==='dark')}catch(e){}`;

// MenuCategoryData / MenuItemData live in ./offline/types so the server page,
// this component and the offline snapshot agree on one shape.

type Lang = 'en' | 'es';
type Theme = 'light' | 'dark';

// A lightbox slide: one of the dish's photos, or its video as the last slide.
type Slide = { kind: 'photo'; src: string; index: number } | { kind: 'video'; src: string; poster: string | null };

const CROSSFADE_MS = 450;

const UI_TEXT: Record<Lang, {
    empty: string; comingSoon: string; videoTab: string;
    close: string; view: string; prevPhoto: string; nextPhoto: string;
    photoSoon: string; houseFavorite: string; glossaryTitle: string; soldOut: string;
    contains: string; servedRaw: string; rawAdvisory: string; crossContact: string;
}> = {
    en: {
        empty: 'Menu coming soon.',
        comingSoon: 'Coming soon',
        videoTab: 'Video',
        close: 'Close',
        view: 'View',
        prevPhoto: 'Previous photo',
        nextPhoto: 'Next photo',
        photoSoon: 'Photo coming soon',
        houseFavorite: 'House favorite',
        glossaryTitle: 'Words that help',
        soldOut: 'Sold out',
        contains: 'Contains',
        servedRaw: 'Served raw *',
        rawAdvisory: '* Served raw. Consuming raw or undercooked meats, poultry, seafood, shellfish or eggs may increase your risk of foodborne illness.',
        crossContact: 'Our kitchen handles milk, eggs, fish, shellfish, tree nuts, peanuts, wheat, soy and sesame. We cannot guarantee any dish is free of an allergen — please tell your server before you order.',
    },
    es: {
        empty: 'Menú disponible próximamente.',
        comingSoon: 'Disponible próximamente',
        videoTab: 'Video',
        close: 'Cerrar',
        view: 'Ver',
        prevPhoto: 'Foto anterior',
        nextPhoto: 'Foto siguiente',
        photoSoon: 'Foto próximamente',
        houseFavorite: 'Favorito de la casa',
        glossaryTitle: 'Palabras que ayudan',
        soldOut: 'Agotado',
        contains: 'Contiene',
        servedRaw: 'Se sirve crudo *',
        rawAdvisory: '* Se sirve crudo. El consumo de carnes, aves, pescados, mariscos o huevos crudos o poco cocidos puede aumentar su riesgo de enfermedades transmitidas por alimentos.',
        crossContact: 'Nuestra cocina maneja leche, huevo, pescado, mariscos, frutos secos, maní, trigo, soya y ajonjolí. No podemos garantizar que un plato esté libre de algún alérgeno — por favor avísele a su mesero antes de ordenar.',
    },
};

// Freshness line for the installed app (Spanish: it is read by the floor
// team, not guests). Plain about being offline: a server must be able to tell
// at a glance whether "Actualizado 9:14 AM" is still being refreshed.
function syncLineOf(sync: SyncState | null): { text: string; offline: boolean } | null {
    if (!sync || !sync.loaded) return null;
    const updated = sync.lastSyncAt ? `Actualizado ${formatClock(sync.lastSyncAt)}` : 'Menú aún no sincronizado';
    const offline = !sync.online || !!sync.offlineSince;
    if (offline) {
        const since = sync.offlineSince ?? sync.lastAttemptAt;
        const sinceText = since ? ` desde ${formatClock(since)}` : '';
        return {
            text: `Sin conexión${sinceText} · ${sync.lastSyncAt ? `última actualización ${formatClock(sync.lastSyncAt)}` : 'sin menú sincronizado'}`,
            offline: true,
        };
    }
    return { text: sync.syncing && !sync.lastSyncAt ? 'Actualizando…' : updated, offline: false };
}

const STAFF_TAPS = 5;
const STAFF_TAP_WINDOW_MS = 2000;

function formatPrice(price: number): string {
    return price % 1 === 0 ? `$${price}` : `$${price.toFixed(2)}`;
}

// Card prices carry no dollar sign (design); the lightbox keeps formatPrice's "$".
function formatPriceBare(price: number): string {
    return formatPrice(price).slice(1);
}

// Photo URLs come from ./offline/media, which resolves each photo's web/full
// pair. Which variant this launch uses is decided once, below, from
// `standalone` — the installed iPads get full-res, a phone browser gets the
// web copy. Nothing else in this file touches photoUrl/photoUrlFull directly.

const PlayGlyph = ({ size = 10 }: { size?: number }) => (
    <svg width={size} height={size} viewBox="0 0 10 10" aria-hidden="true">
        <path d="M1 0 L10 5 L1 10 Z" fill="currentColor" />
    </svg>
);

// One line glyph per allergen, drawn on a 16x16 grid at 1.1 stroke so each
// still reads at 15px. They are identification aids beside a word, never the
// warning on their own — the label always ships with them.
const ALLERGEN_GLYPHS: Record<string, React.ReactNode> = {
    milk: <><path d="M6 2h4l1 3v9H5V5z" /><path d="M5 8h6" /></>,
    eggs: <ellipse cx="8" cy="9.5" rx="4.2" ry="5.3" />,
    fish: <><path d="M2 8c2.5-3 6-4.5 9-4.5 0 0 1.5 2 1.5 4.5S11 12.5 11 12.5C8 12.5 4.5 11 2 8z" /><path d="M11 3.5 14.5 2 13.5 8l1 6-3.5-1.5" /><circle cx="5" cy="7.2" r="0.6" /></>,
    shellfish: <><path d="M13 3c-4 0-7.5 2.5-7.5 6 0 2.5 2 4.5 4.5 4.5" /><path d="M5.5 9H3M5.5 11H2.5M6.5 12.5 4.5 14" /><circle cx="11.5" cy="5" r="0.6" /></>,
    tree_nuts: <><path d="M8 14c-2.8 0-4.5-2-4.5-4.5C3.5 6.5 5.5 4 8 4s4.5 2.5 4.5 5.5C12.5 12 10.8 14 8 14z" /><path d="M5 5.5h6" /><path d="M8 2v2" /></>,
    peanuts: <><path d="M8 2.5c1.8 0 3 1.3 3 2.8 0 1-.5 1.6-.5 2.2s.5 1.2.5 2.2c0 1.5-1.2 2.8-3 2.8s-3-1.3-3-2.8c0-1 .5-1.6.5-2.2s-.5-1.2-.5-2.2c0-1.5 1.2-2.8 3-2.8z" /><path d="M5.6 7.5h4.8" /></>,
    wheat: <><path d="M8 14V5" /><path d="M8 5.5 5.5 3.5M8 5.5l2.5-2M8 8.5 5.5 6.5M8 8.5l2.5-2M8 11.5 5.5 9.5M8 11.5l2.5-2" /></>,
    soy: <><path d="M3 10c0-3.3 2.4-6 5.5-6C11 4 13 5.6 13 7.6c0 3-2.6 5.4-6 5.4-2.2 0-4-1.3-4-3z" /><circle cx="6.5" cy="9.5" r="1.2" /><circle cx="10" cy="7.5" r="1.2" /></>,
    sesame: <><ellipse cx="5.5" cy="6" rx="1.8" ry="2.6" /><ellipse cx="10" cy="9" rx="1.8" ry="2.6" /><ellipse cx="6.5" cy="12" rx="1.5" ry="2.2" /></>,
};

const AllergenGlyph = ({ allergen }: { allergen: string }) => {
    const paths = ALLERGEN_GLYPHS[allergen];
    if (!paths) return null;
    return (
        <svg
            className="mp-allergen-glyph"
            width="15"
            height="15"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.1"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
        >
            {paths}
        </svg>
    );
};

// Outline only — it sits in the empty photo frame and must not compete with
// the dishes that do have one.
const CameraGlyph = () => (
    <svg width="34" height="28" viewBox="0 0 34 28" fill="none" aria-hidden="true">
        <rect x="1" y="6" width="32" height="21" rx="3" stroke="currentColor" strokeWidth="1.1" />
        <path d="M11 6 L13.5 1.5 H20.5 L23 6" stroke="currentColor" strokeWidth="1.1" />
        <circle cx="17" cy="16.5" r="6.5" stroke="currentColor" strokeWidth="1.1" />
    </svg>
);

/**
 * Faint suns drifting behind the page.
 *
 * One fixed pattern that repeats every SUN_CYCLE px down the page, so every
 * category is furnished without anyone hand-placing art per category — and
 * because the cycle is much taller than a screen, two screens rarely show the
 * same arrangement. Negative and past-100% lefts are deliberate: .mp-suns
 * clips them, which is what crops a sun against the page edge.
 *
 * No rotation — the module bans transform, and a tilted sun would fight the
 * upright type anyway.
 */
const SUN_PATTERN: { top: number; left: string; size: number; tone: 'a' | 'b' | 'c' }[] = [
    { top: 40, left: '-7%', size: 300, tone: 'b' },
    { top: 430, left: '63%', size: 240, tone: 'a' },
    { top: 840, left: '14%', size: 380, tone: 'c' },
    { top: 1290, left: '78%', size: 260, tone: 'b' },
    { top: 1660, left: '-9%', size: 340, tone: 'a' },
    { top: 2060, left: '40%', size: 250, tone: 'c' },
];
const SUN_CYCLE = 2450;
const SUN_REPEATS = 6;

export default function MenuClient({
    categories: serverCategories,
    items: serverItems,
    promo: serverPromo,
}: {
    categories: MenuCategoryData[];
    items: MenuItemData[];
    promo: MenuPromoData | null;
}) {
    // Installed app: categories/items come from the IndexedDB snapshot as soon
    // as it is read (offline-capable, never waits for the network). Normal
    // browser tab: the server props, untouched.
    const { categories, items, promo, standalone, sync, syncNow } = useOfflineMenu({
        categories: serverCategories,
        items: serverItems,
        promo: serverPromo,
    });
    const [lang, setLang] = useState<Lang>('en');
    const [theme, setTheme] = useState<Theme>('light');
    // Tabbed navigation: one GROUP of categories shown at a time (see
    // src/lib/menuGroups.ts). The current group is derived below, so a sync
    // that replaces the category list can never leave the tab pointing at a
    // group that no longer exists — it falls back to the first one.
    const [activeGroup, setActiveGroup] = useState<string | null>(null);
    // Sub-navigation: which section of the group is under the nav right now.
    const [activeSection, setActiveSection] = useState<string | null>(null);
    const navRef = useRef<HTMLElement | null>(null);
    const sectionRefs = useRef(new Map<string, HTMLElement>());

    // Staff panel: five quick taps on the logo, installed app only.
    const [staffOpen, setStaffOpen] = useState(false);
    const staffTaps = useRef<number[]>([]);
    const onLogoTap = () => {
        if (!standalone) return;
        const now = Date.now();
        staffTaps.current = [...staffTaps.current.filter(t => now - t < STAFF_TAP_WINDOW_MS), now];
        if (staffTaps.current.length >= STAFF_TAPS) {
            staffTaps.current = [];
            setStaffOpen(true);
        }
    };
    const syncLine = standalone ? syncLineOf(sync) : null;

    // Which stored copy of every photo this launch shows. The installed iPads
    // (standalone) are on the house wifi with a cache warmed to match, so they
    // take the full-res copy; every browser tab takes the web copy. Read from
    // the same `standalone` the sync engine is gated on, so the launch that
    // caches full-res is exactly the launch that displays it.
    const mediaVariant: MediaVariant = standalone ? 'full' : 'web';

    // Dish lightbox. `slide` is the visible slide; `leaving` is the slide on
    // its way out during a crossfade (null once the fade has finished or
    // when motion is reduced, in which case the swap is instant).
    const [selected, setSelected] = useState<MenuItemData | null>(null);
    const [slide, setSlide] = useState(0);
    const [leaving, setLeaving] = useState<number | null>(null);
    const fadeTimer = useRef<number | null>(null);
    const touchStart = useRef<{ x: number; y: number; atTop: boolean } | null>(null);
    const overlayRef = useRef<HTMLDivElement | null>(null);

    const t = UI_TEXT[lang];

    // Read persisted theme after mount (avoids SSR hydration mismatch).
    useEffect(() => {
        const stored = localStorage.getItem(THEME_STORAGE_KEY);
        if (stored === 'light' || stored === 'dark') setTheme(stored);
    }, []);

    // Language: what the guest chose last time, else the phone's language. A
    // Spanish phone gets the Spanish menu natively — never Google's translation
    // of the English one. The toggle below remembers the choice.
    const [langChosen, setLangChosen] = useState(false);
    useEffect(() => {
        // ?lang=es|en wins (the website embeds the menu per language page), then the guest's last choice, then the phone.
        const fromUrl = new URLSearchParams(window.location.search).get('lang');
        if (fromUrl === 'en' || fromUrl === 'es') { setLang(fromUrl); return; }
        try {
            const stored = localStorage.getItem(LANG_STORAGE_KEY);
            if (stored === 'en' || stored === 'es') { setLang(stored); setLangChosen(true); return; }
        } catch { /* storage unavailable */ }
        if (typeof navigator !== 'undefined' && (navigator.languages?.[0] ?? navigator.language ?? '').toLowerCase().startsWith('es')) setLang('es');
    }, []);
    const chooseLang = (next: Lang) => {
        setLang(next);
        setLangChosen(true);
        try { localStorage.setItem(LANG_STORAGE_KEY, next); } catch { /* storage unavailable */ }
    };
    // <html lang> follows the language on screen, so browsers do not offer to translate it.
    useEffect(() => { document.documentElement.lang = lang; }, [lang]);
    void langChosen;

    // prefers-reduced-motion: the featured video is replaced by its poster.
    // Tracked in JS (not CSS display) so the <video> is never mounted at all —
    // a hidden autoplaying video would still download and play.
    const [reducedMotion, setReducedMotion] = useState(false);
    useEffect(() => {
        const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
        setReducedMotion(mq.matches);
        const onChange = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
        mq.addEventListener('change', onChange);
        return () => mq.removeEventListener('change', onChange);
    }, []);

    // Apply theme by toggling .menu-dark on <body> (which carries .menu-public).
    useEffect(() => {
        document.body.classList.toggle('menu-dark', theme === 'dark');
        localStorage.setItem(THEME_STORAGE_KEY, theme);
    }, [theme]);

    // Lightbox: lock body scroll + close on Escape while open.
    useEffect(() => {
        if (!selected) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setSelected(null);
        };
        window.addEventListener('keydown', onKey);
        const prevOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        return () => {
            window.removeEventListener('keydown', onKey);
            document.body.style.overflow = prevOverflow;
        };
    }, [selected]);

    const openLightbox = (item: MenuItemData) => {
        setSelected(item);
        setSlide(0);
        setLeaving(null);
        if (overlayRef.current) overlayRef.current.scrollTop = 0;
    };

    const closeLightbox = () => {
        setSelected(null);
        setLeaving(null);
        if (fadeTimer.current !== null) window.clearTimeout(fadeTimer.current);
    };

    // Switch slides with a crossfade: the current slide becomes `leaving` and
    // fades out on top of the incoming one, which fades in. Opacity only —
    // no sliding, no transform. Reduced motion swaps instantly.
    const goToSlide = (next: number, count: number) => {
        if (count === 0) return;
        const target = ((next % count) + count) % count;
        setSlide(current => {
            if (target === current) return current;
            if (!reducedMotion) {
                setLeaving(current);
                if (fadeTimer.current !== null) window.clearTimeout(fadeTimer.current);
                fadeTimer.current = window.setTimeout(() => setLeaving(null), CROSSFADE_MS + 30);
            }
            return target;
        });
    };

    const itemsByCategory = new Map<string, MenuItemData[]>();
    for (const item of items) {
        if (!item.menuCategoryId) continue;
        const list = itemsByCategory.get(item.menuCategoryId) || [];
        list.push(item);
        itemsByCategory.set(item.menuCategoryId, list);
    }

    // A section with nothing to show is left out of its group; a group whose
    // sections are all empty keeps the first one, which prints "Coming soon".
    const groups = groupMenu(categories).map(g => {
        const stocked = g.sections.filter(c => (itemsByCategory.get(c.id) || []).length > 0);
        return { ...g, sections: stocked.length > 0 ? stocked : g.sections.slice(0, 1) };
    });
    const currentGroup = groups.find(g => g.key === activeGroup) ?? groups[0] ?? null;
    const sectionIdsKey = currentGroup ? currentGroup.sections.map(c => c.id).join('|') : '';

    // Where the sticky nav's bottom edge sits once it is pinned.
    const navBottom = () => {
        const nav = navRef.current;
        if (!nav) return 0;
        return (parseFloat(getComputedStyle(nav).top) || 0) + nav.offsetHeight;
    };

    // Scroll spy for the sub-navigation: the active chip is the last section
    // whose opener has passed under the nav.
    useEffect(() => {
        const ids = sectionIdsKey ? sectionIdsKey.split('|') : [];
        if (ids.length < 2) { setActiveSection(null); return; }
        const onScroll = () => {
            const line = navBottom() + 48;
            let current = ids[0];
            for (const id of ids) {
                const el = sectionRefs.current.get(id);
                if (el && el.getBoundingClientRect().top <= line) current = id;
            }
            setActiveSection(current);
        };
        onScroll();
        window.addEventListener('scroll', onScroll, { passive: true });
        window.addEventListener('resize', onScroll);
        return () => {
            window.removeEventListener('scroll', onScroll);
            window.removeEventListener('resize', onScroll);
        };
    }, [sectionIdsKey]);

    const selectGroup = (key: string) => {
        setActiveGroup(key);
        window.scrollTo(0, 0);
    };

    const goToSection = (id: string) => {
        const el = sectionRefs.current.get(id);
        if (!el) return;
        const top = el.getBoundingClientRect().top + window.scrollY - navBottom() - 4;
        window.scrollTo({ top: Math.max(0, top), behavior: reducedMotion ? 'auto' : 'smooth' });
    };

    const categoryName = (c: MenuCategoryData) => (lang === 'es' ? c.nameEs : c.nameEn);
    const groupName = (g: { en: string; es: string }) => (lang === 'es' ? g.es : g.en);
    // `name` is Clover-owned on linked rows, so the app-owned nameEn wins when
    // set. Spanish falls back through nameEn before the raw Clover name.
    const itemName = (i: MenuItemData) =>
        (lang === 'es' ? (i.nameEs || i.nameEn || i.name) : (i.nameEn || i.name));
    const itemDescription = (i: MenuItemData) =>
        lang === 'es' ? (i.descriptionEs || i.descriptionEn) : (i.descriptionEn || i.descriptionEs);
    // Size/price rows ("8 oz portion" 9). When a dish has them they are printed
    // under the name in the name's own type and replace the single price next
    // to it. A row needs a price; its label falls back to the other language.
    const sizeRowsOf = (i: MenuItemData): { label: string; price: number }[] => {
        const en = i.sizeLabelsEn ?? [];
        const es = i.sizeLabelsEs ?? [];
        const rows: { label: string; price: number }[] = [];
        (i.sizePrices ?? []).forEach((price, n) => {
            const label = lang === 'es' ? (es[n] || en[n]) : (en[n] || es[n]);
            if (label && Number.isFinite(price)) rows.push({ label, price });
        });
        return rows;
    };
    // Tagline, why-order-it and components stay in the DB and the admin; the
    // lightbox shows none of them — the server explains those at the table.

    // Tag chip label in the active language; unknown keys render nothing.
    const tagLabel = (key: string): string | null => {
        const tag = MENU_TAGS.find(tg => tg.key === key);
        return tag ? (lang === 'es' ? tag.es : tag.en) : null;
    };

    /**
     * Descriptor tags for a dish.
     *
     * Once a dish carries any allergen, its fish / shell / nut TAGS stop
     * rendering — the allergen row below states the same thing with more
     * precision, and showing both reads as two different claims. A dish with
     * no allergens recorded keeps them, because a dish nobody has reviewed yet
     * is better off with a vague warning than with none.
     *
     * "Served raw *" is appended here rather than stored as a tag: it is a
     * property of the dish, not a label someone remembered to attach.
     */
    const descriptorsOf = (item: MenuItemData): string[] => {
        const reviewed = (item.allergens || []).length > 0;
        const labels = (item.tags || [])
            .filter(key => !(reviewed && key in TAG_TO_ALLERGEN))
            .map(tagLabel)
            .filter((l): l is string => !!l);
        return item.servedRaw ? [...labels, t.servedRaw] : labels;
    };

    /**
     * "Contains ..." — the allergen row, rendered under a dish and again in
     * the lightbox.
     *
     * Unknown keys are dropped (normalizeAllergens also guards the write side)
     * and the order is the vocabulary's, not the row's, so the same allergens
     * always read in the same sequence. The specifics note is dish-level, so
     * it trails the pills: with one allergen that reads exactly as intended —
     * "Tree nuts — walnut, almond" — and with several it stays attached to the
     * row rather than pretending to qualify a particular pill.
     */
    const renderAllergens = (item: MenuItemData) => {
        const keys = normalizeAllergens(item.allergens || []);
        if (keys.length === 0) return null;
        const notes = (lang === 'es' ? item.allergenNotesEs : item.allergenNotesEn)?.trim();
        return (
            <div className="mp-allergens">
                <span className="mp-allergens-label">{t.contains}</span>
                {keys.map(key => (
                    <span className="mp-allergen" key={key}>
                        <AllergenGlyph allergen={key} />
                        {allergenLabel(key, lang)}
                    </span>
                ))}
                {notes && <span className="mp-allergen-notes">— {notes}</span>}
            </div>
        );
    };

    /**
     * The photo box, shared by every context a dish photo appears in.
     *
     * The fit maths is the part that must not drift: "Rellenar" is cover plus
     * the admin's focal point and zoom, expressed as width/height/left/top pan
     * rather than a transform (banned in this module), and "Foto completa" is
     * contain with the dish's own blurred photo filling the letterbox behind
     * it. Nothing here ever stretches a photo.
     *
     * `video` is passed only by favorites — inline autoplay belongs to them
     * alone, and reduced-motion falls back to the still.
     */
    const renderShot = (item: MenuItemData, opts: { video: boolean }) => {
        const cover = coverOf(item, mediaVariant);
        const fit: 'cover' | 'contain' = item.photoFit === 'contain' ? 'contain' : 'cover';
        const zoom = item.photoZoom;
        const mediaStyle: React.CSSProperties = {
            objectFit: fit,
            objectPosition: `${item.photoFocalX}% ${item.photoFocalY}%`,
            width: `${zoom}%`,
            height: `${zoom}%`,
            left: `${-(zoom - 100) * (item.photoFocalX / 100)}%`,
            top: `${-(zoom - 100) * (item.photoFocalY / 100)}%`,
        };
        const showVideo = opts.video && !!item.videoUrl && !reducedMotion;
        return (
            <div className="mp-shot">
                {/* Blurred duplicate of the cover, behind the sharp media by DOM
                    order. A cover-fit photo hides it; a contain-fit one shows it
                    exactly where the letterbox would otherwise be flat colour. */}
                {cover && (
                    <img className="mp-shot-blur" src={cover} alt="" aria-hidden="true" loading="lazy" />
                )}
                {showVideo ? (
                    <video
                        className="mp-shot-fill"
                        src={item.videoUrl!}
                        poster={cover || undefined}
                        autoPlay
                        muted
                        loop
                        playsInline
                        preload="auto"
                        style={mediaStyle}
                    />
                ) : cover ? (
                    <img
                        className="mp-shot-fill"
                        src={cover}
                        alt={itemName(item)}
                        loading="lazy"
                        style={mediaStyle}
                    />
                ) : (
                    // Every dish has a photo slot; this is the slot waiting.
                    <div className="mp-noshot">
                        <CameraGlyph />
                        <span className="mp-noshot-text">{t.photoSoon}</span>
                    </div>
                )}
                {item.videoUrl && !showVideo && (
                    <span className="mp-play-badge" aria-hidden="true">
                        <PlayGlyph size={12} />
                    </span>
                )}
            </div>
        );
    };

    // Opens the lightbox from the frame. Only dishes with something to show
    // are interactive, so a placeholder is never a dead button.
    const tapProps = (item: MenuItemData) =>
        hasMedia(item)
            ? {
                role: 'button' as const,
                tabIndex: 0,
                'aria-label': `${t.view} ${itemName(item)}`,
                onClick: () => openLightbox(item),
                onKeyDown: (e: React.KeyboardEvent) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        openLightbox(item);
                    }
                },
            }
            : {};

    // A dish on the page: no card, no box, no shadow. The gold mat is the only
    // edge, and only in daylight (see .mp-frame).
    const renderDish = (item: MenuItemData) => {
        const desc = itemDescription(item);
        const soldOut = item.soldOut === true;
        const clickable = hasMedia(item);
        const descriptors = descriptorsOf(item);
        const sizeRows = sizeRowsOf(item);
        return (
            <article key={item.id} className={`mp-dish${soldOut ? ' mp-dish-soldout' : ''}`}>
                <div className={`mp-frame${clickable ? ' mp-media-tappable' : ''}`} {...tapProps(item)}>
                    {renderShot(item, { video: false })}
                </div>
                <div className={`mp-dish-row${clickable ? ' mp-dish-row-tappable' : ''}`} onClick={clickable ? () => openLightbox(item) : undefined}>
                    <h3 className="mp-dish-name">{itemName(item)}</h3>
                    <span>
                        {sizeRows.length === 0 && <span className="mp-price">{formatPriceBare(item.salePrice)}</span>}
                        {soldOut && <span className="mp-soldout">{t.soldOut}</span>}
                    </span>
                </div>
                {sizeRows.map(row => (
                    <div key={row.label} className="mp-dish-row mp-size-row">
                        <span className="mp-dish-name">{row.label}</span>
                        <span className="mp-price">{formatPriceBare(row.price)}</span>
                    </div>
                ))}
                {desc && <p className="mp-dish-desc">{desc}</p>}
                {renderAllergens(item)}
                {descriptors.length > 0 && (
                    <div className="mp-tags">
                        {descriptors.map(label => <span key={label} className="mp-tag">{label}</span>)}
                    </div>
                )}
            </article>
        );
    };

    // A house favorite. Same photo element, a gold edge with the bloom around
    // it, and the label above a larger name. One runs the content width; two
    // stand side by side in tall frames (the aspect comes from .mp-favs-N).
    const renderFavorite = (item: MenuItemData) => {
        const desc = itemDescription(item);
        const soldOut = item.soldOut === true;
        const descriptors = descriptorsOf(item);
        const sizeRows = sizeRowsOf(item);
        return (
            <article key={item.id} className={`mp-fav${soldOut ? ' mp-dish-soldout' : ''}`}>
                <div className="mp-fav-frame mp-media-tappable" {...tapProps(item)}>
                    {renderShot(item, { video: true })}
                </div>
                <p className="mp-fav-label">{t.houseFavorite}</p>
                <div className="mp-dish-row mp-dish-row-tappable" onClick={() => openLightbox(item)}>
                    <h3 className="mp-fav-name">{itemName(item)}</h3>
                    <span>
                        {sizeRows.length === 0 && <span className="mp-price">{formatPriceBare(item.salePrice)}</span>}
                        {soldOut && <span className="mp-soldout">{t.soldOut}</span>}
                    </span>
                </div>
                {sizeRows.map(row => (
                    <div key={row.label} className="mp-dish-row mp-size-row">
                        <span className="mp-fav-name">{row.label}</span>
                        <span className="mp-price">{formatPriceBare(row.price)}</span>
                    </div>
                ))}
                {desc && <p className="mp-dish-desc">{desc}</p>}
                {renderAllergens(item)}
                {descriptors.length > 0 && (
                    <div className="mp-tags">
                        {descriptors.map(label => <span key={label} className="mp-tag">{label}</span>)}
                    </div>
                )}
            </article>
        );
    };

    /**
     * One category of the current group: opener, favorites, grid.
     *
     * Featured: the category's ranked items that have a cover photo, lowest
     * rank first, capped at 2. A rank without an image is skipped (never
     * blank). Featured dishes sit above the grid and are removed from the
     * regular list so no dish appears twice.
     */
    const renderSection = (cat: MenuCategoryData, title: string) => {
        const sectionItems = itemsByCategory.get(cat.id) || [];
        const featured = sectionItems
            .filter(i => i.featuredRank != null && !!coverOf(i, mediaVariant))
            .sort((a, b) => (a.featuredRank as number) - (b.featuredRank as number))
            .slice(0, 2);
        const featuredIds = new Set(featured.map(i => i.id));
        const regularItems = sectionItems.filter(i => !featuredIds.has(i.id));
        // Category subtitle in the active language only — no cross-language fallback.
        const sectionLead = (lang === 'es' ? cat.subtitleEs : cat.subtitleEn)?.trim() || null;
        return (
            <section
                key={cat.id}
                className="mp-group-section"
                ref={el => {
                    if (el) sectionRefs.current.set(cat.id, el);
                    else sectionRefs.current.delete(cat.id);
                }}
            >
                {/* Gold rule, emblem, gold rule — then the name in spaced
                    caps, then the category's own subtitle. */}
                <div className="mp-section-crest" aria-hidden="true">
                    <span className="mp-rule-gold" />
                    <img className="mp-crest-emblem" src="/menu/emblem.png" alt="" />
                    <span className="mp-rule-gold" />
                </div>
                <h2 className="mp-section-title">{title}</h2>
                {sectionLead && <p className="mp-section-lead">{sectionLead}</p>}
                {sectionItems.length === 0 ? (
                    <p className="mp-comingsoon">{t.comingSoon}</p>
                ) : (
                    <>
                        {/* Favorites sit above the grid, not inside it: the
                            count drives the whole treatment (one banner vs two
                            tall frames), which a grid child spanning columns
                            cannot express. */}
                        {featured.length > 0 && (
                            <>
                                <div className={`mp-favs mp-favs-${featured.length}`}>
                                    {featured.map(renderFavorite)}
                                </div>
                                {/* Closes the favorites before the grid
                                    starts. See .mp-fav-rule. */}
                                <div className="mp-fav-rule" aria-hidden="true" />
                            </>
                        )}
                        {regularItems.length > 0 && (
                            <div className="mp-grid">
                                {regularItems.map(renderDish)}
                            </div>
                        )}
                    </>
                )}
            </section>
        );
    };

    const groupItems = currentGroup
        ? currentGroup.sections.flatMap(c => itemsByCategory.get(c.id) || [])
        : [];

    /**
     * The dish lightbox: a photo box standing on the dark backdrop, a 14px
     * gap, then a paper sheet of the same width whose edges fade into the
     * dark. Same in day and night — the sheet is paper in both, so the
     * allergen row is pinned to its daylight colours (see .mp-lbx-sheet).
     *
     * Slides are the dish's photos in gallery order and, if it has one, the
     * video as the last slide. The photo box reuses the page's fit maths
     * (cover + focal pan on the cover photo, contain over the dish's own
     * blurred photo otherwise) so a photo is never stretched. Switching is an
     * opacity crossfade between two stacked layers; nothing slides.
     */
    const renderLightbox = () => {
        if (!selected) return null;
        const item = selected;
        const photos = photosOf(item, mediaVariant);
        const slides: Slide[] = photos.map((src, index) => ({ kind: 'photo' as const, src, index }));
        if (item.videoUrl) slides.push({ kind: 'video', src: item.videoUrl, poster: photos[0] ?? null });
        const count = slides.length;
        const current = slides[Math.min(slide, count - 1)] ?? null;
        const outgoing = leaving !== null && leaving !== slide ? slides[leaving] ?? null : null;
        const desc = itemDescription(item);
        const descriptors = descriptorsOf(item);
        const isFavorite = item.featuredRank != null;
        const fit: 'cover' | 'contain' = item.photoFit === 'contain' ? 'contain' : 'cover';

        // The cover carries the admin's focal point and zoom; the rest of the
        // gallery was never framed, so it sits centred at 100%.
        const layerStyle = (s: Slide): React.CSSProperties => {
            if (s.kind !== 'photo' || s.index !== 0) {
                return { objectFit: fit, objectPosition: '50% 50%', width: '100%', height: '100%', left: 0, top: 0 };
            }
            const zoom = item.photoZoom;
            return {
                objectFit: fit,
                objectPosition: `${item.photoFocalX}% ${item.photoFocalY}%`,
                width: `${zoom}%`,
                height: `${zoom}%`,
                left: `${-(zoom - 100) * (item.photoFocalX / 100)}%`,
                top: `${-(zoom - 100) * (item.photoFocalY / 100)}%`,
            };
        };

        const renderLayer = (s: Slide, role: 'in' | 'out' | 'still', key: string) => (
            <div key={key} className={`mp-lbx-layer${role === 'in' ? ' mp-lbx-in' : role === 'out' ? ' mp-lbx-out' : ''}`} aria-hidden={role === 'out'}>
                {s.kind === 'photo' ? (
                    <>
                        {/* Blurred duplicate behind the sharp photo: the letterbox
                            of a contain-fit photo shows it. Leaf image, the one
                            place filter is allowed. */}
                        <img className="mp-lbx-blur" src={s.src} alt="" aria-hidden="true" />
                        <img className="mp-lbx-photo" src={s.src} alt={`${itemName(item)} ${s.index + 1}/${photos.length}`} style={layerStyle(s)} />
                    </>
                ) : (
                    <>
                        {s.poster && <img className="mp-lbx-blur" src={s.poster} alt="" aria-hidden="true" />}
                        {/* Mounted only while this slide is current, so moving
                            on or closing stops playback. */}
                        {role !== 'out' && (
                            <video
                                className="mp-lbx-video"
                                src={s.src}
                                poster={s.poster ?? undefined}
                                autoPlay
                                muted
                                loop
                                playsInline
                                controls
                                preload="auto"
                            />
                        )}
                    </>
                )}
            </div>
        );

        const chevron = (dir: 'left' | 'right') => (
            <svg width="14" height="22" viewBox="0 0 14 22" aria-hidden="true">
                <path d={dir === 'left' ? 'M12 1.5 2.5 11 12 20.5' : 'M2 1.5 11.5 11 2 20.5'} stroke="currentColor" strokeWidth="2" fill="none" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
        );

        return (
            <div
                ref={overlayRef}
                className="mp-lightbox"
                role="dialog"
                aria-modal="true"
                aria-label={itemName(item)}
                onClick={closeLightbox}
                onTouchStart={(e) => {
                    const tch = e.touches[0];
                    touchStart.current = { x: tch.clientX, y: tch.clientY, atTop: (overlayRef.current?.scrollTop ?? 0) <= 0 };
                }}
                onTouchEnd={(e) => {
                    const start = touchStart.current;
                    touchStart.current = null;
                    if (!start) return;
                    const dx = e.changedTouches[0].clientX - start.x;
                    const dy = e.changedTouches[0].clientY - start.y;
                    // A downward swipe closes, but only from the top of the
                    // overlay so it never competes with scrolling a tall sheet.
                    if (dy > 80 && Math.abs(dy) > Math.abs(dx) * 1.5 && start.atTop) { closeLightbox(); return; }
                    if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy) && count > 1) {
                        goToSlide(slide + (dx < 0 ? 1 : -1), count);
                    }
                }}
            >
                <button className="mp-lbx-close" onClick={(e) => { e.stopPropagation(); closeLightbox(); }} aria-label={t.close}>
                    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
                        <path d="M2.5 2.5l11 11M13.5 2.5l-11 11" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                    </svg>
                    <span>{t.close}</span>
                </button>

                <div className="mp-lbx" onClick={(e) => e.stopPropagation()}>
                    {/* ---- Photo box ---- */}
                    <div className="mp-lbx-box">
                        {outgoing && renderLayer(outgoing, 'out', `out-${leaving}`)}
                        {current && renderLayer(current, outgoing ? 'in' : 'still', `slide-${slide}`)}
                        {count > 1 && (
                            <>
                                <button className="mp-lbx-arrow mp-lbx-arrow-left" onClick={() => goToSlide(slide - 1, count)} aria-label={t.prevPhoto}>
                                    {chevron('left')}
                                </button>
                                <button className="mp-lbx-arrow mp-lbx-arrow-right" onClick={() => goToSlide(slide + 1, count)} aria-label={t.nextPhoto}>
                                    {chevron('right')}
                                </button>
                                <span className="mp-lbx-counter" aria-live="polite">{Math.min(slide, count - 1) + 1} / {count}</span>
                            </>
                        )}
                    </div>

                    {/* ---- Paper sheet ---- */}
                    <div className="mp-lbx-sheet">
                        {count > 1 && (
                            <div className="mp-lbx-thumbs" role="tablist">
                                {slides.map((s, i) => (
                                    <button
                                        key={i}
                                        role="tab"
                                        aria-selected={i === slide}
                                        aria-label={s.kind === 'video' ? t.videoTab : `${i + 1} / ${count}`}
                                        className={`mp-lbx-thumb${i === slide ? ' mp-lbx-thumb-active' : ''}`}
                                        onClick={() => goToSlide(i, count)}
                                    >
                                        {(s.kind === 'photo' ? s.src : s.poster) ? (
                                            <img src={s.kind === 'photo' ? s.src : (s.poster as string)} alt="" />
                                        ) : (
                                            <span className="mp-lbx-thumb-blank" />
                                        )}
                                        {s.kind === 'video' && (
                                            <span className="mp-lbx-thumb-play" aria-hidden="true"><PlayGlyph size={10} /></span>
                                        )}
                                    </button>
                                ))}
                            </div>
                        )}
                        <div className="mp-lbx-body">
                            {isFavorite && <p className="mp-lbx-favlabel">{t.houseFavorite}</p>}
                            <div className="mp-lbx-titlerow">
                                <h2 className="mp-lbx-name">{itemName(item)}</h2>
                                <span className="mp-lbx-price">
                                    {sizeRowsOf(item).length === 0 && formatPrice(item.salePrice)}
                                    {item.soldOut === true && <span className="mp-soldout">{t.soldOut}</span>}
                                </span>
                            </div>
                            {sizeRowsOf(item).map(row => (
                                <div key={row.label} className="mp-lbx-titlerow mp-lbx-sizerow">
                                    <span className="mp-lbx-name">{row.label}</span>
                                    <span className="mp-lbx-price">{formatPrice(row.price)}</span>
                                </div>
                            ))}
                            {desc && <p className="mp-lbx-desc">{desc}</p>}
                            {/* The guest who opened a dish to look closer is exactly
                                the one who may be checking. Same row as on the page,
                                always in the daylight colours (the sheet is paper). */}
                            {renderAllergens(item)}
                            {descriptors.length > 0 && (
                                <div className="mp-tags">
                                    {descriptors.map(label => <span key={label} className="mp-tag">{label}</span>)}
                                </div>
                            )}
                        </div>
                        <img className="mp-lbx-watermark" src="/menu/emblem.png" alt="" aria-hidden="true" />
                    </div>
                </div>
            </div>
        );
    };

    return (
        <>
            {/* Pre-paint theme sync: corrects the menu-dark class layout.tsx ships
                before the page paints (light is the default when nothing stored). */}
            <script dangerouslySetInnerHTML={{ __html: THEME_SYNC_SCRIPT }} />

            {/* Dark strip behind the translucent status bar. Height collapses to
                zero wherever safe-area-inset-top is 0 — i.e. every browser tab —
                so this is inert for guests. See .mp-statusbar-scrim in menu.css. */}
            <div className="mp-statusbar-scrim" aria-hidden="true" />

            {/* The header scrolls away; only the category nav below is sticky.
                No shared wrapper: a sticky nav inside a wrapper that ends at the
                nav would unstick the moment the wrapper scrolls past. */}
            <header className="mp-header">
                <div className="mp-header-row">
                    <img
                        className="mp-logo-img"
                        src="/menu/header-logo-leather.png"
                        alt="Fusionista — Modern Peruvian Cuisine"
                        onClick={onLogoTap}
                    />
                    <div className="mp-header-controls">
                        <div className="mp-lang-toggle" role="group" aria-label="Language / Idioma">
                            <button
                                className={`mp-lang-btn${lang === 'en' ? ' mp-lang-active' : ''}`}
                                onClick={() => chooseLang('en')}
                                aria-pressed={lang === 'en'}
                            >
                                EN
                            </button>
                            <button
                                className={`mp-lang-btn${lang === 'es' ? ' mp-lang-active' : ''}`}
                                onClick={() => chooseLang('es')}
                                aria-pressed={lang === 'es'}
                            >
                                ES
                            </button>
                        </div>
                        <button
                            className="mp-theme-btn"
                            onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
                            aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
                        >
                            {theme === 'dark' ? '☀' : '☾'}
                        </button>
                    </div>
                </div>
                {syncLine && (
                    <p className={`mp-sync-line${syncLine.offline ? ' mp-sync-offline' : ''}`} aria-live="polite">
                        {syncLine.text}
                    </p>
                )}
            </header>

            {/* Two rows pinned together: the five groups, and under them the
                sections of the chosen group (only when it has more than one).
                A chip scrolls to its section; the page's scroll position
                decides which chip is lit. */}
            {groups.length > 0 && (
                <nav className="mp-nav" aria-label="Categories" ref={navRef}>
                    <div className="mp-catbar">
                        {groups.map(g => (
                            <button
                                key={g.key}
                                aria-pressed={currentGroup?.key === g.key}
                                className={`mp-tab${currentGroup?.key === g.key ? ' mp-tab-active' : ''}`}
                                onClick={() => selectGroup(g.key)}
                            >
                                {groupName(g)}
                            </button>
                        ))}
                    </div>
                    {currentGroup && currentGroup.sections.length > 1 && (
                        <div className="mp-subbar">
                            {currentGroup.sections.map(c => (
                                <button
                                    key={c.id}
                                    aria-current={activeSection === c.id ? 'true' : undefined}
                                    className={`mp-subtab${activeSection === c.id ? ' mp-subtab-active' : ''}`}
                                    onClick={() => goToSection(c.id)}
                                >
                                    {categoryName(c)}
                                </button>
                            ))}
                        </div>
                    )}
                </nav>
            )}

            {/* The 980px reading column. The leather and the nav above run the
                full viewport width; everything that is read stays in here. */}
            <div className="mp-page">
            {/* Decorative only: behind every layer of content, never hit-tested.
                See SUN_PATTERN above for why the positions repeat. */}
            <div className="mp-suns" aria-hidden="true">
                {Array.from({ length: SUN_REPEATS }).flatMap((_, cycle) =>
                    SUN_PATTERN.map((sun, n) => (
                        <img
                            key={`${cycle}-${n}`}
                            className={`mp-sun mp-sun-${sun.tone}`}
                            src="/menu/emblem.png"
                            alt=""
                            loading="lazy"
                            style={{ top: sun.top + cycle * SUN_CYCLE, left: sun.left, width: sun.size }}
                        />
                    )),
                )}
            </div>

            {categories.length === 0 ? (
                <p className="mp-empty">{t.empty}</p>
            ) : (
                currentGroup && (
                    <main className="mp-main">
                        {/* key remounts the group per tab so the opacity fade replays */}
                        <div key={currentGroup.key} className="mp-section-fade">
                            {/* A group with a single section is titled by the
                                tab itself, so the tab and the page agree. */}
                            {currentGroup.sections.map(c =>
                                renderSection(c, currentGroup.sections.length > 1 ? categoryName(c) : groupName(currentGroup)),
                            )}
                            {/* Footnote before the sign-off: the asterisk on a
                                dish above has to resolve somewhere on the same
                                page. The cross-contact line rides with it,
                                since a kitchen that serves anything raw is the
                                one where it matters most. */}
                            {groupItems.some(i => i.servedRaw) && (
                                <div className="mp-advisory">
                                    <p>{t.rawAdvisory}</p>
                                    <p>{t.crossContact}</p>
                                </div>
                            )}
                            {groupItems.length > 0 && (
                                <div className="mp-section-end">
                                    <img className="mp-end-emblem" src="/menu/emblem.png" alt="" aria-hidden="true" />
                                    <span className="mp-end-text">Buen provecho</span>
                                </div>
                            )}
                        </div>
                    </main>
                )
            )}

            <aside className="mp-glossary">
                <h2 className="mp-glossary-title">{t.glossaryTitle}</h2>
                <dl>
                    {MENU_GLOSSARY.map(g => (
                        <Fragment key={g.term}>
                            <dt>{g.term}</dt>
                            <dd>{lang === 'es' ? g.es : g.en}</dd>
                        </Fragment>
                    ))}
                </dl>
            </aside>

            {renderLightbox()}

            <HolidayPromo lang={lang} standalone={standalone} promo={promo} />

            {standalone && staffOpen && (
                <StaffPanel sync={sync} onSyncNow={syncNow} onClose={() => setStaffOpen(false)} />
            )}
            </div>
        </>
    );
}
