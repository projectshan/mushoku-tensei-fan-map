export type RGB = [number, number, number];

/** sRGB 0..255 to linear 0..1, so the values below read like the colour pickers they came from. */
export function srgb(r: number, g: number, b: number): RGB {
  const f = (c: number) => { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
  return [f(r), f(g), f(b)];
}

export interface Style {
  sun: { azimuthDeg: number; elevationDeg: number; color: RGB; ambient: RGB };
  sky: { zenith: RGB; mid: RGB; horizon: RGB; sunGlow: RGB };
  haze: { color: RGB; perCell: number; heightFalloff: number; liftCells: number;

    view: { color: RGB; max: number; reach: number; fade: [number, number]; keep: [number, number]; near: [number, number] } };
  cel: { threshold: number; softness: number; mid: number; midMix: number; smoothCells: number };
  grass: { lit: RGB; litWarm: RGB; litCool: RGB; shade: RGB };
  forest: { lit: RGB; shade: RGB; gap: RGB; crownCells: number; canopyCells: number; treeCells: number };
  trees: {
    px: [number, number]; floor: RGB; floorLit: RGB; trunk: RGB; crownHeight: number; crownDepth: number;
    grow: [number, number]; up: number; shadow: number; leaf: [number, number]; lone: number; conifer: { height: number; width: number }; lod: [number, number];
    maxChunks: number; ball: number; cone: [number, number]; rim: number;
  };
  rock: { lit: RGB; shade: RGB; crevice: RGB };
  highland: { lit: RGB; shade: RGB; scrubLit: RGB; scrubShade: RGB; aridLit: RGB; aridShade: RGB; barrenLit: RGB; barrenShade: RGB;
    coldLit: RGB; coldShade: RGB; lushLit: RGB; lushShade: RGB };
  snow: { lit: RGB; shade: RGB; fromCells: number; fullCells: number };
  sand: { lit: RGB; shade: RGB };
  sea: { deep: RGB; mid: RGB; shallow: RGB; foam: RGB };
  inland: { shallow: RGB; deep: RGB; shore: RGB };
  zones: {
    arid: { grassLit: RGB; grassShade: RGB; rockLit: RGB; rockShade: RGB; sandLit: RGB; sandShade: RGB };
    barren: { earthLit: RGB; earthWarm: RGB; earthShade: RGB; rockLit: RGB; rockShade: RGB; crevice: RGB; forestLit: RGB; forestShade: RGB };
    lush: { slopeLit: RGB; slopeShade: RGB; treeLineCells: number; snowDropCells: number };
    cold: { grassLit: RGB; grassShade: RGB; forestLit: RGB; forestShade: RGB; rockLit: RGB; rockShade: RGB; snowDropCells: number; patches: number };
  };
  cloud: { lit: RGB; shade: RGB; base: RGB };
  line: { color: RGB; strength: number; fadeCells: number };
  regions: {
    ink: RGB; paper: RGB; tint: number; tintFar: number; glow: number; glowFar: number; glowCells: number; borderPx: number; borderCells: number;
    colors: Record<string, RGB>; fallback: RGB[];
  };
  roads: {
    core: RGB; ink: RGB; track: RGB; sea: RGB; cells: number; minPx: [number, number, number]; maxPx: number; edgePx: number;
    dashCells: number; fillerAlpha: number; fillerWidth: number; seaPx: [number, number]; seaDashCells: number; seaAlpha: number;
  };
  streams: { water: RGB; bank: RGB; greenLit: RGB; greenShade: RGB; reedLit: RGB; reedShade: RGB; minPx: number; green: number };
  glow: { threshold: number; strength: number };

  rim: { color: RGB; amount: number; px: number };

  journey: { linePx: number; ink: RGB; parchment: RGB; parchmentDark: RGB };
  towns: {
    unitCells: number; houseCells: number; lodPx: [number, number]; groundLift: [number, number];
    colors: Record<string, RGB>; shade: RGB; glass: RGB; lamp: RGB; stoneGlow: RGB; circleGlow: RGB; cloth: RGB[]; paint: RGB[];
    fields: { wheat: RGB; ripe: RGB; vatirus: RGB; veg: RGB; soil: RGB; fallow: RGB; pasture: RGB; hedge: RGB; shade: RGB; cells: number };
    ground: { cobble: RGB; mass: RGB; wall: RGB; kinds: RGB[]; masses: RGB[]; rims: RGB[] };
    crownNearCells: number; canopyNearCells: number; roadSurfaceCells: number; roadDirt: RGB;
    grade: { sat: number; val: number; tint: [number, number, number] };
  };
  labels: {
    paper: Css; ink: Css; shadow: string; fade: number; overlapPx: number; marginPx: number; stemPx: number; pinPx: number;
    horizonDeg: [number, number]; edgePx: [number, number]; natureFill: Css; night: { dim: Css; from: number; to: number };
    ranks: Record<string, LabelRank>;
  };
}

/** A colour for Canvas 2D (the labels): sRGB 0..255, as a colour picker shows it. */
export type Css = [number, number, number];

export interface LabelRank { kind: 'plate' | 'pin' | 'text' | 'title'; size: number; track: number; band: [number, number]; fill?: Css; dark?: boolean; alpha?: number }

export const STYLE: Style = {

  // shade cool (anime-style games' warm key and cool fill)
  sun: { azimuthDeg: 318, elevationDeg: 30, color: srgb(255, 243, 220), ambient: srgb(150, 170, 205) },

  // the horizon, 130,192,212 higher; was zenith 42,132,214, mid 99,184,232)

  // pale overhead). Was zenith 58,150,220, mid 128,198,236, horizon 222,238,244
  sky: { zenith: srgb(44, 158, 198), mid: srgb(86, 190, 224), horizon: srgb(214, 238, 242), sunGlow: srgb(255, 248, 226) },

  haze: { color: srgb(184, 212, 230), perCell: 0.046, heightFalloff: 2.5, liftCells: 3,

    // dark to the horizon in every low view (L 31 to 63, hue 131 to 198). The far mountains stand bluer and a little

    // 239), so they separate from it: this colour is L 63 C 26 hue 251

    view: { color: srgb(106, 160, 198), max: 0.66, reach: 2.0, fade: [3, 9], keep: [0.45, 1.3], near: [0.12, 0.4] } },
  cel: { threshold: 0.16, softness: 0.03, mid: 0.43, midMix: 0.5, smoothCells: 0.03 },

  // Millis's land (were lit 150,200,88, warm 192,212,104, cool 108,172,92, shade 58,108,100; woods 92,150,70, 38,84,72)

  // warm 172,204,90, cool 76,160,96, shade 38,94,90)
  grass: { lit: srgb(124, 160, 62), litWarm: srgb(164, 164, 64), litCool: srgb(92, 146, 66), shade: srgb(42, 84, 62) },

  // @10:50); ours rendered 48,98,70, too blue (was lit 62,134,70, shade 22,72,64, gap 16,46,42)
  forest: { lit: srgb(98, 152, 56), shade: srgb(36, 84, 40), gap: srgb(18, 50, 30), crownCells: 0.028, canopyCells: 0.006, treeCells: 0.03 },

  // crownNearCells), rising out of it while the crown's grid grows from px[0] to px[1] renderer pixels (so no tree
  // pops in: at px[0] it is the painted crown on the canopy), the forest floor sinking from the canopy to the
  // ground under them. Sizes in the crown's own radius: its middle crownHeight over the ground, its half height
  // crownDepth. Under the trees a floor of undergrowth in the shade
  // (floor) and where the sun gets through (floorLit). Risen, a crown is grow[0] to grow[0] + grow[1] times the

  // shadows on each other's crowns are `shadow` as dark as on the ground. lone: lone trees round the woods (a share

  // building metres across (leaf[1]: how far each clump keeps its light past the crown's edge of shade). Conifers

  // the 3D trees still looked flat) The painted crowns are shapes seen along the camera's ray, not discs on the
  // canopy (terrain.ts crownBalls), and the 3D trees rise from those same shapes: a ball whose middle stands `ball`
  // radii over the canopy, or for a conifer a cone cone[0] radii across its foot and cone[1] high; each darker towards
  // its outline as seen (to rim times its light), so it stands out from the crowns behind it
  trees: {

    px: [16, 33], floor: srgb(42, 70, 42), floorLit: srgb(104, 138, 60), trunk: srgb(96, 74, 60),
    crownHeight: 1.8, crownDepth: 0.95, grow: [1.02, 0.3], up: 0.35, shadow: 0.55, leaf: [2.6, 0.5], lone: 1.0, conifer: { height: 3.1, width: 0.82 },
    lod: [42, 130], maxChunks: 900, ball: 0.25, cone: [0.8, 2.4], rim: 0.62,
  },

  // charcoal shade, snow only on the highest crests (from 0.36 cells, lower in the cold North), its shaded side a grey
  // blue, not periwinkle (were rock 150,156,172 / 78,92,134 / 40,50,84, snow shade 150,166,218 from 0.25 to 0.31)
  rock: { lit: srgb(132, 120, 112), shade: srgb(54, 50, 64), crevice: srgb(28, 26, 38) },
  snow: { lit: srgb(246, 248, 252), shade: srgb(166, 176, 202), fromCells: 0.36, fullCells: 0.42 },

  // foothills easing out into the plains, olive-umber with dark scrub in patches; by zone ochre-brown (arid), dark
  // rust (barren), slate moor (cold), deep olive (lush)
  highland: {
    lit: srgb(146, 126, 84), shade: srgb(72, 60, 62), scrubLit: srgb(76, 92, 56), scrubShade: srgb(36, 50, 44),
    aridLit: srgb(180, 120, 74), aridShade: srgb(104, 66, 56), barrenLit: srgb(148, 108, 66), barrenShade: srgb(74, 54, 42),
    coldLit: srgb(132, 144, 146), coldShade: srgb(58, 68, 90), lushLit: srgb(102, 138, 76), lushShade: srgb(46, 80, 72),
  },
  sand: { lit: srgb(236, 220, 176), shade: srgb(170, 160, 168) },

  // 12,92,176, shallow 18,166,184)
  sea: { deep: srgb(10, 46, 112), mid: srgb(16, 98, 166), shallow: srgb(38, 168, 180), foam: srgb(246, 252, 255) },
  inland: { shallow: srgb(104, 204, 212), deep: srgb(46, 142, 202), shore: srgb(220, 244, 246) },

  zones: {

    // Labyrinth's cliff; the arrival at Rapan), was a yellow-olive dry grass

    // light; ours rendered 239,193,107, too pale and yellow): was grass 220,170,98 / 156,104,84, rock 206,168,124 / 120,88,100,
    // sand 230,184,104 / 180,122,84
    arid: { grassLit: srgb(212, 152, 88), grassShade: srgb(146, 92, 64), rockLit: srgb(196, 148, 106), rockShade: srgb(112, 78, 70),

      sandLit: srgb(208, 140, 78), sandShade: srgb(150, 88, 56) },
    barren: {

      // 110,82,88, rock 214,208,196 / 108,104,120 / 64,58,70, woods 140,128,82 / 84,76,62)

      // 206,150,98 / 92,56,62, rock 168,156,150 / 70,60,72 / 42,34,44, woods 118,104,66 / 66,54,50)
      earthLit: srgb(184, 136, 76), earthWarm: srgb(210, 168, 92), earthShade: srgb(94, 68, 50),
      rockLit: srgb(150, 130, 108), rockShade: srgb(62, 50, 44), crevice: srgb(34, 26, 22),
      forestLit: srgb(112, 110, 60), forestShade: srgb(58, 56, 40),
    },
    lush: { slopeLit: srgb(98, 168, 110), slopeShade: srgb(42, 100, 110), treeLineCells: 0.2, snowDropCells: 0.06 },
    cold: {

      // (were grass 168,196,150 / 76,104,124, woods 70,122,96 / 30,64,76)

      // and white only where the snow lies: a cool sage grass under the lying-snow patches (was a frost-pale 190,212,206

      grassLit: srgb(150, 172, 138), grassShade: srgb(68, 92, 100),
      forestLit: srgb(50, 82, 72), forestShade: srgb(22, 40, 46),

      rockLit: srgb(118, 128, 144), rockShade: srgb(46, 54, 78), snowDropCells: 0.12, patches: 0.75,
    },
  },
  cloud: { lit: srgb(255, 254, 250), shade: srgb(190, 204, 234), base: srgb(152, 170, 212) },

  line: { color: srgb(34, 40, 66), strength: 0.85, fadeCells: 26 },

  // far off, where the bands are thin: a political map of the world), a band of it
  // (glowCells wide, wider far off) along the inside of its own border, and the border in ink (dashed when
  // ESTIMATED), about borderPx wide on screen. Colours keep off green: a green band vanishes on grass
  regions: {

    // side, a soft wide glaze of the country's colour inside (was a strong narrow band, glow 0.95 over 0.07 cells)
    ink: srgb(62, 38, 28), paper: srgb(244, 234, 206), tint: 0.0, tintFar: 0.0, glow: 0.5, glowFar: 0.8, glowCells: 0.13, borderPx: 2.3, borderCells: 0.013,
    colors: {
      'asura-kingdom': srgb(236, 92, 92), 'fittoa-region': srgb(244, 150, 82), 'donati-region': srgb(232, 116, 156),
      'milbotts-region': srgb(226, 176, 84), 'northern-territories': srgb(104, 158, 236), 'duchy-of-neris': srgb(80, 192, 204),
      'ranoa-kingdom': srgb(150, 116, 226), 'duchy-of-basherant': srgb(84, 124, 214), 'biheiril-kingdom': srgb(214, 112, 196),
      'conflict-zone': srgb(204, 118, 66), 'shirone-kingdom': srgb(234, 198, 72), 'kikka-kingdom': srgb(204, 146, 226),
      'sanakia-kingdom': srgb(240, 112, 96), 'king-dragon-kingdom': srgb(104, 98, 216), 'holy-country-of-millis': srgb(248, 214, 100),
      'beastmen-territory': srgb(228, 132, 60), 'hobbit-territory': srgb(236, 120, 170), 'elf-territory': srgb(90, 206, 214),
      'dwarf-territory': srgb(178, 96, 84),
    },
    fallback: [srgb(220, 120, 120), srgb(120, 160, 220), srgb(220, 200, 110), srgb(130, 200, 140), srgb(190, 140, 210)],
  },

  // of a highway's width, a track 0.55 and no ink edge. Widths are in pixels of the finished video (the renderer
  // scales them by its supersampling), measured across the road on screen: up close a road is `cells` wide, from
  // far off never under minPx (half widths: highway, road, track; so a highway stays a 5-pixel line and a track a
  // 2.3-pixel one, readable on a phone at any zoom), never over maxPx. Roads the novels do not show (filler) are
  // fillerWidth as wide, lighter and dotted; sea routes are white dashes on the water, seaPx half wide
  roads: {
    core: srgb(255, 238, 196), ink: srgb(84, 56, 42), track: srgb(150, 112, 74), sea: srgb(252, 252, 255),
    cells: 0.004, minPx: [1.5, 1.25, 1.15], maxPx: 2.6, edgePx: 1.0, dashCells: 0.05, fillerAlpha: 0.75, fillerWidth: 0.85,
    seaPx: [1.2, 1.8], seaDashCells: 0.1, seaAlpha: 0.85,
  },

  // a stream and the town lake it runs into match; a dark wet edge; green banks (the towns' grass, darker clumps of

  // video pixels (fading out instead)
  streams: {
    water: srgb(70, 150, 200), bank: srgb(96, 84, 70), greenLit: srgb(140, 192, 90), greenShade: srgb(72, 104, 82),
    reedLit: srgb(92, 146, 70), reedShade: srgb(50, 80, 66), minPx: 1.1, green: 2.4,
  },
  glow: { threshold: 0.62, strength: 0.55 },

  rim: { color: srgb(255, 246, 222), amount: 0.55, px: 2.5 },

  journey: { linePx: 5.5, ink: srgb(58, 32, 18), parchment: srgb(236, 222, 190), parchmentDark: srgb(196, 170, 128) },

  // light. unitCells: cells to a building metre (buildings are bigger than the town's spread, like a model town);
  // a building settles into the ground between lodPx video pixels; pieces of ground (yards, gardens) stand
  // groundLift[0] per cell of distance plus groundLift[1] over the terrain; the shade side is the lit colour times `shade`.

  // fallow between, green hedges; parcels about `cells` across. Close up the forests' crowns, the canopy and the

  towns: {
    unitCells: 0.00005, houseCells: 0.0004, lodPx: [1.2, 3.0], groundLift: [3e-5, 4e-6],
    colors: {

      // yellow-green lawn (146,162,51; was lime 143,188,106), wood weathered (113,94,68; was 152,115,86), Buena's thatch
      // lighter (156,140,112), the cottage plaster warm cream (229,213,168), the leaves yellower (94,108,44). The render's
      // light and grade lift the darks, so the bases sit darker than the targets.
      plaster: srgb(232, 218, 192), timber: srgb(16, 10, 8), stone: srgb(202, 198, 186), roof: srgb(170, 88, 68),
      slate: srgb(122, 132, 152), shingle: srgb(146, 120, 94), rock: srgb(156, 146, 132), grass: srgb(149, 173, 8),
      leaf: srgb(74, 128, 64), trunk: srgb(104, 76, 58), cobble: srgb(166, 156, 142), earth: srgb(194, 168, 124),
      dark: srgb(46, 40, 52), cloth: srgb(236, 230, 214), wood: srgb(127, 101, 64), straw: srgb(226, 198, 118),

      crag: srgb(178, 200, 190), adobe: srgb(222, 190, 140), black: srgb(64, 60, 74), gold: srgb(218, 172, 74),
      painted: srgb(255, 255, 255), bark: srgb(118, 88, 66),

      roaroof: srgb(150, 76, 56),

      // for the Biheiril Kingdom's towns
      plank: srgb(152, 94, 44), plankroof: srgb(150, 86, 38),
      creamstone: srgb(226, 208, 188),
      sandrock: srgb(178, 162, 140),

      jade: srgb(36, 196, 150),

      water: srgb(70, 150, 200), marble: srgb(238, 236, 230), silver: srgb(190, 200, 214),

      brick: srgb(160, 92, 70), bluestone: srgb(150, 168, 178), bone: srgb(222, 224, 230),

      snowroof: srgb(240, 242, 248), dojowall: srgb(150, 118, 88),

      sandstone: srgb(214, 186, 146),

      desertrock: srgb(206, 172, 132), sand: srgb(232, 176, 108),

      shell: srgb(150, 146, 82),

      // than the open sea, the reef's dark wet rock
      reef: srgb(86, 200, 214), abyss: srgb(16, 52, 112), foam: srgb(246, 252, 255), reefrock: srgb(88, 86, 84),

      mudwall: srgb(196, 162, 118),

      thatch: srgb(172, 154, 118),

      cottage: srgb(255, 246, 200), leaded: srgb(196, 158, 86), roses: srgb(60, 108, 54), verdigris: srgb(112, 172, 166), foliage: srgb(97, 125, 27),

      logs: srgb(132, 104, 78),

      medina: srgb(224, 184, 136),

      teal: srgb(74, 150, 162),

      // 34,54,71)
      skyrock: srgb(36, 54, 62), crystal: srgb(60, 114, 120), castlewhite: srgb(234, 238, 244), skyroof: srgb(96, 126, 152),
      magiccircle: srgb(30, 50, 68),

      skylawn: srgb(92, 148, 70),
    },

    // judgment)

    // the violet our towns had (Rikket hue 299); was 0.4, 0.45, 0.78. Kept at the old shade's brightness: a lighter one
    // (0.42, 0.58, 0.8) made the houses' fine detail flicker more on a slow drift (0.21% to 0.28% of the frame)
    shade: [0.35, 0.48, 0.66], glass: srgb(56, 66, 90), lamp: srgb(255, 200, 112), stoneGlow: srgb(255, 240, 206),

    circleGlow: srgb(169, 249, 244),
    cloth: [srgb(204, 74, 64), srgb(64, 108, 178), srgb(86, 146, 88), srgb(228, 188, 82), srgb(238, 232, 216)],

    paint: [srgb(196, 78, 66), srgb(70, 112, 176), srgb(230, 190, 82), srgb(92, 152, 100), srgb(70, 156, 166), srgb(236, 230, 214), srgb(206, 132, 70)],
    fields: {
      wheat: srgb(214, 198, 104), ripe: srgb(232, 196, 104), vatirus: srgb(184, 162, 214), veg: srgb(96, 150, 72),
      soil: srgb(140, 112, 82), fallow: srgb(178, 150, 104), pasture: srgb(128, 184, 82), hedge: srgb(56, 104, 58),
      shade: [0.3, 0.42, 0.72], cells: 0.0034,
    },
    ground: {
      cobble: srgb(162, 152, 138), mass: srgb(174, 102, 80), wall: srgb(214, 208, 194),

      // snow, the forest floor under a village's giant trees), far off the patch of roofs (red tiles, flat clay roofs, white, grey slate) and the wall ring (stone,
      // the crater's rock)
      kinds: [srgb(162, 152, 138), srgb(198, 170, 126), srgb(230, 178, 116), srgb(236, 240, 246), srgb(84, 116, 66)],
      masses: [srgb(174, 102, 80), srgb(206, 176, 128), srgb(226, 226, 220), srgb(128, 132, 146)],
      rims: [srgb(214, 208, 194), srgb(184, 204, 196)],
    },
    crownNearCells: 0.0005, canopyNearCells: 0.0006, roadSurfaceCells: 0.00022, roadDirt: srgb(204, 176, 130),

    grade: { sat: 0.8, val: 0.9, tint: [1.0, 0.98, 0.95] },
  },

  // bold capitals) in our colours: warm paper and the outlines' ink. Sizes are for a 1080-line picture (scaled with
  // the preset's height). A label fades in and out over `fade` times the ends of its band; a lower-ranked label fades
  // out as it runs `overlapPx` into a higher-ranked one (plus marginPx round each); a place seen from the camera
  // less than horizonDeg above the horizontal (out on a low view's horizon) fades out. These fades are short on
  // purpose, so a still is seldom caught with a label half gone: in a shot each label's opacity is also averaged
  // over the shot's last 0.2 s (labels.ts update), which makes every change a fade in time. Settlements stand stemPx
  // over a pin pinPx across. The order of `ranks` is the priority
  labels: {

    paper: [248, 238, 214], ink: [52, 36, 30], shadow: 'rgba(24, 14, 8, 0.45)', fade: 1.12, overlapPx: 6, marginPx: 3,
    stemPx: 22, pinPx: 11, horizonDeg: [3.6, 4],

    // of the picture (never cut by the frame); natural features in a warm cream (they read over snow); after dark
    // the labels dim and cool towards night.dim as the grade's brightness (luminance of its multiply) falls from
    // night.to to night.from
    edgePx: [16, 60], natureFill: [255, 240, 204], night: { dim: [190, 198, 222], from: 0.25, to: 0.95 },
    ranks: {

      // the land in wide-spaced engraved capitals, a little see-through; countries, lands and regions in sepia ink
      continent: { kind: 'title', size: 34, track: 13, band: [9, 150], alpha: 0.88 },

      sea: { kind: 'text', size: 40, track: 12, band: [3, 150], fill: [214, 232, 246] },
      capital: { kind: 'pin', size: 28, track: 1.8, band: [0.02, 20] },

      // letter the areas round them; Sharia had given way to the Duchy of Basherant's name)
      city: { kind: 'pin', size: 26, track: 1.5, band: [0.018, 13] },

      // more widely spaced; a region inside it smaller, lighter and closer set, so the eye reads one inside the other
      country: { kind: 'title', size: 28, track: 7.5, band: [2.4, 24], dark: true },
      range: { kind: 'text', size: 29, track: 3, band: [1.4, 21] },
      land: { kind: 'title', size: 21, track: 4.5, band: [1.1, 13], dark: true },
      region: { kind: 'title', size: 16.5, track: 3, band: [0.8, 11], dark: true, alpha: 0.8 },
      forest: { kind: 'text', size: 27, track: 2.8, band: [1, 14] },
      town: { kind: 'pin', size: 24, track: 1.3, band: [0.016, 8] },
      island: { kind: 'text', size: 24, track: 1.8, band: [0.8, 12] },
      peak: { kind: 'text', size: 24, track: 1.8, band: [0.25, 5] },
      village: { kind: 'pin', size: 23, track: 1.2, band: [0.015, 3.5] },
      pass: { kind: 'text', size: 22, track: 1.5, band: [0.3, 5] },
      river: { kind: 'text', size: 22, track: 1.8, band: [0.3, 5] },
    },
  },
};

/** The direction towards the sun (x east, y up, z south), from azimuth (clockwise from north) and elevation. */
export function sunDirection(s: Style): [number, number, number] {
  const az = (s.sun.azimuthDeg * Math.PI) / 180, el = (s.sun.elevationDeg * Math.PI) / 180;
  return [Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)];
}

