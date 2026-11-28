/** Local-only frame timing. Nothing is sent anywhere. */
export function createTelemetry(report: (text: string) => void) {
  const samples: number[] = [];
  let elapsed = 0;
  return {
    frame(ms: number) {
      samples.push(ms);
      elapsed += ms;
      if (elapsed < 1000) return;
      const sorted = [...samples].sort((a, b) => a - b);
      const p95 = sorted[Math.floor((sorted.length - 1) * 0.95)]!;
      report(`${Math.round((samples.length * 1000) / elapsed)} FPS · p95 ${p95.toFixed(1)} ms`);
      samples.length = 0;
      elapsed = 0;
    },
  };
}
