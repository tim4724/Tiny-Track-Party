// npm run bake:icon. All inputs are committed game assets.
import { bakeBrand } from './lib/brand-paint.mjs';

const outputs = [
  ['brand/icon-1024.png', 1024, 1024, 'icon'],
  ['brand/icon.png', 512, 512, 'icon'],
  ['icon/apple-touch-icon.png', 180, 180, 'icon'],
  ['icon/favicon-32.png', 32, 32, 'favicon'],
  ['brand/icon-adaptive-back.png', 432, 432, 'adaptive', 'back'],
  ['brand/icon-adaptive-fore.png', 432, 432, 'adaptive', 'front'],
  ['brand/banner.png', 1280, 720, 'banner'],
  ['brand/web/share.jpg', 2400, 1260, 'cover']
];

for (const [width, prefix, suffix] of [[400, 'icon', ''], [800, 'icon', '@2x'], [1280, 'icon-store', '']]) {
  for (const layer of ['back', 'middle', 'front']) {
    outputs.push([`brand/tv/${prefix}-${layer}${suffix}.png`, width, width * 3 / 5, 'tv', layer]);
  }
}
await bakeBrand(outputs);
