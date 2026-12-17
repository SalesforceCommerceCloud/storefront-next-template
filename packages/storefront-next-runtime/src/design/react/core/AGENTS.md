# design/react/core

Instructions for AI coding agents working in this folder. `CLAUDE.md` is a symlink to this file.

`@salesforce/storefront-next-runtime/design/react/core` is loaded by every storefront at runtime, for shoppers too, not only inside Page Designer. Keep it small and self-contained.

- Don't statically import runtime values from outside `react/core` (e.g. `../../registry`, `../../messaging-api`, `../context`). Put code that core needs in this folder.
- Type-only imports (`import type`) from elsewhere in `design/` are fine, since they're erased at build time.
- Load design-time code (editor and preview providers, messaging) with `lazy(() => import(...))`, as `PageDesignerProvider` does, so shoppers never download it.
- `modeDetection.ts` is also the `design/mode` entry (`tsdown.config.ts`), and server middleware imports it with `pageDesignerUrl.ts`. Keep both free of React and browser-only globals at module scope.

Known exception: `useLiveClientData.ts` imports `collectClientComponentData` from `../../registry`.
