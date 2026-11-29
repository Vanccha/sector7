import { describe, expect, it } from "vitest";
import {
  appendCell,
  laneCount,
  moveInLayout,
  normalize,
  prerequisiteStepId,
  type LayoutStep,
} from "../../src/lib/roadmap-layout";

const s = (id: string, position: number, lane = 0): LayoutStep => ({ id, position, lane });
const cell = (steps: LayoutStep[], id: string) => {
  const x = steps.find((v) => v.id === id)!;
  return [x.position, x.lane];
};
const order = (steps: LayoutStep[], lane = 0) =>
  steps
    .filter((v) => v.lane === lane)
    .sort((a, b) => a.position - b.position)
    .map((v) => v.id);

describe("prerequisiteStepId", () => {
  it("ilk kartın ön koşulu yok", () => {
    const steps = [s("A", 0), s("B", 1)];
    expect(prerequisiteStepId(steps, steps[0]!)).toBeNull();
  });

  it("aynı koldaki hemen üstteki kart (boşluk olsa da en yakın üst)", () => {
    const steps = [s("A", 0), s("B", 1), s("C", 3)];
    expect(prerequisiteStepId(steps, steps[1]!)).toBe("A");
    expect(prerequisiteStepId(steps, steps[2]!)).toBe("B");
  });

  it("paralel kolun ilk kartı ana koldaki dallanma noktasına bağlanır (row < r, en büyük satır)", () => {
    const steps = [s("A", 0), s("B", 1), s("C", 2), s("P", 2, 1)];
    expect(prerequisiteStepId(steps, steps[3]!)).toBe("B");
  });

  it("paralel kolun ikinci kartı kendi kolundaki üst karta bağlanır, ana kola değil", () => {
    const steps = [s("A", 0), s("B", 1), s("P", 1, 1), s("Q", 2, 1)];
    expect(prerequisiteStepId(steps, steps[3]!)).toBe("P");
    expect(prerequisiteStepId(steps, steps[2]!)).toBe("A");
  });

  it("ana kolda üstte kart yoksa paralel kol ilk kartı da ön koşulsuz", () => {
    const steps = [s("A", 1), s("P", 0, 1)];
    expect(prerequisiteStepId(steps, steps[1]!)).toBeNull();
  });

  it("aynı satırdaki başka koldaki kart ön koşul olmaz", () => {
    const steps = [s("A", 0), s("B", 1), s("P", 1, 1)];
    expect(prerequisiteStepId(steps, steps[1]!)).toBe("A");
    expect(prerequisiteStepId(steps, steps[2]!)).toBe("A");
  });

  it("üçüncü kolun ilk kartı ana kola bağlanır (ikinci kola değil)", () => {
    const steps = [s("A", 0), s("P", 1, 1), s("R", 2, 2)];
    expect(prerequisiteStepId(steps, steps[2]!)).toBe("A");
  });
});

describe("normalize", () => {
  it("boş satırları sıkıştırır, göreli sırayı korur", () => {
    const out = normalize([s("A", 0), s("B", 3), s("C", 7)]);
    expect(out.map((v) => v.position)).toEqual([0, 1, 2]);
  });

  it("boş kolları sıkıştırır", () => {
    const out = normalize([s("A", 0, 0), s("B", 0, 2), s("C", 1, 5)]);
    expect(out.map((v) => v.lane)).toEqual([0, 1, 2]);
    expect(laneCount(out)).toBe(3);
  });

  it("boş girdi boş döner; laneCount 0", () => {
    expect(normalize([])).toEqual([]);
    expect(laneCount([])).toBe(0);
  });

  it("zaten yoğun düzen değişmez", () => {
    const steps = [s("A", 0), s("B", 1), s("P", 1, 1)];
    expect(normalize(steps)).toEqual(steps);
  });
});

