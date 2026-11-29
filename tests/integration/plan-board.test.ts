/** Aşama 8: plan panosu (satır/kol/kopya), onayda ticket eşitleme, iptal, kopya kuralları. */
import { and, eq, ne } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { roadmapSteps, ticketDependencies, tickets } from "../../src/db/schema";
import {
  addStep,
  approveRoadmap,
  deleteStep,
  getAreaPlan,
  moveStep,
  setStepCopies,
  submitRoadmap,
  updateStep,
} from "../../src/server/plan";
import { requestTicket } from "../../src/server/pool";
import { beginSprintClose, decideSprintEnd } from "../../src/server/sprint-end";
import {
  cancelTicket,
  createTicketsFromSteps,
  pauseTicket,
  publishTickets,
} from "../../src/server/tickets";
import { db, resetDb } from "../helpers/db";
import { H, at, makeMember, setupCycle, T0, ticketById, type Cycle } from "../helpers/cycle";
import { expectCode } from "../helpers/errors";
import { auditRows, getRoadmap, getTicket, makeTicketRow, setupBoard, type BoardCell } from "../helpers/plan";

beforeEach(resetDb);

const edges = () => db.select().from(ticketDependencies);
const edgePairs = async () => (await edges()).map((e) => `${e.ticketId}>${e.dependsOnId}`).sort();
const live = (stepId: string) =>
  db
    .select()
    .from(tickets)
    .where(and(eq(tickets.roadmapStepId, stepId), ne(tickets.status, "cancelled")))
    .orderBy(tickets.createdAt, tickets.id);
const allOf = (stepId: string) => db.select().from(tickets).where(eq(tickets.roadmapStepId, stepId));
const stepRow = async (id: string) => (await db.select().from(roadmapSteps).where(eq(roadmapSteps.id, id)))[0]!;

/** Alan A'da onay bekleyen pano; isteğe bağlı hemen onaylanır. */
async function board(cells: BoardCell[], opts: { approve?: boolean } = {}) {
  const c = await setupCycle();
  const rm = await setupBoard({ areaId: c.areaA.id, sprintId: c.sprint.id, cells });
  if (opts.approve !== false) await approveRoadmap(db, c.admin, { roadmapId: rm.roadmap.id });
  return { c, ...rm };
}

const planOf = (c: Cycle) => getAreaPlan(db, c.mgrA, { areaId: c.areaA.id, sprintId: c.sprint.id });

describe("onay: kopya sayısı kadar ticket havuza girer", () => {
  it("her kart copies kadar havuz ticket'ı alır; alan/sprint/kart doğru; başlık ek alır; denetim auto", async () => {
    const { c, roadmap, steps } = await board([
      { title: "Tek", row: 0 },
      { title: "İkili", row: 1, copies: 2 },
      { title: "Üçlü", row: 2, copies: 3 },
    ]);
    expect((await getRoadmap(roadmap.id)).status).toBe("approved");
    const [a, b, d] = await Promise.all(steps.map((s) => live(s.id)));
    expect([a!.length, b!.length, d!.length]).toEqual([1, 2, 3]);
    for (const t of [...a!, ...b!, ...d!]) {
      expect(t).toMatchObject({ status: "available", areaId: c.areaA.id, sprintId: c.sprint.id });
    }
    expect(a![0]!.title).toBe("Tek");
    expect(b!.map((t) => t.title).sort()).toEqual(["İkili (1/2)", "İkili (2/2)"]);
    expect(d!.map((t) => t.title).sort()).toEqual(["Üçlü (1/3)", "Üçlü (2/3)", "Üçlü (3/3)"]);
    expect(a![0]!.description).toBe("Tek açıklaması");
    expect(await auditRows("roadmap.approve", roadmap.id)).toHaveLength(1);
    const created = await auditRows("ticket.create");
    expect(created).toHaveLength(6);
    for (const r of created) expect((r.data as { auto?: boolean }).auto).toBe(true);
  });

  it("ana yönetici dışında onaylanamaz; ticket açılmaz", async () => {
    const c = await setupCycle();
    const rm = await setupBoard({ areaId: c.areaA.id, sprintId: c.sprint.id, cells: [{ title: "A", row: 0 }] });
    await expectCode(approveRoadmap(db, c.mgrA, { roadmapId: rm.roadmap.id }), "FORBIDDEN");
    expect(await db.select().from(tickets)).toHaveLength(0);
  });

  it("geri gönderilen roadmap'te ticket açılmaz", async () => {
    const c = await setupCycle();
    const rm = await setupBoard({ areaId: c.areaA.id, sprintId: c.sprint.id, cells: [{ title: "A", row: 0 }] });
    const { returnRoadmap } = await import("../../src/server/plan");
    await returnRoadmap(db, c.admin, { roadmapId: rm.roadmap.id, note: "Eksik var" });
    expect(await db.select().from(tickets)).toHaveLength(0);
  });

  it("eşzamanlı çift onay: tek onay geçer, ticket çoğalmaz", async () => {
    const c = await setupCycle();
    const rm = await setupBoard({
      areaId: c.areaA.id,
      sprintId: c.sprint.id,
      cells: [{ title: "A", row: 0, copies: 2 }],
    });
    const res = await Promise.allSettled([
      approveRoadmap(db, c.admin, { roadmapId: rm.roadmap.id }),
      approveRoadmap(db, c.admin, { roadmapId: rm.roadmap.id }),
    ]);
    expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await db.select().from(tickets)).toHaveLength(2);
  });
});

