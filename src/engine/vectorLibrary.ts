import { VectorPresetId } from '../types/studio';

export interface VectorPreset {
  id: VectorPresetId;
  label: string;
  /** Paths drawn inside a 0..200 x 0..200 coordinate box */
  paths: { d: string; ink?: 'primary' | 'accent' | 'crimson' }[];
}

export const VECTOR_PRESETS: Record<VectorPresetId, VectorPreset> = {
  parliament: {
    id: 'parliament',
    label: 'Parliament / Legislature',
    paths: [
      { d: 'M 30 165 L 170 165', ink: 'primary' },
      { d: 'M 40 165 L 40 95 L 160 95 L 160 165', ink: 'primary' },
      { d: 'M 55 95 C 55 52, 145 52, 145 95', ink: 'accent' },
      { d: 'M 100 58 L 100 32', ink: 'crimson' },
      { d: 'M 100 32 L 122 39 L 100 46', ink: 'crimson' },
      { d: 'M 62 165 L 62 110 M 87 165 L 87 110 M 113 165 L 113 110 M 138 165 L 138 110', ink: 'primary' },
      { d: 'M 25 178 L 175 178', ink: 'accent' },
    ],
  },
  scales: {
    id: 'scales',
    label: 'Justice & Constitution',
    paths: [
      { d: 'M 100 32 L 100 165', ink: 'primary' },
      { d: 'M 62 165 L 138 165', ink: 'primary' },
      { d: 'M 42 58 L 158 58', ink: 'accent' },
      { d: 'M 45 58 L 28 106 L 62 106 Z', ink: 'primary' },
      { d: 'M 25 106 Q 45 124 65 106', ink: 'crimson' },
      { d: 'M 155 58 L 138 106 L 172 106 Z', ink: 'primary' },
      { d: 'M 135 106 Q 155 124 175 106', ink: 'crimson' },
      { d: 'M 94 32 A 6 6 0 1 0 106 32 A 6 6 0 1 0 94 32', ink: 'crimson' },
    ],
  },
  ballot: {
    id: 'ballot',
    label: 'Election & Voting',
    paths: [
      { d: 'M 42 86 L 158 86 L 166 168 L 34 168 Z', ink: 'primary' },
      { d: 'M 72 98 L 128 98', ink: 'accent' },
      { d: 'M 78 98 L 78 44 L 122 44 L 122 98', ink: 'accent' },
      { d: 'M 90 68 L 98 76 L 114 58', ink: 'crimson' },
      { d: 'M 55 128 L 145 128 M 55 144 L 118 144', ink: 'primary' },
    ],
  },
  map_pin: {
    id: 'map_pin',
    label: 'Geopolitics & Territory',
    paths: [
      { d: 'M 28 150 L 72 130 L 128 152 L 172 132 L 172 172 L 128 186 L 72 166 L 28 182 Z', ink: 'primary' },
      { d: 'M 100 32 C 74 32, 62 52, 62 72 C 62 102, 100 134, 100 134 C 100 134, 138 102, 138 72 C 138 52, 126 32, 100 32 Z', ink: 'accent' },
      { d: 'M 88 72 A 12 12 0 1 0 112 72 A 12 12 0 1 0 88 72', ink: 'crimson' },
    ],
  },
  atom: {
    id: 'atom',
    label: 'Physics & Atomic Structure',
    paths: [
      { d: 'M 32 100 A 68 26 0 1 0 168 100 A 68 26 0 1 0 32 100', ink: 'primary' },
      { d: 'M 66 41 A 68 26 60 1 0 134 159 A 68 26 60 1 0 66 41', ink: 'accent' },
      { d: 'M 134 41 A 68 26 -60 1 0 66 159 A 68 26 -60 1 0 134 41', ink: 'accent' },
      { d: 'M 91 100 A 9 9 0 1 0 109 100 A 9 9 0 1 0 91 100', ink: 'crimson' },
    ],
  },
  prism_ray: {
    id: 'prism_ray',
    label: 'Optics & Light Ray',
    paths: [
      { d: 'M 100 42 L 46 152 L 154 152 Z', ink: 'primary' },
      { d: 'M 18 112 L 73 97', ink: 'crimson' },
      { d: 'M 73 97 L 126 92', ink: 'accent' },
      { d: 'M 126 92 L 182 76', ink: 'crimson' },
      { d: 'M 126 92 L 184 98', ink: 'accent' },
      { d: 'M 126 92 L 180 120', ink: 'primary' },
      { d: 'M 40 168 L 160 168', ink: 'primary' },
    ],
  },
  brain: {
    id: 'brain',
    label: 'Psychology & Memory',
    paths: [
      { d: 'M 100 44 C 66 44, 44 68, 44 96 C 44 126, 66 144, 96 144 L 96 44', ink: 'primary' },
      { d: 'M 100 44 C 134 44, 156 68, 156 96 C 156 126, 134 144, 104 144 L 104 44', ink: 'accent' },
      { d: 'M 64 78 Q 80 68 88 86 M 60 108 Q 78 100 88 118', ink: 'crimson' },
      { d: 'M 136 78 Q 120 68 112 86 M 140 108 Q 122 100 112 118', ink: 'crimson' },
      { d: 'M 94 144 L 94 170 L 106 170 L 106 144', ink: 'primary' },
    ],
  },
  chart_trend: {
    id: 'chart_trend',
    label: 'Economy & Growth Curve',
    paths: [
      { d: 'M 34 36 L 34 164 L 170 164', ink: 'primary' },
      { d: 'M 46 142 L 76 116 L 108 128 L 154 58', ink: 'crimson' },
      { d: 'M 138 58 L 154 58 L 154 74', ink: 'crimson' },
      { d: 'M 52 164 L 52 148 M 82 164 L 82 132 M 112 164 L 112 138 M 142 164 L 142 88', ink: 'accent' },
    ],
  },
  book: {
    id: 'book',
    label: 'Constitution & Textbook',
    paths: [
      { d: 'M 100 54 C 78 44, 48 44, 30 54 L 30 154 C 48 144, 78 144, 100 156', ink: 'primary' },
      { d: 'M 100 54 C 122 44, 152 44, 170 54 L 170 154 C 152 144, 122 144, 100 156', ink: 'primary' },
      { d: 'M 100 54 L 100 156', ink: 'accent' },
      { d: 'M 46 78 L 84 74 M 46 98 L 84 94 M 46 118 L 76 115', ink: 'accent' },
      { d: 'M 116 74 L 154 78 M 116 94 L 154 98 M 116 115 L 146 118', ink: 'crimson' },
    ],
  },
  globe: {
    id: 'globe',
    label: 'Global & Environment',
    paths: [
      { d: 'M 36 100 A 64 64 0 1 0 164 100 A 64 64 0 1 0 36 100', ink: 'primary' },
      { d: 'M 68 100 A 32 64 0 1 0 132 100 A 32 64 0 1 0 68 100', ink: 'accent' },
      { d: 'M 38 100 L 162 100', ink: 'accent' },
      { d: 'M 48 70 Q 100 84 152 70', ink: 'primary' },
      { d: 'M 48 130 Q 100 116 152 130', ink: 'primary' },
      { d: 'M 100 36 L 100 164', ink: 'crimson' },
    ],
  },
  megaphone: {
    id: 'megaphone',
    label: 'Public Opinion & Media',
    paths: [
      { d: 'M 36 96 L 78 96 L 138 56 L 138 144 L 78 108 L 36 108 Z', ink: 'primary' },
      { d: 'M 66 108 L 76 152 L 94 152 L 82 108', ink: 'accent' },
      { d: 'M 152 78 Q 168 100 152 122', ink: 'crimson' },
      { d: 'M 164 64 Q 186 100 164 136', ink: 'crimson' },
    ],
  },
  shield: {
    id: 'shield',
    label: 'Policy & Protection',
    paths: [
      { d: 'M 100 32 L 158 54 L 154 110 C 150 144, 124 166, 100 176 C 76 166, 50 144, 46 110 L 42 54 Z', ink: 'primary' },
      { d: 'M 76 104 L 94 122 L 128 82', ink: 'crimson' },
      { d: 'M 100 48 L 142 64 L 139 108 C 136 134, 118 150, 100 158', ink: 'accent' },
    ],
  },
};

