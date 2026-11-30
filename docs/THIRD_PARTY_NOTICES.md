# Third-Party Notices & Attribution

DeliveryVoice incorporates open-source libraries, fonts, speech tools, and geographic map data with attribution preserved below:

## Open-Source Packages & Tools

- **Next.js & React** (`next`, `react`, `react-dom`) — MIT License
- **MapLibre GL JS** (`maplibre-gl`) — BSD-3-Clause License (`https://maplibre.org/`)
- **Lucide Icons** (`lucide-react`) — ISC License
- **PostgreSQL (`pg`), PostGIS, `pg_trgm`** — PostgreSQL License / GPLv2+ (PostGIS extension)
- **Tailwind CSS** (`tailwindcss`, `@tailwindcss/postcss`) — MIT License
- **Zod** (`zod`) — MIT License
- **Vitest** (`vitest`) — MIT License
- **Inter Variable Font** (`src/app/fonts/inter-latin-var.woff2`) — SIL Open Font License 1.1
- **eSpeak NG** (installed inside Docker runner container for offline multilingual TTS fallback) — GPLv3+
- **MediaPipe Tasks Audio & YAMNet** (`@mediapipe/tasks-audio` and bundled `public/models/yamnet.tflite` pretrained AudioSet classifier) — Apache License 2.0

## Geographic Data & Vector Tiles

- **Map & Road Network Attribution:** `© OpenStreetMap contributors` (Open Database License — ODbL). Bundled Indiranagar road geometry in `public/geo/indiranagar-roads.geojson` and vector tile styling loaded via OpenFreeMap (`https://tiles.openfreemap.org/styles/liberty`, configurable via `MAPLIBRE_STYLE_URL`).

## Removed Component Notice

- An earlier unrendered prototype streetscape illustration adapted from *Nearby Walk* by Aakash Mehra (`https://aakashmehra.com/ref/nearbywalk`) was removed prior to public publication because explicit upstream redistribution licensing could not be verified offline. The current hero city-map and phone-lens visualization (`src/components/landing/DeliveryPhoneLensMap.tsx`) is independently implemented from scratch.