describe("onay: bağımlılıklar panodan", () => {
  it("aynı kol: üstteki kartın ticket'ı alttakinin ön koşulu", async () => {
    const { steps } = await board([
      { title: "A", row: 0 },
      { title: "B", row: 1 },
      { title: "C", row: 2 },
    ]);
    const [A, B, C] = await Promise.all(steps.map(async (s) => (await live(s.id))[0]!));
    expect(await edgePairs()).toEqual([`${B!.id}>${A!.id}`, `${C!.id}>${B!.id}`].sort());
    const aud = await auditRows("ticket.dependency_add");
    expect(aud).toHaveLength(2);
    for (const r of aud) expect((r.data as { auto?: boolean }).auto).toBe(true);
  });

  it("kopyalı ön koşul: alttaki kartın her ticket'ı, üstteki kartın TÜM kopyalarına bağlanır", async () => {
    const { steps } = await board([
      { title: "A", row: 0, copies: 2 },
      { title: "B", row: 1, copies: 2 },
    ]);
    const As = await live(steps[0]!.id);
    const Bs = await live(steps[1]!.id);
    const expected = Bs.flatMap((b) => As.map((a) => `${b.id}>${a.id}`)).sort();
    expect(expected).toHaveLength(4);
    expect(await edgePairs()).toEqual(expected);
  });

  it("paralel kol: ilk kart ana koldaki dallanma noktasına, sonraki kendi koluna bağlanır", async () => {
    const { steps } = await board([
      { title: "A", row: 0 },
      { title: "B", row: 1 },
      { title: "C", row: 2 },
      { title: "P", row: 2, lane: 1 },
      { title: "Q", row: 3, lane: 1 },
    ]);
    const [A, B, C, P, Q] = await Promise.all(steps.map(async (s) => (await live(s.id))[0]!));
    expect(await edgePairs()).toEqual(
      [`${B!.id}>${A!.id}`, `${C!.id}>${B!.id}`, `${P!.id}>${B!.id}`, `${Q!.id}>${P!.id}`].sort(),
    );
  });

  it("ilk kart ve ana kolda üstü olmayan paralel kol bağsızdır", async () => {
    const { steps } = await board([
      { title: "A", row: 1 },
      { title: "P", row: 0, lane: 1 },
    ]);
    expect(await edges()).toHaveLength(0);
    expect(steps).toHaveLength(2);
  });

  it("iptal edilmiş ticket'a bağ kurulmaz", async () => {
    const c = await setupCycle();
    const rm = await setupBoard({
      areaId: c.areaA.id,
      sprintId: c.sprint.id,
      cells: [
        { title: "A", row: 0 },
        { title: "B", row: 1 },
      ],
    });
    const dead = await makeTicketRow({
      areaId: c.areaA.id,
      sprintId: c.sprint.id,
      createdById: c.admin.id,
      roadmapStepId: rm.steps[0]!.id,
      status: "cancelled",
    });
    await approveRoadmap(db, c.admin, { roadmapId: rm.roadmap.id });
    expect((await edges()).some((e) => e.dependsOnId === dead.id)).toBe(false);
    const A = (await live(rm.steps[0]!.id))[0]!;
    expect(A.id).not.toBe(dead.id);
  });

  it("takeable/blockedCount: ön koşulun tüm kopyaları bitmeden sonraki açılmaz", async () => {
    const { c, steps } = await board([
      { title: "A", row: 0, copies: 2 },
      { title: "B", row: 1 },
    ]);
    const As = await live(steps[0]!.id);
    const B = (await live(steps[1]!.id))[0]!;
    const bOf = async () => (await planOf(c)).roadmap.steps[1]!.tickets[0]!;
    expect(await bOf()).toMatchObject({ takeable: false, blockedCount: 2 });
    await db.update(tickets).set({ status: "submitted" }).where(eq(tickets.id, As[0]!.id));
    expect(await bOf()).toMatchObject({ takeable: false, blockedCount: 1 });
    await db.update(tickets).set({ status: "evaluated" }).where(eq(tickets.id, As[1]!.id));
    expect(await bOf()).toMatchObject({ takeable: true, blockedCount: 0 });
  });
});

