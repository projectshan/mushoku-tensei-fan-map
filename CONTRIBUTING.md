# Contributing to World of Mushoku Tensei — 3D Fan Map

Thanks for helping improve this open-source 3D fan atlas! Whether you are fixing a shader bug, improving mobile performance, polishing procedural 3D towns, or upgrading the Journey Tracker UI, pull requests are welcome.

## Development Setup

```bash
npm install
npm run dev
```

## Before Opening a Pull Request

Run all checks locally and make sure they pass cleanly:

```bash
npm run check   # TypeScript strict typecheck
npm test        # Unit & data-integrity test suite
npm run build   # Production Vite build into dist/
npm run audit   # Safety, copyright & static-hosting constraint audit
```

## Ground Rules

1. **No copyrighted assets or verbatim novel text:** Never commit anime screenshots, manga panels, official map scans, or verbatim Light Novel quotes (even inside code comments or JSON descriptions). All visuals must be procedural 3D renders or original SVG/CSS UI.
2. **Spoiler hygiene:** Keep the default Journey Tracker spoiler-safe through **Season 3 Cour 1 (Episode 14)** and tag any new late-novel landmarks properly via `scopes` so the **Story Scope → Anime** toggle continues hiding them.
3. **Mobile WebGL2 compatibility:** Keep fragment shaders within OpenGL ES 3.00 / Mali-G57 limits (`<= 256` active uniform vector slots, `<= 16` fragment texture samplers, no reversed `smoothstep` edges — use `rstep` from `src/core/glsl.ts`), and test both **Sharp** (`?detail=sharp`) and **Fast** (`?detail=fast`) modes.
4. **Stay 100% static:** Avoid adding required backend servers or paid third-party APIs so anyone can clone and self-host the `dist/` folder for free.
