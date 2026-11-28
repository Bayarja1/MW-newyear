import sharp from 'sharp';

export async function normalizePhoto(bytes) {
    const image = sharp(bytes, { failOn: 'warning', limitInputPixels: 40000000 });
    const info = await image.metadata();
    if (!['jpeg', 'png', 'webp'].includes(info.format) || (info.pages || 1) !== 1)
        throw new Error('Unsupported photo');
    // Decode all pixels; metadata alone accepts truncated and corrupt images.
    // Re-encoding also strips metadata and normalizes orientation and size.
    return image.rotate().resize({ width: 1920, height: 1920, fit: 'inside', withoutEnlargement: true }).webp({ quality: 85 }).toBuffer();
}
