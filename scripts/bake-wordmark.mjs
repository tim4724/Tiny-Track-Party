// Keep the transparent mark, masked Android splash and TV launch aligned
// with the vector lettering in the game's welcome screen.
import { bakeBrand } from './lib/brand-paint.mjs';

await bakeBrand([
  ['brand/wordmark.png', 2880, 1320, 'wordmark'],
  ['brand/launch-tv.png', 1920, 1080, 'launch'],
  ['brand/splash-icon.png', 512, 512, 'splash']
]);
