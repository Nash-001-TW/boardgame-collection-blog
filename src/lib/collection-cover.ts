// Match the protected component photo route's lowercase UUID v4 key contract.
const thumbKeyPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function componentPhotoKey(value: unknown): string | null {
 return typeof value === 'string' && thumbKeyPattern.test(value) ? value : null;
}

export function collectionCover(record: {image: string | null; component_photo: string | null} | null | undefined, en: boolean) {
 if (record?.image) return {src: record.image, label: null};
 const key = componentPhotoKey(record?.component_photo);
 return key ? {src: '/api/admin/collection/component-photos/' + key, label: en ? 'Component photo' : '組件照片'} : null;
}

export function watchCollectionCover(image: HTMLImageElement, onError: () => void) {
 image.addEventListener('error', onError, {once: true});
 if (image.complete && image.src && !image.naturalWidth) onError();
}

export function renderCollectionCover(container: HTMLElement, cover: ReturnType<typeof collectionCover>, options: {
 lazy?: boolean; onError?: () => void;
} = {}) {
 container.querySelector('.admin-collection-cover-media')?.remove();
 if (!cover) {
  options.onError?.();
  return;
 }
 const layer = document.createElement('span');
 layer.className = 'admin-collection-cover-media';
 const image = document.createElement('img');
 image.alt = '';
 if (options.lazy) {
  image.loading = 'lazy';
  image.width = 56;
  image.height = 74;
 } else {
  image.referrerPolicy = 'no-referrer';
  image.width = 72;
  image.height = 96;
 }
 layer.appendChild(image);
 if (cover.label) {
  const label = document.createElement('span');
  label.className = 'admin-collection-cover-label';
  label.textContent = cover.label;
  layer.appendChild(label);
 }
 watchCollectionCover(image, () => { layer.remove(); options.onError?.(); });
 image.src = cover.src;
 container.appendChild(layer);
}
