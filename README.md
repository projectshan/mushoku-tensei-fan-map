# World of Mushoku Tensei — Interactive 3D Fan Map

An unofficial, open-source, interactive **3D WebGL2 world atlas & Rudeus Journey Tracker** of the Six-Faced World from *Mushoku Tensei: Jobless Reincarnation* — built from scratch in TypeScript, Three.js, and custom GLSL3 shaders.

**Created by:** [Shanjeeverse (YouTube)](https://www.youtube.com/channel/UC3S1VdWZdgb0bqEZ5DX6V-A)  
**Live 3D Map:** https://mushoku-tensei-fan-map.pages.dev/

---

## Features

- **Continuous Orbit-to-Street 3D World:** Smooth quadtree LOD terrain spanning every continent (Central, Demon, Millis, Begaritt, Divine, and Heaven) with cel-shaded mountains, rivers, oceans, beaches, snowfields, clouds, and coastal foam.
- **68 Procedurally Built 3D Settlements & Landmarks:** Walled capitals (Ars, Millishion, Sharia), villages (Buena Village, Migurd Village, Doldia Village), ports (Wind Port, Zant Port, Westport, Eastport), labyrinths (Teleportation Labyrinth), and Perugius's floating sky fortress **Chaos Breaker** — all generated procedurally in WebGL2 with zero external 3D model downloads.
- **Interactive Rudeus Journey Tracker (Season 1 → Season 3 Ep. 14 *"Resolve"*):**
  - 21 chronological stops, **51,346 km** of land & sea routes, and **7 glowing 3D parabolic teleport arcs** (Mana Disaster, Begaritt circles, Chaos Breaker sky ascent/descent, Perugius Demon Continent circles).
  - Color-coded by season (**S1 Gold**, **S2 Cyan**, **S3 Crimson**), solid canon roads vs. dashed estimated/sea routes, pulsing Traveler Beacon, canonical town era switching (pre- vs. post-Y.A.D. 417 Fittoa), dedicated Pre-Render Loading Screen, continuous moving camera glide, speed selector (`1× / 1.5× / 2×`), timeline scrubber, and `All / S1 / S2 / S3` tabs.
- **Dynamic Lighting & Weather:** Dawn, Day, Sunset, and Night cycles (with warm town lamp glow and starfields) plus Clear, Rain, Snow, Mist, and Overcast weather effects.
- **Spoiler Scope Toggle:** Switch between **All** and **Anime (through S3 Part 1)** in Settings to hide late-novel landmarks and labels.
- **Mobile & Low-End GPU Ready:** Off-thread Web Worker tile/town builder, automatic **Fast** (single-target WebGL2) vs. **Sharp** (MRT cel-outline) modes, and responsive portrait/landscape phone, tablet, and desktop layouts.
- **100% Static Hosting:** Zero backend servers, zero databases, zero API keys — deploy anywhere static files are served.

---

## Quick Start

**Requirements:** Node.js `>= 22` (for native TypeScript test stripping) and npm.

```bash
git clone https://github.com/projectshan/mushoku-tensei-fan-map.git
cd mushoku-tensei-fan-map
npm install
npm run dev
```

Open the local URL printed by Vite in any WebGL2-capable browser.

### Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Start the local Vite development server |
| `npm run build` | Build the production static bundle into `dist/` |
| `npm run preview` | Preview the built `dist/` folder locally |
| `npm run check` | Run strict TypeScript typechecking (`tsc --noEmit`) |
| `npm test` | Run the Node unit & data-integrity test suite |
| `npm run audit` | Run the automated copyright/privacy/static-host audit |

---

## Self-Hosting

`npm run build` produces a 100% static `dist/` folder (~17 MB, ~270 files) that can be hosted anywhere for free:

- **Cloudflare Pages:** Connect your fork with Build command `npm run build` and Build output directory `dist`. `public/_headers` is copied automatically for optimal caching.
- **Vercel / Netlify:** Connect your fork with Build command `npm run build` and Output directory `dist`.
- **GitHub Pages / Static Server:** Serve `dist/` over HTTPS (note: `base: './'` works under both root domains and subpaths).

---

## Project Structure

```text
├── index.html                  # App shell & inline SVG crest
├── public/
│   ├── _headers                # Cache-Control & security headers for Cloudflare Pages
│   ├── fonts/                  # Lexend, Cinzel, Cormorant Garamond (WOFF2 + SIL OFL 1.1)
│   ├── intro/                  # 6 procedural 3D WebGL scene postcards (p1..p6.webp)
│   └── terrain/                # Pre-baked height/info tiles, road/stream bins, towns, labels, cards & journey JSON
├── src/
│   ├── main.ts                 # Bootstrap, device presets, URL hash deep-links, Web Worker loader
│   ├── core/                   # WebGL2 3D engine (terrain, towns, forest, hedges, sky, clouds, post, trail3d, labels)
│   └── ui/                     # Interactive viewer, Place cards, Journey Tracker UI & helpers
├── test/                       # Unit & baked-asset integrity tests
└── scripts/
    └── audit_public.mjs        # Automated safety, leak & static-hosting limit audit
```

---

## Contributing

Contributions are welcome — bug fixes, shader improvements, mobile performance optimizations, accessibility upgrades, new UI features, and procedural architecture polish! Please read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request.

---

## License & Disclaimer

- **Source Code:** Licensed under the [MIT License](LICENSE).
- **Third-Party & IP Notices:** See [NOTICE.md](NOTICE.md) and `public/fonts/OFL-*.txt` (SIL Open Font License 1.1).
- **Disclaimer:** This is an unofficial, non-commercial fan project created by [**Shanjeeverse**](https://www.youtube.com/channel/UC3S1VdWZdgb0bqEZ5DX6V-A) and community contributors. *Mushoku Tensei: Jobless Reincarnation* is © Rifujin na Magonote / MF Books / KADOKAWA / Mushoku Tensei Production Committee. No official artwork, anime stills, or novel text are hosted in this repository.
