'use client';

import { supabase } from '@/lib/supabase';

// Limpieza Profunda photos, compressed on the tablet before upload: a ~1600 px
// JPEG for the full view and a ~480 px thumb for lists, so Brian's history view
// downloads a few dozen KB per photo instead of a phone camera's 3-5 MB.

const BUCKET = 'restaurant-assets';
const FULL = { edge: 1600, quality: 0.72 };
const THUMB = { edge: 480, quality: 0.6 };

export type DeepCleanPhotoKind = 'antes' | 'despues';

async function toJpeg(bitmap: ImageBitmap, edge: number, quality: number): Promise<Blob> {
    const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('canvas');
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob(b => (b ? resolve(b) : reject(new Error('toBlob'))), 'image/jpeg', quality));
    canvas.width = 0;
    canvas.height = 0;
    return blob;
}

/** Full and thumb JPEGs of one captured photo. */
export async function compressDeepCleanPhoto(file: File): Promise<{ full: Blob; thumb: Blob }> {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' } as ImageBitmapOptions);
    try {
        const full = await toJpeg(bitmap, FULL.edge, FULL.quality);
        const thumb = await toJpeg(bitmap, THUMB.edge, THUMB.quality);
        return { full, thumb };
    } finally {
        bitmap.close();
    }
}

/** Uploads one photo pair and returns its public URLs. */
export async function uploadDeepCleanPhoto(
    photo: { full: Blob; thumb: Blob },
    kind: DeepCleanPhotoKind,
    businessDate: string,
): Promise<{ url: string; thumbUrl: string }> {
    if (!supabase) throw new Error('supabase');
    const base = `limpieza-profunda/${businessDate}/${Date.now()}-${Math.random().toString(36).slice(2, 9)}-${kind}`;
    const put = async (path: string, blob: Blob) => {
        const { error } = await supabase.storage.from(BUCKET).upload(path, blob, {
            cacheControl: '31536000', upsert: false, contentType: 'image/jpeg',
        });
        if (error) throw error;
        return supabase.storage.from(BUCKET).getPublicUrl(path).data.publicUrl as string;
    };
    const url = await put(`${base}.jpg`, photo.full);
    const thumbUrl = await put(`${base}-thumb.jpg`, photo.thumb);
    return { url, thumbUrl };
}
