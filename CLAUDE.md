# CLAUDE.md - imHAX Operating System

> This file is the central knowledge base for Claude Code when working on imHAX.
> Update this file whenever patterns, conventions, or architecture changes.

## Studio revision, December 2026

Start with the [current guide](README.md), [audit](docs/studio-audit.md), [plan](docs/studio-plan.md) and [verification map](.agents/skills/verify-imhax/features/README.md). Earlier implementation notes below describe the original build. The working stack is Next 16 with Webpack and React 19. Studio owns / and /studio, Classic owns /classic. Check the registry and generated catalog before adding effects. Keep the private gallery outside Git. The local MCP uses the same recipe parser and renderer. See mcp/README.md for its separate installation.

## Project Identity

**Name:** imHAX (HAX - Real-time Image Effects)
**Type:** Client-side image editing web application
**Purpose:** Apply real-time artistic effects and filters to images
**Status:** Studio revision in local review. Hosted status is separate.

## Quick Start

```bash
# Development
npm run dev          # Start dev server at localhost:3000

# Testing
npm test             # Run Jest unit tests
npm run test:e2e     # Run Cypress E2E tests

# Build & Deploy
npm run build        # Production build
npm run deploy       # Deploy to Vercel (use deploy.sh)

# Code Quality
npm run lint         # ESLint check
npm run format       # Prettier format
npm run type-check   # TypeScript check
```

## Tech Stack

| Layer     | Technology              |
| --------- | ----------------------- |
| Framework | Next.js 14 (App Router) |
| UI        | React 18, Tailwind CSS  |
| Canvas    | Konva.js, react-konva   |
| State     | Zustand                 |
| Animation | Framer Motion           |
| Video/GIF | FFmpeg WASM, gif.js     |
| Testing   | Jest, Cypress           |

## Architecture Overview

```
imager2/
├── src/
│   ├── app/                 # Next.js pages & API routes
│   │   ├── layout.tsx       # Root layout with theme init
│   │   ├── page.tsx         # Home page (loads EditorApp)
│   │   └── api/route.js     # Minimal API endpoint
│   │
│   ├── components/          # React components (47 files)
│   │   ├── EditorApp.tsx    # Main orchestrator
│   │   ├── ImageEditor.tsx  # Konva canvas editor
│   │   ├── AppleStyleLayout.tsx  # Main UI layout
│   │   ├── AppleEffectsBrowser.tsx  # Effect selection
│   │   ├── AppleControlsPanel.tsx   # Settings sliders
│   │   ├── EffectLayers.tsx # Layer stack UI
│   │   └── ui/              # Primitives (slider, tabs, tooltip)
│   │
│   ├── hooks/               # Custom React hooks
│   │   ├── useEffectLayers.ts   # Layer management
│   │   ├── useHistory.ts        # Undo/redo
│   │   ├── useKeyboardShortcuts.ts
│   │   └── useImage.ts          # Image loading
│   │
│   ├── lib/                 # Utilities & core logic
│   │   ├── effects.ts       # Main effects engine (~12,800 lines)
│   │   ├── store.ts         # Zustand global store
│   │   ├── themes.ts        # Theme system
│   │   ├── effects/         # Modular effects system
│   │   │   ├── index.ts     # Entry point & re-exports
│   │   │   ├── types.ts     # TypeScript interfaces
│   │   │   ├── utils.ts     # Utility functions
│   │   │   ├── categories.ts # Effect categories
│   │   │   ├── legacy.ts    # Legacy effect mappings
│   │   │   ├── konvaLoader.ts # Dynamic Konva loading
│   │   │   └── filters/     # Custom Konva filters
│   │   ├── performance/     # Optimization utilities
│   │   │   ├── BufferPool.ts
│   │   │   ├── WorkerManager.ts
│   │   │   └── OptimizedBlur.ts
│   │   └── export/          # GIF/video export
│   │
│   ├── styles/              # CSS files
│   ├── types/               # TypeScript definitions
│   └── worker/              # Web Worker code
│
├── public/                  # Static assets
│   ├── effectsWorker.js     # Effects Web Worker
│   └── manifest.json        # PWA manifest
│
├── docs/                    # Documentation (consolidated)
└── .claude/                 # Claude Code configuration
    └── commands/            # Slash commands
```

## Data Flow

```
User uploads image
       ↓
EditorApp (state orchestrator)
       ↓
┌──────┴──────┐
│  Zustand    │ ← Global state (selectedImage, activeEffect, settings)
└──────┬──────┘
       ↓
AppleStyleLayout (UI shell)
       ↓
┌──────────────────────────────────────────┐
│  Left Panel    │  Center      │  Right   │
│  EffectsBrowser│  ImageEditor │  Controls│
└──────────────────────────────────────────┘
       ↓
ImageEditor applies effects via Konva filters
       ↓
Export to PNG/JPEG/GIF
```

## Effects System

### How Effects Work

Effects are Konva filter functions defined in `src/lib/effects.ts`. Each effect:

