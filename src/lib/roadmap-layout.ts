/**
 * Aşama 8: roadmap panosu yerleşimi için saf fonksiyonlar (veritabanı ya da Next.js bağımlılığı yok).
 * Satır = `position` (0 tabanlı), kol = `lane` (0 = ana kol).
 */

export type LayoutStep = { id: string; position: number; lane: number };

/**
 * Kartın ön koşul kartı:
 * 1. Aynı kolda üstündeki (row < r) en büyük satırlı kart.
 * 2. Yoksa ve kol > 0 ise ana kolda (lane 0) row < r olan en büyük satırlı kart (dallanma noktası).
 * 3. Yoksa null.
 */
export function prerequisiteStepId(steps: readonly LayoutStep[], step: LayoutStep): string | null {
  const best = (lane: number) => {
    let found: LayoutStep | null = null;
    for (const s of steps) {
      if (s.id === step.id || s.lane !== lane || s.position >= step.position) continue;
      if (!found || s.position > found.position) found = s;
    }
    return found;
  };
  const same = best(step.lane);
  if (same) return same.id;
  if (step.lane > 0) return best(0)?.id ?? null;
  return null;
}

/** Boş satır ve boş kol bırakmaz: satırlar 0..n-1, kollar 0..k-1 (göreli sıra korunur). */
export function normalize<T extends LayoutStep>(steps: readonly T[]): T[] {
  const rows = [...new Set(steps.map((s) => s.position))].sort((a, b) => a - b);
  const lanes = [...new Set(steps.map((s) => s.lane))].sort((a, b) => a - b);
  const rowOf = new Map(rows.map((r, i) => [r, i]));
  const laneOf = new Map(lanes.map((l, i) => [l, i]));
  return steps.map((s) => ({ ...s, position: rowOf.get(s.position) ?? 0, lane: laneOf.get(s.lane) ?? 0 }));
}

/** Mevcut kol sayısı (yoğun varsayılır). */
export const laneCount = (steps: readonly LayoutStep[]) =>
  steps.length === 0 ? 0 : Math.max(...steps.map((s) => s.lane)) + 1;

/**
 * Kartı (row, lane) hücresine taşır. Hedef hücre doluysa o koldaki `>= row` kartlar bir aşağı kayar.
 * `lane` en fazla mevcut kol sayısıdır (yeni kol açar). Sonuç normalize edilir.
 */
export function moveInLayout<T extends LayoutStep>(
  steps: readonly T[],
  stepId: string,
  row: number,
  lane: number,
): T[] {
  const moving = steps.find((s) => s.id === stepId);
  if (!moving) return [...steps];
  const targetLane = Math.max(0, Math.min(lane, laneCount(steps)));
  const targetRow = Math.max(0, row);
  const others = steps.filter((s) => s.id !== stepId);
  const occupied = others.some((s) => s.lane === targetLane && s.position === targetRow);
  const shifted = others.map((s) =>
    occupied && s.lane === targetLane && s.position >= targetRow ? { ...s, position: s.position + 1 } : s,
  );
  return normalize([...shifted, { ...moving, position: targetRow, lane: targetLane }]);
}

/** Yeni kartın yeri: kolun en altı (kol yoksa yeni kol, satır 0). */
export function appendCell(steps: readonly LayoutStep[], lane: number): { position: number; lane: number } {
  const target = Math.max(0, Math.min(lane, laneCount(steps)));
  const inLane = steps.filter((s) => s.lane === target);
  return { lane: target, position: inLane.length === 0 ? 0 : Math.max(...inLane.map((s) => s.position)) + 1 };
}

/** Kart sırası: önce satır, sonra kol. */
export const compareCells = (a: LayoutStep, b: LayoutStep) => a.position - b.position || a.lane - b.lane;