describe("moveInLayout", () => {
  it("A0,B1,C2: A satır 2'ye -> B,A,C (hedef doluysa o koldaki >= row aşağı kayar, sonra normalize)", () => {
    const out = moveInLayout([s("A", 0), s("B", 1), s("C", 2)], "A", 2, 0);
    expect(order(out)).toEqual(["B", "A", "C"]);
    expect(out.map((v) => v.position).sort()).toEqual([0, 1, 2]);
  });

  it("C'yi başa taşımak: C,A,B", () => {
    const out = moveInLayout([s("A", 0), s("B", 1), s("C", 2)], "C", 0, 0);
    expect(order(out)).toEqual(["C", "A", "B"]);
  });

  it("kola taşıma: A0,B1,C2; C -> (1, kol 1) mevcut kol sayısı 1 olduğundan yeni kol açar", () => {
    const out = moveInLayout([s("A", 0), s("B", 1), s("C", 2)], "C", 1, 1);
    expect(cell(out, "C")).toEqual([1, 1]);
    expect(order(out, 0)).toEqual(["A", "B"]);
    expect(laneCount(out)).toBe(2);
  });

  it("var olan kola taşıma: hedef hücre doluysa o koldaki kartlar kayar, diğer kol etkilenmez", () => {
    const steps = [s("A", 0), s("B", 1), s("P", 1, 1), s("Q", 2, 1)];
    const out = moveInLayout(steps, "A", 1, 1);
    expect(order(out, 1)).toEqual(["A", "P", "Q"]);
    expect(order(out, 0)).toEqual(["B"]);
    // normalize sonrası ana kolda boş satır yok
    expect(new Set(out.map((v) => v.position)).size).toBe(Math.max(...out.map((v) => v.position)) + 1);
  });

  it("lane mevcut kol sayısından büyükse yeni kol (sayı + 1 değil, en fazla sayı)", () => {
    const out = moveInLayout([s("A", 0), s("B", 1)], "B", 1, 9);
    expect(cell(out, "B")[1]).toBe(1);
    expect(laneCount(out)).toBe(2);
  });

  it("tek kartlı kolun kartı taşınınca boş kol kalmaz", () => {
    const steps = [s("A", 0), s("B", 1), s("P", 1, 1)];
    const out = moveInLayout(steps, "P", 2, 0);
    expect(laneCount(out)).toBe(1);
    expect(order(out)).toEqual(["A", "B", "P"]);
  });

  it("boş hedef hücreye taşıma kimseyi kaydırmaz (yalnız normalize)", () => {
    const steps = [s("A", 0), s("B", 1), s("P", 0, 1)];
    const out = moveInLayout(steps, "B", 1, 1);
    expect(order(out, 1)).toEqual(["P", "B"]);
    expect(order(out, 0)).toEqual(["A"]);
  });

  it("kart sayısı değişmez, id'ler korunur; olmayan id girdiyi değiştirmez", () => {
    const steps = [s("A", 0), s("B", 1)];
    expect(moveInLayout(steps, "yok", 0, 0)).toEqual(steps);
    expect(moveInLayout(steps, "A", 1, 0).map((v) => v.id).sort()).toEqual(["A", "B"]);
  });

  it("negatif satır 0'a sıkıştırılır; girdi dizisi değiştirilmez", () => {
    const steps = [s("A", 0), s("B", 1)];
    const copy = JSON.parse(JSON.stringify(steps));
    const out = moveInLayout(steps, "B", -5, 0);
    expect(order(out)).toEqual(["B", "A"]);
    expect(steps).toEqual(copy);
  });
});

describe("appendCell", () => {
  it("kolun en altına", () => {
    expect(appendCell([s("A", 0), s("B", 1)], 0)).toEqual({ lane: 0, position: 2 });
  });
  it("kol yoksa yeni kol, satır 0", () => {
    expect(appendCell([s("A", 0), s("B", 1)], 1)).toEqual({ lane: 1, position: 0 });
    expect(appendCell([s("A", 0)], 7)).toEqual({ lane: 1, position: 0 });
  });
  it("boş panoda 0,0", () => {
    expect(appendCell([], 0)).toEqual({ lane: 0, position: 0 });
  });
});
