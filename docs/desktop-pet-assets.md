# Desktop companion art and animation assets

## Current assets

Apollo and Sylphy each have one 512×512 RGBA PNG portrait at `src/renderer/src/assets/`. The desktop pet uses those transparent portraits with lightweight CSS motion. There are no authored full-body poses, blink frames, or state-specific images yet. The renderer does not invent those missing frames; `character-assets.ts` is the central lookup and currently falls back to each companion's portrait.

## Naming and dimensions for authored art

Place future files under `src/renderer/src/assets/characters/<apollo|sylphy>/<state>/`.

- Individual frames: transparent PNG or lossless WebP, exactly 512×512 pixels, named `<state>-01.png`, `<state>-02.png`, and so on.
- Sprite sheets: PNG or WebP with alpha, 512×512 pixels per cell, four columns, rows documented in a companion-specific manifest, named `<state>-sheet.png`.
- Keep the character's feet/center anchored at the same coordinates in every frame. Do not trim transparent margins differently between frames.
- Use consistent lighting, outline weight, proportions, and color palette across a companion's state frames. Keep decorative effects separate from the character where practical.
- Avoid GIF. Keep sequences small and use CSS animation for subtle ambient motion.

## Suggested state sequences

| State | Suggested frames | Required pose/details |
| --- | ---: | --- |
| idle | 4 | Neutral pose, subtle breathing, optional hair sway |
| blink | 2 | Open eyes and closed eyes, matching head pose |
| walking | 6 | Alternating feet, consistent baseline |
| sleeping | 3 | Closed eyes, relaxed pose, optional tiny sleep mark |
| click | 2 | Quick surprised or cheerful expression |
| thinking | 2 | Thoughtful expression; the animated three-dot cloud is rendered in CSS |
| talking | 3 | Small mouth/expression changes, not voice simulation |
| happy | 4 | Short celebratory expression/pose |
| error | 2 | Mild confused expression, not distressed |

The runtime UI state controller is CSS-driven and receives its states over the existing preload bridge. To add image sequences, populate `stateFrames` in `character-assets.ts`; do not hardcode image paths in the pet component.