describe("onaylı roadmap: pano değişikliği ticket'lara hemen yansır", () => {
  /** Pano işlemi roadmap'i onaylı bırakır ve eşitleme aynı işlemde yapılmıştır; ayrıca onay gerekmez. */
  const reapprove = async (_c: Cycle, roadmapId: string) => {
    expect((await getRoadmap(roadmapId)).status).toBe("approved");
  };

  it("kopya artınca eksik kadar yeni taslak; mevcutlar korunur; ikinci eşitleme yeni şey üretmez", async () => {
    const { c, roadmap, steps } = await board([{ title: "A", row: 0 }]);
    const [first] = await live(steps[0]!.id);
    await setStepCopies(db, c.mgrA, { stepId: steps[0]!.id, copies: 3 });
    await reapprove(c, roadmap.id);
    const rows = await live(steps[0]!.id);
    expect(rows).toHaveLength(3);
    expect(rows.map((t) => t.id)).toContain(first!.id);
    expect(rows.map((t) => t.title).sort()).toEqual(["A (1/3)", "A (2/3)", "A (3/3)"]);
    const again = await db.transaction((tx) =>
      import("../../src/server/plan").then((m) => m.syncRoadmapTickets(tx, roadmap.id, c.admin.id)),
    );
    expect(again).toEqual({ created: 0, cancelled: 0 });
    expect(await live(steps[0]!.id)).toHaveLength(3);
  });

  it("kopya azalınca fazla ticket en yeniden başlayarak iptal edilir", async () => {
    const { c, roadmap, steps } = await board([{ title: "A", row: 0 }]);
    const ids: string[] = [(await live(steps[0]!.id))[0]!.id];
    for (const n of [2, 3]) {
      await setStepCopies(db, c.mgrA, { stepId: steps[0]!.id, copies: n });
      await reapprove(c, roadmap.id);
      const rows = await live(steps[0]!.id);
      ids.push(rows.find((t) => !ids.includes(t.id))!.id);
    }
    await setStepCopies(db, c.mgrA, { stepId: steps[0]!.id, copies: 2 });
    await reapprove(c, roadmap.id);
    expect((await ticketById(ids[2]!)).status).toBe("cancelled");
    expect((await ticketById(ids[1]!)).status).toBe("available");
    expect((await ticketById(ids[0]!)).status).toBe("available");
    await setStepCopies(db, c.mgrA, { stepId: steps[0]!.id, copies: 1 });
    await reapprove(c, roadmap.id);
    expect((await ticketById(ids[1]!)).status).toBe("cancelled");
    expect((await live(steps[0]!.id)).map((t) => t.id)).toEqual([ids[0]]);
    expect((await live(steps[0]!.id))[0]!.title).toBe("A");
  });

  it("alınmış (başlamış) fazla ticket iptal edilmez; kimse almamış olan iptal edilir", async () => {
    const { c, roadmap, steps } = await board([{ title: "A", row: 0, copies: 2 }]);
    const [t1, t2] = await live(steps[0]!.id);
    const worker = await makeMember(c.home.id);
    await db.update(tickets).set({ status: "taken", assigneeId: worker.id, takenAt: T0 }).where(eq(tickets.id, t1!.id));
    await setStepCopies(db, c.mgrA, { stepId: steps[0]!.id, copies: 1 });
    await reapprove(c, roadmap.id);
    expect((await ticketById(t1!.id)).status).toBe("taken");
    expect((await ticketById(t2!.id)).status).toBe("cancelled");
  });

  it("hepsi alınmışsa fazlalık iptal edilemez, kalır", async () => {
    const { c, roadmap, steps } = await board([{ title: "A", row: 0, copies: 2 }]);
    const rows = await live(steps[0]!.id);
    for (const t of rows) {
      const w = await makeMember(c.home.id);
      await db.update(tickets).set({ status: "taken", assigneeId: w.id }).where(eq(tickets.id, t.id));
    }
    await setStepCopies(db, c.mgrA, { stepId: steps[0]!.id, copies: 1 });
    await reapprove(c, roadmap.id);
    expect(await live(steps[0]!.id)).toHaveLength(2);
  });

  it("kart başlığı/açıklaması kimse almamış ticket'lara yansır; alınmış olana yansımaz", async () => {
    const { c, roadmap, steps } = await board([
      { title: "A", row: 0 },
      { title: "B", row: 1 },
    ]);
    const [tb] = await live(steps[1]!.id);
    const w = await makeMember(c.home.id);
    await db.update(tickets).set({ status: "taken", assigneeId: w.id }).where(eq(tickets.id, tb!.id));
    await updateStep(db, c.mgrA, { stepId: steps[0]!.id, title: "A yeni", description: "yeni açıklama" });
    await updateStep(db, c.mgrA, { stepId: steps[1]!.id, title: "B yeni", description: "b açıklama" });
    await reapprove(c, roadmap.id);
    const ta = (await live(steps[0]!.id))[0]!;
    expect(ta).toMatchObject({ title: "A yeni", description: "yeni açıklama" });
    expect(await getTicket(tb!.id)).toMatchObject({ title: "B", description: "B açıklaması" });
  });

  it("kart taşınınca kimse almamış ticket'ların bağları panoya göre yeniden kurulur", async () => {
    const { c, roadmap, steps } = await board([
      { title: "A", row: 0 },
      { title: "B", row: 1 },
      { title: "C", row: 2 },
    ]);
    const [A, B, C] = await Promise.all(steps.map(async (s) => (await live(s.id))[0]!));
    await moveStep(db, c.mgrA, { stepId: steps[2]!.id, row: 0, lane: 0 });
    await reapprove(c, roadmap.id);
    // Yeni sıra: C, A, B
    expect(await edgePairs()).toEqual([`${A!.id}>${C!.id}`, `${B!.id}>${A!.id}`].sort());
  });

  it("kimse almamış ticket'ın elle eklenmiş artık bağı yeniden eşitlemede silinir", async () => {
    const { c, roadmap, steps } = await board([
      { title: "A", row: 0 },
      { title: "B", row: 1 },
    ]);
    const A = (await live(steps[0]!.id))[0]!;
    const ext = await makeTicketRow({ areaId: c.areaB.id, sprintId: c.sprint.id, createdById: c.admin.id });
    await db.insert(ticketDependencies).values({ ticketId: A.id, dependsOnId: ext.id });
    await updateStep(db, c.mgrA, { stepId: steps[0]!.id, title: "A2" });
    await reapprove(c, roadmap.id);
    expect((await edges()).some((e) => e.ticketId === A.id && e.dependsOnId === ext.id)).toBe(false);
  });

  it("başlamış ticket'ın bağlarına dokunulmaz (elle eklenen kalır, elle silinen geri gelmez)", async () => {
    const { c, roadmap, steps } = await board([
      { title: "A", row: 0 },
      { title: "B", row: 1 },
      { title: "C", row: 2 },
    ]);
    const [A, B, C] = await Promise.all(steps.map(async (s) => (await live(s.id))[0]!));
    const w = await makeMember(c.home.id);
    const ext = await makeTicketRow({ areaId: c.areaB.id, sprintId: c.sprint.id, createdById: c.admin.id });
    // B başladı: panodan gelen B>A bağını elle sil, yerine dış bir bağ ekle.
    await db.update(tickets).set({ status: "taken", assigneeId: w.id }).where(eq(tickets.id, B!.id));
    await db.delete(ticketDependencies).where(eq(ticketDependencies.ticketId, B!.id));
    await db.insert(ticketDependencies).values({ ticketId: B!.id, dependsOnId: ext.id });
    await updateStep(db, c.mgrA, { stepId: steps[2]!.id, title: "C2" });
    await reapprove(c, roadmap.id);
    const bEdges = (await edges()).filter((e) => e.ticketId === B!.id).map((e) => e.dependsOnId);
    expect(bEdges).toEqual([ext.id]);
    expect((await edges()).some((e) => e.ticketId === C!.id && e.dependsOnId === B!.id)).toBe(true);
    expect((await ticketById(A!.id)).status).toBe("available");
  });

  it("yeni eklenen kart onayda ticket alır ve üstündekine bağlanır", async () => {
    const { c, roadmap, steps } = await board([{ title: "A", row: 0 }]);
    const { id: newStepId } = await addStep(db, c.mgrA, {
      areaId: c.areaA.id,
      sprintId: c.sprint.id,
      title: "Yeni",
    });
    await reapprove(c, roadmap.id);
    const A = (await live(steps[0]!.id))[0]!;
    const N = (await live(newStepId))[0]!;
    expect(N).toMatchObject({ status: "available", title: "Yeni" });
    expect(await edgePairs()).toEqual([`${N.id}>${A.id}`]);
  });
});

