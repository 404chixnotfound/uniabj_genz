/** Smooth rendering of other players from timestamped snapshots. No extrapolation. */
export interface TrackSample {
  t: number;
  x: number;
  y: number;
  z: number;
  facing: number;
}

const lerp = (a: number, b: number, k: number) => a + (b - a) * k;

function lerpAngle(a: number, b: number, k: number): number {
  const turn = 2 * Math.PI;
  const delta = ((((b - a + Math.PI) % turn) + turn) % turn) - Math.PI;
  return a + delta * k;
}

/** Samples must be sorted by time. Before the first or after the last sample, that sample is held. */
export function sampleTrack(samples: readonly TrackSample[], t: number): TrackSample | null {
  const first = samples[0];
  const last = samples[samples.length - 1];
  if (!first || !last) return null;
  if (t <= first.t) return first;
  if (t >= last.t) return last;
  for (let i = 1; i < samples.length; i++) {
    const b = samples[i]!;
    if (b.t < t) continue;
    const a = samples[i - 1]!;
    const span = b.t - a.t;
    const k = span > 0 ? (t - a.t) / span : 1;
    return { t, x: lerp(a.x, b.x, k), y: lerp(a.y, b.y, k), z: lerp(a.z, b.z, k), facing: lerpAngle(a.facing, b.facing, k) };
  }
  return last;
}