1. Receives `imageData` (Uint8ClampedArray)
2. Manipulates pixel values in-place
3. Gets applied to Konva.Image via `image.filters([filterFn])`

### Effect Categories (live in `effectCategories`)

| Category   | Examples                                                                                              |
| ---------- | ----------------------------------------------------------------------------------------------------- |
| Adjust     | brightness, contrast, saturation, hue, colorTemperature, clarity, exposure                            |
| Studios    | unifiedFilm, unifiedBlur, unifiedGlow, unifiedGlitch, unifiedVintage, unifiedPrint, advancedDithering |
| Stylize    | watercolor, oilPainting (Kuwahara), toon, posterEdges, cutout, stainedGlass                           |
| Color      | duotone, gradientMap, selectiveColor, colorBalance, splitTone, hslSecondary, channelMixer             |
| Texture    | noise, fractalNoise (seeded fBm), chromaticGrain, weavePattern, cellular, voronoi                     |
| Special FX | y2kChrome, doubleExposure, proMist, gradND, bleachBypass, surfaceBlur, anaglyph                       |
| Utility    | threshold, posterize, edgeDetection, sharpen (real unsharp), vignette, lensFlare                      |

### Film emulation (`src/lib/effects/film/`)

`unifiedFilm` emulates 28 documented stocks via a real **substrate** — NOT ad-hoc channel math:
`substrate.ts` runs `linear WB/matrix → per-channel characteristic curve (toe + shoulder) → saturation → halation → seeded grain → strength blend`. Per-stock recipes live in `film/stocks/*.ts` (kodak-negative, kodak-slide, fuji, cinema, bw). `grain.ts` = seeded structured grain (preview == export); `halation.ts` = physical red→orange highlight bloom in linear light. The ordered `FILM_STOCKS` array drives the `preset` index. Research + per-stock specs: `docs/EFFECTS_AUDIT_AND_ROADMAP.md` + `docs/effects-research/`.

### Pro effects (`src/lib/effects/pro/`)

10 separate, unit-tested modules (clarity, colorBalance, splitTone, proMist, gradND, hslSecondary, exposure, channelMixer, bleachBypass, surfaceBlur). Each exports `apply<Name>(data,w,h,params)` + an `<NAME>_EFFECT` descriptor; wired via the `proConfig`/`runPro` helpers in effects.ts.

### Curated Looks + Randomizer

`src/lib/looks/looks.ts` = 16 one-click named recipes (`LOOKS`, `lookToStackLayers`), surfaced by `LooksGallery.tsx`. The Smart Randomizer (`src/lib/randomizer/`) composes mood-weighted stacks across canonical slots; `EFFECT_META` reaches ~42 effects incl. all film stocks.

### Quality invariants

- **Stochastic effects are seeded** via `mulberry32` (preview == export). Add a `seed` setting to any new random effect.
- **Geometric warps sample through `effects/sampling.ts` (`sampleBilinear`/`warpImage`)** — never nearest-neighbor (jaggies).
- **Color-space helpers** in `effects/color-space.ts`: do exposure/blur/bloom math in LINEAR light (`SRGB_TO_LINEAR`, `linearToSrgbByte`, `makeExposureLUT`).
- `goldenEffects.test.ts` snapshots every dispatchable effect — it must stay deterministic.

### Adding a New Effect

1. Define effect config in `src/lib/effects.ts`:

```typescript
effectsConfig['myEffect'] = {
  label: 'My Effect',
  category: 'Stylize',
  settings: [
    { id: 'intensity', label: 'Intensity', min: 0, max: 1, defaultValue: 0.5, step: 0.01 },
  ],
};
```

2. Implement the filter function:

```typescript
const myEffectFilter = (imageData: KonvaImageData) => {
  const { data, width, height } = imageData;
  const intensity = this.myEffectIntensity?.() ?? 0.5;

  for (let i = 0; i < data.length; i += 4) {
    // Manipulate data[i] (R), data[i+1] (G), data[i+2] (B), data[i+3] (A)
  }
};
```

3. Add to category in `effectCategories`:

```typescript
effectCategories.Stylize.effects.push('myEffect');
```

## Component Versions (V2/V3 Variants)

Several components have alternative versions for experimentation:

| File                 | Purpose                           |
| -------------------- | --------------------------------- |
| `ControlPanelV2.tsx` | Tab-based category navigation     |
| `ControlPanelV3.tsx` | Virtual scrolling, recent effects |
| `FileUpload 2.tsx`   | Alternative upload UI             |
| `NavBar 2.tsx`       | Alternative navigation            |
| `tooltip 2.tsx`      | Alternative tooltip style         |

**Production uses:** `AppleStyleLayout.tsx` with `AppleEffectsBrowser.tsx` and `AppleControlsPanel.tsx`

## State Management

### Zustand Store (`src/lib/store.ts`)

```typescript
interface AppState {
  selectedImage: string | null; // Base64 image data
  activeEffect: string | null; // Current effect ID
  effectSettings: Record<string, number>; // Slider values
  history: string[]; // Undo stack
  sidebarOpen: boolean; // UI state
}
```

