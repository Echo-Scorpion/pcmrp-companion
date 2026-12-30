import { UiFailure } from './interfaceLanguage/issue';
import type { LeanPhoto } from './generated/types.gen';

export async function photoData(file: File, original: boolean) {
  if (
    !['image/png', 'image/jpeg'].includes(file.type) ||
    file.size > (original ? 120_000 : 10_000_000)
  ) {
    throw new UiFailure(
      original
        ? 'Use a PNG or JPEG up to 120 KB. The original bytes are kept.'
        : 'Choose a PNG or JPEG up to 10 MB.',
    );
  }
  const photo = await createImageBitmap(file);
  try {
    if (original) {
      if (Math.max(photo.width, photo.height) > 1600)
        throw new UiFailure('Choose an original no larger than 1,600 pixels per side.');
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(',')[1]);
        reader.onerror = () => reject(new UiFailure('Could not read the original image.'));
        reader.readAsDataURL(file);
      });
      return { mime: file.type as LeanPhoto['mime'], data };
    }
    const canvas = document.createElement('canvas');
    const ratio = Math.min(1, 960 / Math.max(photo.width, photo.height));
    canvas.width = Math.max(1, Math.round(photo.width * ratio));
    canvas.height = Math.max(1, Math.round(photo.height * ratio));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new UiFailure('A preview is unavailable on this device.');
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(photo, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.84, 0.72, 0.58, 0.45]) {
      const data = canvas.toDataURL('image/jpeg', quality).split(',')[1];
      if (data.length <= 160_000) return { mime: 'image/jpeg' as const, data };
    }
    throw new UiFailure('Choose a smaller photo.');
  } finally {
    photo.close();
  }
}