describe("pano işlemleri: onaylı roadmap onaylı kalır, ticket'lar hemen eşitlenir", () => {
  const cells: BoardCell[] = [
    { title: "A", row: 0 },
    { title: "B", row: 1 },
  ];

  it("addStep: onaylı kalır, yeni kart havuza ticket olarak girer ve üstündekine bağlanır; resubmit denetimi yok", async () => {
    const { c, roadmap, steps } = await board(cells);
    const { id } = await addStep(db, c.mgrA, { areaId: c.areaA.id, sprintId: c.sprint.id, title: "Yeni" });
    expect((await getRoadmap(roadmap.id)).status).toBe("approved");
    const B = (await live(steps[1]!.id))[0]!;
    const N = await live(id);
    expect(N).toHaveLength(1);
    expect(N[0]).toMatchObject({ status: "available", title: "Yeni" });
    expect(await edgePairs()).toContain(`${N[0]!.id}>${B.id}`);
    expect(await auditRows("roadmap.resubmit")).toHaveLength(0);
  });

  it("addStep paralel kolda: dallanma noktasına bağlanır", async () => {
    const { c, steps } = await board(cells);
    const { id } = await addStep(db, c.mgrA, { areaId: c.areaA.id, sprintId: c.sprint.id, title: "Yan", lane: 1 });
    const N = (await live(id))[0]!;
    expect(N.status).toBe("available");
    // Yeni kol satır 0'da; ana kolda üstü yok -> bağsız.
    expect((await edges()).some((e) => e.ticketId === N.id)).toBe(false);
    expect(steps).toHaveLength(2);
  });

  it("moveStep: onaylı kalır; kimse almamış ticket'ların bağları yeni dizilime göre kurulur", async () => {
    const { c, roadmap, steps } = await board(cells);
    const [A, B] = await Promise.all(steps.map(async (s) => (await live(s.id))[0]!));
    expect(await edgePairs()).toEqual([`${B!.id}>${A!.id}`]);
    await moveStep(db, c.mgrA, { stepId: steps[1]!.id, row: 0, lane: 0 });
    expect((await getRoadmap(roadmap.id)).status).toBe("approved");
    expect(await edgePairs()).toEqual([`${A!.id}>${B!.id}`]);
    expect(await auditRows("roadmap.resubmit")).toHaveLength(0);
  });

  it("setStepCopies: artışta yeni taslaklar, azalışta kimse almamış fazla iptal; onaylı kalır", async () => {
    const { c, roadmap, steps } = await board(cells);
    await setStepCopies(db, c.mgrA, { stepId: steps[0]!.id, copies: 3 });
    expect((await getRoadmap(roadmap.id)).status).toBe("approved");
    expect(await live(steps[0]!.id)).toHaveLength(3);
    await setStepCopies(db, c.mgrA, { stepId: steps[0]!.id, copies: 1 });
    expect((await getRoadmap(roadmap.id)).status).toBe("approved");
    expect(await live(steps[0]!.id)).toHaveLength(1);
    expect(await auditRows("roadmap.resubmit")).toHaveLength(0);
  });

  it("updateStep: başlık kimse almamış ticket'a hemen yansır; onaylı kalır", async () => {
    const { c, roadmap, steps } = await board(cells);
    await updateStep(db, c.mgrA, { stepId: steps[0]!.id, title: "A yeni" });
    expect((await getRoadmap(roadmap.id)).status).toBe("approved");
    expect((await live(steps[0]!.id))[0]!.title).toBe("A yeni");
  });

  it("deleteStep: onaylı kalır; kartın ticket'ı iptal olur, alttaki kartın bağı yeniden kurulur", async () => {
    const { c, roadmap, steps } = await board([...cells, { title: "C", row: 2 }]);
    const [A, B, C] = await Promise.all(steps.map(async (s) => (await live(s.id))[0]!));
    await deleteStep(db, c.mgrA, { stepId: steps[1]!.id });
    expect((await getRoadmap(roadmap.id)).status).toBe("approved");
    expect((await ticketById(B!.id)).status).toBe("cancelled");
    const cEdges = (await edges()).filter((e) => e.ticketId === C!.id).map((e) => e.dependsOnId);
    expect(cEdges).toEqual([A!.id]);
  });

  it("onaysız roadmap'te pano işlemi durumu değiştirmez ve ticket açmaz", async () => {
    const { c, roadmap, steps } = await board(cells, { approve: false });
    await moveStep(db, c.mgrA, { stepId: steps[1]!.id, row: 0, lane: 0 });
    await setStepCopies(db, c.mgrA, { stepId: steps[0]!.id, copies: 2 });
    await addStep(db, c.mgrA, { areaId: c.areaA.id, sprintId: c.sprint.id, title: "Yeni" });
    await updateStep(db, c.mgrA, { stepId: steps[0]!.id, title: "A2" });
    expect((await getRoadmap(roadmap.id)).status).toBe("submitted");
    expect(await db.select().from(tickets)).toHaveLength(0);
    expect(await auditRows("roadmap.resubmit")).toHaveLength(0);
  });

  it("alan yöneticisi olmayan pano işlemi yapamaz", async () => {
    const { c, steps } = await board(cells);
    await expectCode(setStepCopies(db, c.member, { stepId: steps[0]!.id, copies: 2 }), "FORBIDDEN");
    expect(await live(steps[0]!.id)).toHaveLength(1);
  });
});