export interface SampledStroke {
  points: { x: number; y: number }[];
  ink: 'primary' | 'accent' | 'crimson';
}

const strokeCache = new Map<string, SampledStroke[]>();

/**
 * Samples SVG path strings into polyline point arrays inside a 200x200 coordinate box
 * so HTML5 Canvas can animate true stroke-by-stroke drawing and move a pen tip along exact points.
 */
export function getSampledStrokes(
  presetId: VectorPresetId = 'scales',
  customSvgPaths?: string[]
): SampledStroke[] {
  const cacheKey =
    customSvgPaths && customSvgPaths.length > 0
      ? `custom:${customSvgPaths.join('|')}`
      : `preset:${presetId}`;

  const cached = strokeCache.get(cacheKey);
  if (cached) return cached;

  const rawPaths: { d: string; ink: 'primary' | 'accent' | 'crimson' }[] =
    customSvgPaths && customSvgPaths.length > 0
      ? customSvgPaths
          .filter((d) => typeof d === 'string' && d.trim().length > 2)
          .slice(0, 8)
          .map((d, i) => ({
            d,
            ink: i % 3 === 1 ? 'accent' : i % 3 === 2 ? 'crimson' : 'primary',
          }))
      : (VECTOR_PRESETS[presetId] || VECTOR_PRESETS.scales).paths.map((p) => ({
          d: p.d,
          ink: p.ink || 'primary',
        }));

  // Fallback to preset if custom paths failed
  const activePaths =
    rawPaths.length > 0
      ? rawPaths
      : VECTOR_PRESETS.scales.paths.map((p) => ({ d: p.d, ink: p.ink || 'primary' }));

  const sampled: SampledStroke[] = [];

  if (typeof document !== 'undefined') {
    const svgNS = 'http://www.w3.org/2000/svg';
    const pathEl = document.createElementNS(svgNS, 'path');

    for (const item of activePaths) {
      try {
        pathEl.setAttribute('d', item.d);
        const totalLen = pathEl.getTotalLength();
        if (!Number.isFinite(totalLen) || totalLen <= 0) continue;
        const steps = Math.max(18, Math.min(80, Math.round(totalLen / 4)));
        const pts: { x: number; y: number }[] = [];
        for (let i = 0; i <= steps; i++) {
          const pt = pathEl.getPointAtLength((i / steps) * totalLen);
          pts.push({
            x: Math.max(0, Math.min(200, pt.x)),
            y: Math.max(0, Math.min(200, pt.y)),
          });
        }
        sampled.push({ points: pts, ink: item.ink });
      } catch {
        // Ignore malformed custom SVG path gracefully
      }
    }
  }

  if (sampled.length === 0 && customSvgPaths && customSvgPaths.length > 0) {
    // Fallback cleanly to the curated preset if LLM emitted unparseable SVG paths
    return getSampledStrokes(presetId, undefined);
  }

  strokeCache.set(cacheKey, sampled);
  return sampled;
}