export interface Light {
  /** elevationDeg lights the scene; the disc and its glow stand lower in the sky at discDeg (a low sun's light
   *  would leave every flat field under the cel step, in shade: the anime keeps sunset fields lit gold) */
  sun: { azimuthDeg: number; elevationDeg: number; discDeg: number; color: RGB };

  tint?: number;

  viewHaze?: RGB;

  sunHaze?: number;

  cloudForm?: number;
  sky: { zenith: RGB; mid: RGB; horizon: RGB; sunGlow: RGB };
  haze: RGB;
  cloud: { lit: RGB; shade: RGB; base: RGB };
  grade: { mul: RGB; sat: number; knee?: number };
  lamps: number;   // windows and lamps in the towns, 0 .. 1
  stars: number;   // 0 .. 1
  disc: number;    // the disc in the sky at the light's direction: 1 the sun, less a paler moon
}

export const TIMES: Record<string, Light> = {
  day: {
    sun: { azimuthDeg: STYLE.sun.azimuthDeg, elevationDeg: STYLE.sun.elevationDeg, discDeg: STYLE.sun.elevationDeg, color: STYLE.sun.color },
    sky: STYLE.sky, haze: STYLE.haze.color, viewHaze: STYLE.haze.view.color, sunHaze: 0.7, cloud: STYLE.cloud,
    grade: { mul: [1, 1, 1], sat: 1 }, lamps: 0, stars: 0, disc: 1,
  },
  dawn: {
    sun: { azimuthDeg: 75, elevationDeg: 20, discDeg: 5, color: srgb(255, 226, 200) },
    sky: { zenith: srgb(84, 128, 200), mid: srgb(178, 188, 226), horizon: srgb(255, 222, 204), sunGlow: srgb(255, 236, 214) },
    haze: srgb(214, 206, 224), cloud: { lit: srgb(255, 236, 226), shade: srgb(176, 172, 212), base: srgb(150, 144, 196) },

    viewHaze: srgb(176, 170, 196),
    grade: { mul: srgb(248, 242, 250), sat: 0.95 }, lamps: 0.25, stars: 0, disc: 1,
  },
  golden: {
    sun: { azimuthDeg: 290, elevationDeg: 24, discDeg: 13, color: srgb(255, 218, 160) },
    sky: { zenith: srgb(64, 120, 204), mid: srgb(150, 182, 226), horizon: srgb(255, 222, 176), sunGlow: srgb(255, 212, 150) },
    haze: srgb(236, 210, 176), cloud: { lit: srgb(255, 238, 206), shade: srgb(204, 178, 196), base: srgb(176, 154, 184) },
    viewHaze: srgb(150, 150, 168),
    grade: { mul: srgb(255, 246, 228), sat: 1.05 }, lamps: 0, stars: 0, disc: 1,
  },

  // is a pink-grey (198,166,164; 164,117,116), peach only low down (241,199,162 at C 26, never over 31), the clouds
  // lavender (153,133,162); ours was magenta at the top (hue 335 to 350) and twice as orange low (C 47). The land
  // keeps its daylight brightness turned gold (grass 171,144,61 to 152,137,44): the sun less orange and the grade lighter
  sunset: {
    sun: { azimuthDeg: 280, elevationDeg: 17, discDeg: 4, color: srgb(255, 212, 146) }, tint: 0.85, cloudForm: 1.0,
    sky: { zenith: srgb(166, 148, 172), mid: srgb(216, 194, 198), horizon: srgb(244, 214, 196), sunGlow: srgb(230, 186, 140) },
    haze: srgb(236, 204, 184), cloud: { lit: srgb(240, 200, 176), shade: srgb(178, 166, 184), base: srgb(160, 148, 168) },
    viewHaze: srgb(150, 124, 98),
    grade: { mul: srgb(255, 240, 214), sat: 1.08 }, lamps: 0.35, stars: 0, disc: 1,
  },
  dusk: {
    sun: { azimuthDeg: 270, elevationDeg: 15, discDeg: -3, color: srgb(186, 168, 220) },
    sky: { zenith: srgb(54, 70, 140), mid: srgb(130, 118, 182), horizon: srgb(240, 160, 150), sunGlow: srgb(250, 170, 140) },
    haze: srgb(150, 136, 186), cloud: { lit: srgb(214, 170, 196), shade: srgb(120, 110, 170), base: srgb(100, 92, 156) },
    viewHaze: srgb(104, 96, 146),
    grade: { mul: srgb(186, 168, 214), sat: 0.82, knee: 0.4 }, lamps: 0.8, stars: 0.35, disc: 0,
  },
  night: {
    sun: { azimuthDeg: 330, elevationDeg: 42, discDeg: 42, color: srgb(210, 224, 255) },
    sky: { zenith: srgb(40, 60, 132), mid: srgb(70, 98, 170), horizon: srgb(110, 140, 196), sunGlow: srgb(150, 170, 220) },
    haze: srgb(110, 136, 196), cloud: { lit: srgb(176, 194, 236), shade: srgb(96, 112, 170), base: srgb(80, 96, 156) },
    viewHaze: srgb(84, 104, 160),
    grade: { mul: srgb(104, 128, 206), sat: 0.58, knee: 1.1 }, lamps: 1, stars: 1, disc: 0.55,
  },
};

