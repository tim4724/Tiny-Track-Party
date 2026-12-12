// The folder beside this file that holds the engine: the glue, the wasm, the
// materials. `native` is the checked-in artifact. In site/ the folder is named
// by a hash of its content and scripts/build-site.mjs rewrites this module to
// say so, which is what lets a deployed engine be cached for good.
export const ENGINE_DIR = 'native';
// Dev serves the individual materials. The site build supplies their byte
// ranges in one file alongside the wasm.
export const MATERIAL_PACK = null;