describe("addStep / moveStep / setStepCopies: yerleşim ve doğrulama", () => {
  it("addStep: kolun en altına; kol yoksa yeni kol; kol sayısını aşan lane yeni kola kısılır", async () => {
    const c = await setupCycle();
    const base = { areaId: c.areaA.id, sprintId: c.sprint.id };
    const a = await addStep(db, c.mgrA, { ...base, title: "Kart A" });
    const b = await addStep(db, c.mgrA, { ...base, title: "Kart B" });
    const p = await addStep(db, c.mgrA, { ...base, title: "Kart P", lane: 1 });
    const q = await addStep(db, c.mgrA, { ...base, title: "Kart Q", lane: 1 });
    const far = await addStep(db, c.mgrA, { ...base, title: "Uzak", lane: 9 });
    const cell = async (id: string) => {
      const r = await stepRow(id);
      return [r.position, r.lane];
    };
    expect(await cell(a.id)).toEqual([0, 0]);
    expect(await cell(b.id)).toEqual([1, 0]);
    expect(await cell(p.id)).toEqual([0, 1]);
    expect(await cell(q.id)).toEqual([1, 1]);
    expect(await cell(far.id)).toEqual([0, 2]);
    expect((await stepRow(a.id)).copies).toBe(1);
  });

  it("moveStep: A0,B1,C2'de A -> satır 2 = B,A,C; satır/kol yoğun kalır", async () => {
    const { c, steps } = await board(
      [
        { title: "A", row: 0 },
        { title: "B", row: 1 },
        { title: "C", row: 2 },
      ],
      { approve: false },
    );
    await moveStep(db, c.mgrA, { stepId: steps[0]!.id, row: 2, lane: 0 });
    const plan = await planOf(c);
    expect(plan.roadmap.steps.map((s) => s.title)).toEqual(["B", "A", "C"]);
    expect(plan.roadmap.steps.map((s) => [s.position, s.lane])).toEqual([
      [0, 0],
      [1, 0],
      [2, 0],
    ]);
  });

  it("moveStep: yeni kol açar; kolu boşalan kart geri dönünce boş kol kalmaz", async () => {
    const { c, steps } = await board(
      [
        { title: "A", row: 0 },
        { title: "B", row: 1 },
      ],
      { approve: false },
    );
    await moveStep(db, c.mgrA, { stepId: steps[1]!.id, row: 0, lane: 5 });
    let plan = await planOf(c);
    const b = plan.roadmap.steps.find((s) => s.title === "B")!;
    expect([b.position, b.lane]).toEqual([0, 1]);
    expect(b.prerequisiteStepId).toBeNull();
    await moveStep(db, c.mgrA, { stepId: steps[1]!.id, row: 1, lane: 0 });
    plan = await planOf(c);
    expect(Math.max(...plan.roadmap.steps.map((s) => s.lane))).toBe(0);
    expect(plan.roadmap.steps.map((s) => s.position)).toEqual([0, 1]);
  });

  it("moveStep: hedef hücre doluysa yalnız o koldaki kartlar kayar", async () => {
    const { c, steps } = await board(
      [
        { title: "A", row: 0 },
        { title: "B", row: 1 },
        { title: "P", row: 1, lane: 1 },
        { title: "Q", row: 2, lane: 1 },
      ],
      { approve: false },
    );
    await moveStep(db, c.mgrA, { stepId: steps[0]!.id, row: 1, lane: 1 });
    const plan = await planOf(c);
    const lane1 = plan.roadmap.steps.filter((s) => s.lane === 1).map((s) => s.title);
    expect(lane1).toEqual(["A", "P", "Q"]);
    expect(plan.roadmap.steps.filter((s) => s.lane === 0).map((s) => s.title)).toEqual(["B"]);
  });

  it("tek hücreye tek kart: veritabanı yinelenen hücreyi reddeder", async () => {
    const c = await setupCycle();
    await expect(
      setupBoard({
        areaId: c.areaA.id,
        sprintId: c.sprint.id,
        cells: [
          { title: "A", row: 0 },
          { title: "B", row: 0 },
        ],
      }),
    ).rejects.toThrow();
  });

  it("geçersiz girdiler reddedilir", async () => {
    const { c, steps } = await board([{ title: "A", row: 0 }], { approve: false });
    const id = steps[0]!.id;
    await expect(setStepCopies(db, c.mgrA, { stepId: id, copies: 0 })).rejects.toThrow();
    await expect(setStepCopies(db, c.mgrA, { stepId: id, copies: 21 })).rejects.toThrow();
    await expect(setStepCopies(db, c.mgrA, { stepId: id, copies: 1.5 })).rejects.toThrow();
    await expect(moveStep(db, c.mgrA, { stepId: id, row: -1, lane: 0 })).rejects.toThrow();
    await expect(moveStep(db, c.mgrA, { stepId: id, row: 0, lane: 20 })).rejects.toThrow();
    await expect(
      addStep(db, c.mgrA, { areaId: c.areaA.id, sprintId: c.sprint.id, title: "X", lane: 20 }),
    ).rejects.toThrow();
    await setStepCopies(db, c.mgrA, { stepId: id, copies: 20 });
    expect((await stepRow(id)).copies).toBe(20);
  });

  it("setStepCopies: denetim yazılır; olmayan kart NOT_FOUND", async () => {
    const { c, steps } = await board([{ title: "A", row: 0 }], { approve: false });
    await setStepCopies(db, c.mgrA, { stepId: steps[0]!.id, copies: 4 });
    const rows = await auditRows("roadmap.step_copies", steps[0]!.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.actorId).toBe(c.mgrA.id);
    await expectCode(setStepCopies(db, c.mgrA, { stepId: crypto.randomUUID(), copies: 2 }), "NOT_FOUND");
    await expectCode(moveStep(db, c.mgrA, { stepId: crypto.randomUUID(), row: 0, lane: 0 }), "NOT_FOUND");
  });
});

