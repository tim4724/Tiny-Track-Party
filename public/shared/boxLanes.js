// The four lanes of an item-box row, lateral offsets from the asphalt's centre.
// A box's own width or so apart, so a row reads as four boxes; close enough that
// neighbouring pickup zones (0.45 u round each box) overlap, or a car on the seam
// could pass between two zones from one sim frame to the next. Every row is laid on
// them: the catalogue's (tracks.js), the generated tracks' (scripts/track-gen.mjs)
// and the dev tracks'.
export const BOX_LANES = [-1.26, -0.42, 0.42, 1.26];