### Local Hooks

- `useEffectLayers` - Layer stack with opacity/visibility
- `useHistory` - Undo/redo with jump-to-state
- `useKeyboardShortcuts` - Keyboard handling

## Theme System

4 themes available, stored in localStorage:

| Theme        | Description            |
| ------------ | ---------------------- |
| `light`      | Light mode             |
| `instrument` | Dark with warm tones   |
| `terminal`   | Monospace/hacker style |
| `studio`     | Default dark mode      |

Toggle with `useTheme()` hook or `ThemeToggle` component.

## Performance Optimizations

### Buffer Pooling (`BufferPool.ts`)

Reuses `Uint8ClampedArray` buffers to reduce GC pressure.

```typescript
const buffer = getBufferPool().acquire(size);
// ... use buffer ...
getBufferPool().release(buffer);
```

### Web Worker Pool (`WorkerManager.ts`)

- 2-8 workers for heavy effects
- Auto-scales based on load
- Task queue with priority

### Progressive Rendering (`ImageEditor.tsx`)

- Fast preview pass (pixelRatio: 0.6, 50ms throttle)
- Full quality pass (device ratio, 180ms idle)

### Optimized Blur (`OptimizedBlur.ts`)

- Separable Gaussian: O(n x 2r) instead of O(n x r^2)
- Kernel caching (max 50 kernels)

## Keyboard Shortcuts

| Shortcut     | Action              |
| ------------ | ------------------- |
| Ctrl+Z       | Undo                |
| Ctrl+Shift+Z | Redo                |
| Ctrl+S       | Save                |
| Ctrl+O       | Open                |
| Ctrl+E       | Export              |
| Ctrl+B       | Before/After toggle |
| Ctrl+R       | Reset               |
| Delete       | Remove effect       |

## Testing

### Unit Tests (Jest)

```bash
npm test                    # Run all tests
npm run test:watch          # Watch mode
npm run test:coverage       # Coverage report (80% threshold)
```

### E2E Tests (Cypress)

```bash
npm run test:e2e            # Headless
npm run test:e2e:open       # Interactive
```

### Test Files

- `*.test.tsx` - Component tests
- `cypress/e2e/` - E2E tests (onboarding, accessibility)

## Deployment

### Vercel (Production)

- Auto-deploys on push to `main`
- Config in `vercel.json`
- Project ID: `prj_VlJlQxjVAL7PP6fj96KV2NYhauUi`

### Manual Deploy

```bash
./deploy.sh   # Stages, commits, pushes
```

## Known Issues & Gotchas

### Build Errors Block Builds

`next.config.js` sets `ignoreBuildErrors: false` and `eslint.ignoreDuringBuilds: false` — TypeScript **and** lint errors DO fail the production build. Keep `npm run build` green.

### SSR & Konva

Konva doesn't support SSR. Use dynamic imports:

```typescript
const loadKonva = async () => {
  if (typeof window === 'undefined') return;
  Konva = await import('konva');
};
```

### FFmpeg WASM (currently unwired)

The video/GIF encoders (`@ffmpeg/ffmpeg`, `gif.js`) exist but are not wired into the live export path (only PNG/JPEG ship). The site-wide COEP/COOP headers that SharedArrayBuffer would need were **removed** (they can block cross-origin images for zero current benefit). Re-add them scoped to a route when video export is actually wired.

### Worker Limitations

- Workers can't access DOM
- Must serialize data for transfer
- Use transferable objects when possible

## Code Style

### ESLint Rules (`.eslintrc.json`)

- TypeScript recommended rules
- React hooks enforced
- `console.log` allowed (for debugging)

### Prettier (`.prettierrc.json`)

- Single quotes
- 100 char line width
- 2 space indent
- Trailing commas (ES5)

### Naming Conventions

- Components: PascalCase (`ImageEditor.tsx`)
- Hooks: camelCase with `use` prefix (`useHistory.ts`)
- Utils: camelCase (`effects.ts`)
- Types: PascalCase (`EffectConfig`)

## Security Notes

- **Client-side only**: Images never leave the browser
- **No authentication**: Not needed for local processing
- **No secrets in repo**: Verified clean
- **Proper .gitignore**: Excludes `.env*.local`, `node_modules`

## Common Tasks

### Add a Component

1. Create in `src/components/`
2. Use TypeScript interfaces for props
3. Export from component file
4. Import where needed

### Add a Hook

1. Create in `src/hooks/`
2. Prefix with `use`
3. Return tuple or object
4. Add tests if complex

### Debug Effects

1. Check browser console for errors
2. Add `console.log` to filter function
3. Verify `imageData` dimensions
4. Check if effect is in `effectCategories`

### Fix Broken Build

```bash
npm run clean        # Clear .next cache
rm -rf node_modules
npm install
npm run build
```

---

_Last updated: January 2026_
_Maintained by: @pauljunbear_