describe("getAreaPlan: StepRow", () => {
  it("satır, kol, kopya, ön koşul kartı ve ticket özetleri", async () => {
    const { c, steps } = await board([
      { title: "A", row: 0, copies: 2 },
      { title: "B", row: 1 },
      { title: "P", row: 1, lane: 1 },
    ]);
    const worker = await makeMember(c.home.id, "Çalışan Kişi");
    const [a1] = await live(steps[0]!.id);
    await db
      .update(tickets)
      .set({ status: "taken", assigneeId: worker.id, takenAt: T0 })
      .where(eq(tickets.id, a1!.id));
    const plan = await planOf(c);
    const [A, B, P] = plan.roadmap.steps;
    expect(A).toMatchObject({ id: steps[0]!.id, position: 0, lane: 0, copies: 2, prerequisiteStepId: null });
    expect(B).toMatchObject({ position: 1, lane: 0, copies: 1, prerequisiteStepId: steps[0]!.id });
    expect(P).toMatchObject({ position: 1, lane: 1, prerequisiteStepId: steps[0]!.id });
    expect(A!.tickets).toHaveLength(2);
    const taken = A!.tickets.find((t) => t.id === a1!.id)!;
    expect(taken).toMatchObject({ status: "taken", assigneeName: worker.name, takeable: false, blockedCount: 0 });
    expect(A!.tickets.find((t) => t.id !== a1!.id)).toMatchObject({ status: "available", assigneeName: null });
    expect(B!.tickets[0]).toMatchObject({ status: "available", blockedCount: 2 });
  });

  it("iptal edilen ticket kartta görünmez", async () => {
    const { c, steps } = await board([{ title: "A", row: 0, copies: 2 }]);
    const [t] = await live(steps[0]!.id);
    await cancelTicket(db, c.mgrA, { ticketId: t!.id });
    expect((await planOf(c)).roadmap.steps[0]!.tickets).toHaveLength(1);
  });
});

describe("pasife alınan ticket sync'te pasif kalır", () => {
  it("onayda ön koşullu ticket havuzda ama alınamaz; pasif ticket sonraki değişiklikte aktifleşmez ama başlığı güncellenir", async () => {
    const { c, steps } = await board([
      { title: "A", row: 0 },
      { title: "B", row: 1 },
    ]);
    const A = (await live(steps[0]!.id))[0]!;
    const B = (await live(steps[1]!.id))[0]!;
    expect(A.status).toBe("available");
    expect(B.status).toBe("available");
    expect((await planOf(c)).roadmap.steps[1]!.tickets[0]).toMatchObject({ takeable: false, blockedCount: 1 });
    await pauseTicket(db, c.mgrA, { ticketId: A.id });
    await updateStep(db, c.mgrA, { stepId: steps[0]!.id, title: "A2" });
    const after = await ticketById(A.id);
    expect(after).toMatchObject({ status: "draft", title: "A2" });
    // yeni kart eklenince de pasif kalır, yenisi havuza girer
    const { id } = await addStep(db, c.mgrA, { areaId: c.areaA.id, sprintId: c.sprint.id, title: "Yeni" });
    expect((await ticketById(A.id)).status).toBe("draft");
    expect((await live(id))[0]!.status).toBe("available");
    // pasif ticket kopya azalınca iptal edilebilir (fazlalık draft'ı da kapsar)
    await setStepCopies(db, c.mgrA, { stepId: steps[0]!.id, copies: 2 });
    await setStepCopies(db, c.mgrA, { stepId: steps[0]!.id, copies: 1 });
    expect((await ticketById(A.id)).status).toBe("draft");
    // tekrar aktif
    await publishTickets(db, c.mgrA, { ticketIds: [A.id] });
    expect((await ticketById(A.id)).status).toBe("available");
  });
});

describe("deleteStep", () => {
  it("başlamamış ticket'lar iptal edilir, karttan ayrılır; kart silinir; kalan satırlar yoğunlaşır", async () => {
    const { c, steps } = await board([
      { title: "A", row: 0, copies: 2 },
      { title: "B", row: 1 },
    ]);
    const [t1, t2] = await live(steps[0]!.id);
    await deleteStep(db, c.mgrA, { stepId: steps[0]!.id });
    expect(await db.select().from(roadmapSteps).where(eq(roadmapSteps.id, steps[0]!.id))).toHaveLength(0);
    for (const id of [t1!.id, t2!.id]) {
      expect(await getTicket(id)).toMatchObject({ status: "cancelled", roadmapStepId: null });
    }
    expect((await stepRow(steps[1]!.id)).position).toBe(0);
    expect(await auditRows("roadmap.step_delete", steps[0]!.id)).toHaveLength(1);
    expect((await getRoadmap((await stepRow(steps[1]!.id)).roadmapId)).status).toBe("approved");
  });

  it.each(["offered", "taken", "extension_pending", "withdrawal_pending", "submitted", "evaluated"] as const)(
    "%s ticket'ı olan kart silinemez; hiçbir şey değişmez",
    async (status) => {
      const { c, steps } = await board([{ title: "A", row: 0, copies: 2 }]);
      const [t1, t2] = await live(steps[0]!.id);
      const w = await makeMember(c.home.id);
      await db.update(tickets).set({ status, assigneeId: w.id }).where(eq(tickets.id, t1!.id));
      await expectCode(deleteStep(db, c.mgrA, { stepId: steps[0]!.id }), "INVALID_STATE");
      expect(await db.select().from(roadmapSteps).where(eq(roadmapSteps.id, steps[0]!.id))).toHaveLength(1);
      expect((await ticketById(t1!.id)).status).toBe(status);
      expect((await ticketById(t2!.id)).status).toBe("available");
    },
  );

  it("iptal edilmiş eski ticket'lar silmeyi engellemez", async () => {
    const { c, steps } = await board([{ title: "A", row: 0 }], { approve: false });
    await makeTicketRow({
      areaId: c.areaA.id,
      sprintId: c.sprint.id,
      createdById: c.admin.id,
      roadmapStepId: steps[0]!.id,
      status: "cancelled",
    });
    await deleteStep(db, c.mgrA, { stepId: steps[0]!.id });
    expect(await db.select().from(roadmapSteps)).toHaveLength(0);
  });
});