/** The day's course (hours, 0 to 24): which light holds at each hour; between two the light blends. */
export const CLOCK: [number, string][] = [
  [0, 'night'], [4.6, 'night'], [5.6, 'dawn'], [7, 'day'], [15.3, 'day'], [16.8, 'golden'], [18, 'sunset'], [19, 'dusk'],
  [20.2, 'night'], [24, 'night'],
];

const mixRGB = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** The light at an hour (CLOCK), blended between its two neighbours; the sun's direction turns the short way. */
export function lightAt(hours: number): Light {
  const h = ((hours % 24) + 24) % 24;
  let i = 0;
  while (i < CLOCK.length - 2 && h > CLOCK[i + 1][0]) i++;
  const [h0, n0] = CLOCK[i], [h1, n1] = CLOCK[i + 1], a = TIMES[n0], b = TIMES[n1];
  const x = h1 > h0 ? (h - h0) / (h1 - h0) : 0, t = x * x * (3 - 2 * x);
  let dAz = b.sun.azimuthDeg - a.sun.azimuthDeg;
  dAz -= 360 * Math.round(dAz / 360);
  return {
    sun: {
      azimuthDeg: a.sun.azimuthDeg + dAz * t, elevationDeg: a.sun.elevationDeg + (b.sun.elevationDeg - a.sun.elevationDeg) * t,
      discDeg: a.sun.discDeg + (b.sun.discDeg - a.sun.discDeg) * t, color: mixRGB(a.sun.color, b.sun.color, t),
    },
    sky: { zenith: mixRGB(a.sky.zenith, b.sky.zenith, t), mid: mixRGB(a.sky.mid, b.sky.mid, t), horizon: mixRGB(a.sky.horizon, b.sky.horizon, t), sunGlow: mixRGB(a.sky.sunGlow, b.sky.sunGlow, t) },
    haze: mixRGB(a.haze, b.haze, t), viewHaze: mixRGB(a.viewHaze ?? a.haze, b.viewHaze ?? b.haze, t),
    cloud: { lit: mixRGB(a.cloud.lit, b.cloud.lit, t), shade: mixRGB(a.cloud.shade, b.cloud.shade, t), base: mixRGB(a.cloud.base, b.cloud.base, t) },
    grade: { mul: mixRGB(a.grade.mul, b.grade.mul, t), sat: a.grade.sat + (b.grade.sat - a.grade.sat) * t, knee: (a.grade.knee ?? 0) + ((b.grade.knee ?? 0) - (a.grade.knee ?? 0)) * t },
    lamps: a.lamps + (b.lamps - a.lamps) * t, stars: a.stars + (b.stars - a.stars) * t, disc: a.disc + (b.disc - a.disc) * t,
    tint: (a.tint ?? 0.4) + ((b.tint ?? 0.4) - (a.tint ?? 0.4)) * t,
    cloudForm: (a.cloudForm ?? 0) + ((b.cloudForm ?? 0) - (a.cloudForm ?? 0)) * t,
    sunHaze: (a.sunHaze ?? 0) + ((b.sunHaze ?? 0) - (a.sunHaze ?? 0)) * t,
  };
}

/** The direction towards a light (x east, y up, z south); `disc`: towards its disc in the sky. */
export function lightDirection(l: Light, disc = false): [number, number, number] {
  const az = (l.sun.azimuthDeg * Math.PI) / 180, el = ((disc ? l.sun.discDeg : l.sun.elevationDeg) * Math.PI) / 180;
  return [Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)];
}
