export interface Src { ref: string; q?: string; what?: string; role?: string }

export interface Card {
  id: string;
  name: string;
  type?: string;
  x: number;
  y: number;
  where: string[];
  built: boolean;
  desc?: string;
  scopes?: string[];
  tree?: { continent?: string; area?: string; country?: string; region?: string };
  near?: string;
  in_town?: string;
  no_pin?: boolean;
  aka?: string[];
  pos_conf?: string;
  pos_why?: string;
  note?: string;
  radius?: number;
  kit?: string;
  size?: string;
  node?: boolean;
  lift?: number;
  town?: {
    kit?: string;
    kit_label?: string;
    look?: string | null;
    conf?: string;
    why?: string;
    overrides?: string[];
    src?: Src[];
    look_src?: Src[];
    kit_look_src?: Src[];
    landmarks?: { label?: string; conf?: string }[];
  };
  src?: Src[];
}

export type PlaceTab = 'places' | 'towns' | 'sites' | 'lands';
export type CardCategory = 'settlement' | 'site' | 'land' | 'hidden';

const AREA_TYPES = new Set([
  'continent', 'country', 'region', 'sea', 'forest', 'mountains',
  'ravine', 'hill', 'lake', 'river', 'island', 'pass', 'road',
]);

const SETTLEMENT_TYPES = new Set(['city', 'town', 'village', 'port']);

export function isAreaType(type?: string): boolean {
  return AREA_TYPES.has(type ?? '');
}

export function isRoadFillerNode(c: Pick<Card, 'id' | 'node'>): boolean {
  return Boolean(c.node && /^demon-road-city-([2-9]|1[0-3])$/.test(c.id));
}

export function cardCategory(c: Pick<Card, 'id' | 'type' | 'node' | 'town'> & { built?: boolean }): CardCategory {
  if (isRoadFillerNode(c)) return 'hidden';
  if (isAreaType(c.type)) return c.built ? 'site' : 'land';
  const t = c.type ?? '';
  const kl = c.town?.kit_label ?? '';
  if (SETTLEMENT_TYPES.has(t) || (/city|town|village|port/i.test(kl) && !/abandoned/i.test(kl))) {
    return 'settlement';
  }
  return 'site';
}

export function akaShown(c: Pick<Card, 'name' | 'aka'>): string[] {
  const norm = (t: string) => t.toLowerCase().replace(/[’']/g, '').replace(/s\b/g, '');
  const n = norm(c.name);
  return (c.aka ?? []).filter(a => {
    const k = norm(a);
    return !k.includes(n) && !n.includes(k);
  }).slice(0, 2);
}

export function inSpoilerScope(c: Pick<Card, 'scopes'>, scope: string | null): boolean {
  if (!scope) return true;
  return (c.scopes ?? []).includes(scope);
}

export function matchesCardFilter(
  c: Card,
  opts: { tab: PlaceTab; scope: string | null; query: string },
): boolean {
  const cat = cardCategory(c);
  if (cat === 'hidden') return false;
  if (!inSpoilerScope(c, opts.scope)) return false;
  const q = opts.query.trim().toLowerCase();
  if (q) {
    const hay = [
      c.name,
      ...c.where,
      ...(c.aka ?? []),
      c.in_town ?? '',
      c.near ?? '',
      c.type ?? '',
      c.town?.kit_label ?? '',
    ].join(' ').toLowerCase();
    return hay.includes(q);
  }
  if (opts.tab === 'places') return cat === 'settlement' || cat === 'site';
  if (opts.tab === 'towns') return cat === 'settlement';
  if (opts.tab === 'sites') return cat === 'site';
  return cat === 'land';
}

export function formatConfidence(conf?: string): string {
  if (conf === 'CANON') return 'Official map & text';
  if (conf === 'CALCULATED') return 'Calculated from travel times';
  if (conf === 'ESTIMATED') return 'Estimated from story clues';
  return 'Atlas estimate';
}

export function cleanLandmarkLabel(label?: string): string {
  const s = (label ?? '').trim();
  if (!s) return '';
  return s[0].toUpperCase() + s.slice(1);
}

export function formatTypeLabel(raw?: string): string {
  const s = (raw ?? '').trim().replace(/-/g, ' ');
  if (!s) return '';
  return s[0].toUpperCase() + s.slice(1);
}

export function targetViewParams(c: Pick<Card, 'type' | 'radius' | 'lift' | 'built'>): { dist: number; pitch: number } {
  const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
  if (c.built) {
    return {
      dist: clamp((c.radius ?? 0.01) * (c.lift ? 7 : 5.5), 0.012, 2),
      pitch: c.lift ? 12 : 26,
    };
  }
  switch (c.type) {
    case 'continent':
    case 'sea':
      return { dist: 7.5, pitch: 62 };
    case 'country':
      return { dist: 3.1, pitch: 48 };
    case 'region':
      return { dist: 2.3, pitch: 44 };
    case 'mountains':
    case 'forest':
    case 'river':
    case 'road':
      return { dist: 1.45, pitch: 38 };
    case 'lake':
    case 'island':
    case 'pass':
    case 'ravine':
    case 'hill':
      return { dist: 0.48, pitch: 32 };
    default:
      return { dist: 0.14, pitch: 28 };
  }
}