describe("havuz: aynı kartın kopyaları aynı kişiye düşmez", () => {
  async function twoCopies() {
    const { c, steps } = await board([{ title: "A", row: 0, copies: 2 }]);
    const [t1, t2] = await live(steps[0]!.id);
    return { c, t1: t1!, t2: t2! };
  }

  it.each(["submitted", "evaluated"] as const)(
    "kişi kartın bir kopyasını %s durumunda taşıyorsa diğer kopya ona düşmez, başkasına düşer",
    async (status) => {
      const { c, t1, t2 } = await twoCopies();
      await db.update(tickets).set({ status, assigneeId: c.member.id }).where(eq(tickets.id, t1.id));
      expect((await requestTicket(db, c.member, T0)).kind).toBe("empty");
      expect((await ticketById(t2.id)).status).toBe("available");
      const other = await makeMember(c.home.id, "Diğer");
      const r = await requestTicket(db, other, T0);
      expect(r.kind).toBe("offered");
      if (r.kind === "offered") expect(r.offer.ticket.id).toBe(t2.id);
    },
  );

  it("kişi kartın kopyasını teklif almışsa (offered) ikinci kopya ona verilmez", async () => {
    const { c, t1, t2 } = await twoCopies();
    await db
      .update(tickets)
      .set({ status: "offered", assigneeId: c.member.id, offeredAt: T0 })
      .where(eq(tickets.id, t1.id));
    const r = await requestTicket(db, c.member, T0);
    if (r.kind === "offered") expect(r.offer.ticket.id).not.toBe(t2.id);
    expect((await ticketById(t2.id)).assigneeId).toBeNull();
  });

  it("başka kartın ticket'ını teslim eden kişi bu karttan alabilir", async () => {
    const { c, steps } = await board([
      { title: "A", row: 0 },
      { title: "P", row: 0, lane: 1 },
    ]);
    const [ta] = await live(steps[0]!.id);
    const [tp] = await live(steps[1]!.id);
    await db.update(tickets).set({ status: "submitted", assigneeId: c.member.id }).where(eq(tickets.id, ta!.id));
    const r = await requestTicket(db, c.member, T0);
    expect(r.kind).toBe("offered");
    if (r.kind === "offered") expect(r.offer.ticket.id).toBe(tp!.id);
  });

  it("kişinin kopyası iptal olduysa ya da havuza döndüyse diğer kopya ona düşebilir", async () => {
    const { c, t1, t2 } = await twoCopies();
    await db.update(tickets).set({ status: "cancelled", assigneeId: c.member.id }).where(eq(tickets.id, t1.id));
    const r = await requestTicket(db, c.member, T0);
    expect(r.kind).toBe("offered");
    if (r.kind === "offered") expect(r.offer.ticket.id).toBe(t2.id);
  });

  it("eşzamanlı: iki kişi iki kopyayı çeker, her biri ayrı kopya alır", async () => {
    const { c, t1, t2 } = await twoCopies();
    const m2 = await makeMember(c.home.id, "İkinci");
    const res = await Promise.all([requestTicket(db, c.member, T0), requestTicket(db, m2, T0)]);
    const got = res.map((r) => (r.kind === "offered" ? r.offer.ticket.id : null));
    expect(got.sort()).toEqual([t1.id, t2.id].sort());
  });
});

describe("cancelTicket (İptal): kopya sayısı kuralı", () => {
  it("copies > 1: ticket iptal olur, kopya 1 azalır, roadmap onaylı kalır, denetim yazılır", async () => {
    const { c, roadmap, steps } = await board([{ title: "A", row: 0, copies: 3 }]);
    const [t] = await live(steps[0]!.id);
    await cancelTicket(db, c.mgrA, { ticketId: t!.id });
    expect((await ticketById(t!.id)).status).toBe("cancelled");
    expect((await stepRow(steps[0]!.id)).copies).toBe(2);
    expect((await getRoadmap(roadmap.id)).status).toBe("approved");
    expect(await auditRows("roadmap.resubmit")).toHaveLength(0);
    expect(await auditRows("roadmap.step_copies", steps[0]!.id)).toHaveLength(1);
    expect(await auditRows("ticket.cancel", t!.id)).toHaveLength(1);
  });

  it("iptal edilen iş yeniden eşitlemede geri gelmez", async () => {
    const { c, roadmap, steps } = await board([{ title: "A", row: 0, copies: 3 }]);
    const [t] = await live(steps[0]!.id);
    await cancelTicket(db, c.mgrA, { ticketId: t!.id });
    await expect(createTicketsFromSteps(db, c.mgrA, { roadmapId: roadmap.id })).resolves.toEqual({ created: 0 });
    expect(await live(steps[0]!.id)).toHaveLength(2);
    expect(await allOf(steps[0]!.id)).toHaveLength(3);
  });

  it("copies 1 -> 0: tek kopyalı kart da iptal edilir; kart durur, canlı ticket kalmaz", async () => {
    const { c, steps } = await board([{ title: "A", row: 0 }]);
    const [t] = await live(steps[0]!.id);
    await cancelTicket(db, c.mgrA, { ticketId: t!.id });
    expect((await ticketById(t!.id)).status).toBe("cancelled");
    expect((await stepRow(steps[0]!.id)).copies).toBe(0);
    expect(await live(steps[0]!.id)).toHaveLength(0);
  });

  it("copies 2 -> 1 -> 0: iki iptal de geçer, kopya 0'ın altına inmez", async () => {
    const { c, steps } = await board([{ title: "A", row: 0, copies: 2 }]);
    const [t1, t2] = await live(steps[0]!.id);
    await cancelTicket(db, c.mgrA, { ticketId: t1!.id });
    await cancelTicket(db, c.mgrA, { ticketId: t2!.id });
    expect((await stepRow(steps[0]!.id)).copies).toBe(0);
  });

  it("copies 0 kartın canlı ticket'ı yoktur; + ile 1 yapılınca hemen açılır", async () => {
    const { c, roadmap, steps } = await board([{ title: "A", row: 0 }]);
    const [t] = await live(steps[0]!.id);
    await cancelTicket(db, c.mgrA, { ticketId: t!.id });
    await expect(createTicketsFromSteps(db, c.mgrA, { roadmapId: roadmap.id })).resolves.toEqual({ created: 0 });
    expect(await live(steps[0]!.id)).toHaveLength(0);
    await setStepCopies(db, c.mgrA, { stepId: steps[0]!.id, copies: 1 });
    expect((await getRoadmap(roadmap.id)).status).toBe("approved");
    expect(await live(steps[0]!.id)).toHaveLength(1);
  });

  it("setStepCopies 0'a indirmez", async () => {
    const { c, steps } = await board([{ title: "A", row: 0, copies: 2 }]);
    await expect(setStepCopies(db, c.mgrA, { stepId: steps[0]!.id, copies: 0 })).rejects.toThrow();
  });

  it("karta bağlı olmayan ticket eskisi gibi iptal edilir", async () => {
    const c = await setupCycle();
    const t = await makeTicketRow({ areaId: c.areaA.id, sprintId: c.sprint.id, createdById: c.admin.id });
    await cancelTicket(db, c.mgrA, { ticketId: t.id });
    expect((await ticketById(t.id)).status).toBe("cancelled");
  });

  it("havuzdaki kopya da iptal edilince kopya sayısı düşer", async () => {
    const { c, steps } = await board([{ title: "A", row: 0, copies: 2 }]);
    const [t1, t2] = await live(steps[0]!.id);
    await cancelTicket(db, c.mgrA, { ticketId: t2!.id });
    expect((await stepRow(steps[0]!.id)).copies).toBe(1);
    expect((await ticketById(t1!.id)).status).toBe("available");
  });

  it("sprint sonu iptali kopya sayısını değiştirmez", async () => {
    const { c, steps } = await board([{ title: "A", row: 0, copies: 2 }]);
    const [t1] = await live(steps[0]!.id);
    await db
      .update(tickets)
      .set({ status: "taken", assigneeId: c.member.id, takenAt: T0, dueAt: at(72 * H) })
      .where(eq(tickets.id, t1!.id));
    await beginSprintClose(db, c.admin, { sprintId: c.sprint.id }, at(H));
    await decideSprintEnd(db, c.admin, { sprintId: c.sprint.id, ticketId: t1!.id, decision: "cancel" }, at(2 * H));
    expect((await ticketById(t1!.id)).status).toBe("cancelled");
    expect((await stepRow(steps[0]!.id)).copies).toBe(2);
  });
});

describe("yetki: pano işlemleri", () => {
  async function approvedBoard() {
    return board(
      [
        { title: "A", row: 0 },
        { title: "B", row: 1 },
      ],
      { approve: false },
    );
  }

  it("alan yöneticisi ve ana yönetici: addStep, moveStep, setStepCopies, deleteStep yapabilir", async () => {
    const { c, steps } = await approvedBoard();
    for (const who of [c.mgrA, c.admin]) {
      await addStep(db, who, { areaId: c.areaA.id, sprintId: c.sprint.id, title: "Yeni", lane: 1 });
      await moveStep(db, who, { stepId: steps[0]!.id, row: 1, lane: 0 });
      await setStepCopies(db, who, { stepId: steps[0]!.id, copies: 2 });
    }
    await deleteStep(db, c.mgrA, { stepId: steps[1]!.id });
    await deleteStep(db, c.admin, { stepId: steps[0]!.id });
  });

  it("başka alanın yöneticisi, üye ve oturumsuz yapamaz; pano değişmez", async () => {
    const { c, roadmap, steps } = await approvedBoard();
    const before = JSON.stringify((await db.select().from(roadmapSteps)).sort((x, y) => x.id.localeCompare(y.id)));
    for (const [who, code] of [
      [c.mgrB, "FORBIDDEN"],
      [c.member, "FORBIDDEN"],
      [null, "UNAUTHENTICATED"],
    ] as const) {
      await expectCode(
        addStep(db, who, { areaId: c.areaA.id, sprintId: c.sprint.id, title: "Sızma", lane: 1 }),
        code,
      );
      await expectCode(moveStep(db, who, { stepId: steps[1]!.id, row: 0, lane: 0 }), code);
      await expectCode(setStepCopies(db, who, { stepId: steps[0]!.id, copies: 5 }), code);
      await expectCode(deleteStep(db, who, { stepId: steps[0]!.id }), code);
      await expectCode(updateStep(db, who, { stepId: steps[0]!.id, title: "Sızma" }), code);
      await expectCode(submitRoadmap(db, who, { areaId: c.areaA.id, sprintId: c.sprint.id }), code);
    }
    expect(JSON.stringify((await db.select().from(roadmapSteps)).sort((x, y) => x.id.localeCompare(y.id)))).toBe(before);
    expect((await getRoadmap(roadmap.id)).status).toBe("submitted");
    expect(await auditRows("roadmap.step_move")).toHaveLength(0);
  });

  it("başka alanın yöneticisi cancelTicket/publishTickets yapamaz; ticket değişmez", async () => {
    const { c, steps } = await board([{ title: "A", row: 0, copies: 2 }]);
    const [t] = await live(steps[0]!.id);
    await expectCode(cancelTicket(db, c.mgrB, { ticketId: t!.id }), "FORBIDDEN");
    await expectCode(publishTickets(db, c.mgrB, { ticketIds: [t!.id] }), "FORBIDDEN");
    expect((await ticketById(t!.id)).status).toBe("available");
    expect((await stepRow(steps[0]!.id)).copies).toBe(2);
  });

  it("kapanmış sprintte pano işlemleri INVALID_STATE", async () => {
    const { c, steps } = await approvedBoard();
    const { sprints } = await import("../../src/db/schema");
    await db.update(sprints).set({ status: "closed" }).where(eq(sprints.id, c.sprint.id));
    await expectCode(moveStep(db, c.mgrA, { stepId: steps[0]!.id, row: 1, lane: 0 }), "INVALID_STATE");
    await expectCode(setStepCopies(db, c.mgrA, { stepId: steps[0]!.id, copies: 2 }), "INVALID_STATE");
    await expectCode(deleteStep(db, c.mgrA, { stepId: steps[0]!.id }), "INVALID_STATE");
  });
});
