/** Hedefler, roadmap ve ana yönetici onayı. Next.js'e bağımlı değildir. */
import { and, asc, count, desc, eq, inArray, ne, sql } from "drizzle-orm";
import type { DB, DbOrTx } from "@/db";
import { areas, goals, roadmaps, roadmapSteps, sprints, ticketDependencies, tickets } from "@/db/schema";
import { audit } from "@/lib/audit";
import { canManageArea, requireMainAdmin } from "@/lib/auth/guards";
import type { Actor } from "@/lib/contracts/actor";
import { invalidState, notFound } from "@/lib/contracts/errors";
import {
  addStepSchema,
  createGoalSchema,
  goalIdSchema,
  moveStepSchema,
  setStepCopiesSchema,
  returnRoadmapSchema,
  roadmapIdSchema,
  roadmapRefSchema,
  stepIdSchema,
  updateGoalSchema,
  updateStepSchema,
  type AreaPlan,
  type GoalRow,
  type RoadmapReviewItem,
  type RoadmapStatus,
  type StepRow,
} from "@/lib/contracts/plan";
import { appendCell, moveInLayout, normalize, prerequisiteStepId } from "@/lib/roadmap-layout";
import { insertDependencyTx, loadStepTickets } from "./dependencies";
import { publishEvent } from "./realtime/publish";
import {
  assertSprintOpen,
  getSprintOrThrow,
  iso,
  requireAreaEditor,
  requireAreaViewer,
  resolveSprint,
  toSprintRow,
} from "./plan-common";

const toGoalRow = (g: typeof goals.$inferSelect): GoalRow => ({
  id: g.id,
  sprintId: g.sprintId,
  areaId: g.areaId,
  title: g.title,
  requirements: g.requirements,
});

async function loadSteps(db: DbOrTx, roadmapIds: string[]): Promise<Map<string, StepRow[]>> {
  const map = new Map<string, StepRow[]>();
  if (roadmapIds.length === 0) return map;
  const rows = await db
    .select()
    .from(roadmapSteps)
    .where(inArray(roadmapSteps.roadmapId, roadmapIds))
    .orderBy(asc(roadmapSteps.position), asc(roadmapSteps.lane));
  const stepTickets = await loadStepTickets(
    db,
    rows.map((r) => r.id),
  );
  const byRoadmap = new Map<string, typeof rows>();
  for (const r of rows) byRoadmap.set(r.roadmapId, [...(byRoadmap.get(r.roadmapId) ?? []), r]);
  for (const [rmId, list] of byRoadmap) {
    const layout = list.map((r) => ({ id: r.id, position: r.position, lane: r.lane }));
    map.set(
      rmId,
      list.map(
        (r): StepRow => ({
          id: r.id,
          position: r.position,
          lane: r.lane,
          copies: r.copies,
          title: r.title,
          description: r.description,
          goalId: r.goalId,
          prerequisiteStepId: prerequisiteStepId(layout, { id: r.id, position: r.position, lane: r.lane }),
          tickets: stepTickets.get(r.id) ?? [],
        }),
      ),
    );
  }
  return map;
}

export async function getAreaPlan(
  db: DB,
  actor: Actor | null,
  raw: { areaId: string; sprintId?: string },
): Promise<AreaPlan> {
  const { area } = await requireAreaViewer(db, actor, raw.areaId);
  const sprint = await resolveSprint(db, raw.sprintId);
  const goalRows = await db
    .select()
    .from(goals)
    .where(and(eq(goals.areaId, area.id), eq(goals.sprintId, sprint.id)))
    .orderBy(asc(goals.createdAt));
  const [rm] = await db
    .select()
    .from(roadmaps)
    .where(and(eq(roadmaps.areaId, area.id), eq(roadmaps.sprintId, sprint.id)))
    .limit(1);
  const steps = rm ? ((await loadSteps(db, [rm.id])).get(rm.id) ?? []) : [];
  return {
    area: { id: area.id, name: area.name, archived: area.archivedAt !== null },
    sprint: toSprintRow(sprint),
    goals: goalRows.map(toGoalRow),
    roadmap: {
      id: rm?.id ?? null,
      sprintId: sprint.id,
      areaId: area.id,
      status: rm?.status ?? "draft",
      reviewNote: rm?.reviewNote ?? null,
      submittedAt: iso(rm?.submittedAt),
      reviewedAt: iso(rm?.reviewedAt),
      steps,
    },
    canEdit:
      canManageArea(actor, area.id) &&
      area.archivedAt === null &&
      sprint.status !== "closed" &&
      sprint.status !== "closing",
  };
}

/* ------------------------------ Hedefler ------------------------------ */

export async function createGoal(db: DB, actor: Actor | null, raw: unknown): Promise<{ id: string }> {
  const input = createGoalSchema.parse(raw);
  const { actor: a } = await requireAreaEditor(db, actor, input.areaId);
  return db.transaction(async (tx) => {
    assertSprintOpen(await getSprintOrThrow(tx, input.sprintId));
    const [g] = await tx
      .insert(goals)
      .values({
        areaId: input.areaId,
        sprintId: input.sprintId,
        title: input.title,
        requirements: input.requirements,
        createdById: a.id,
      })
      .returning({ id: goals.id });
    if (!g) throw new Error("Hedef kaydedilemedi.");
    await audit(tx, {
      actorId: a.id,
      action: "goal.create",
      entityType: "goal",
      entityId: g.id,
      areaId: input.areaId,
      data: { sprintId: input.sprintId, title: input.title },
    });
    return g;
  });
}

async function loadGoalForEdit(db: DB, actor: Actor | null, goalId: string) {
  const [g] = await db.select().from(goals).where(eq(goals.id, goalId)).limit(1);
  if (!g) throw notFound("Hedef bulunamadı.");
  const { actor: a } = await requireAreaEditor(db, actor, g.areaId);
  return { goal: g, actor: a };
}

export async function updateGoal(db: DB, actor: Actor | null, raw: unknown): Promise<void> {
  const input = updateGoalSchema.parse(raw);
  const { goal, actor: a } = await loadGoalForEdit(db, actor, input.goalId);
  await db.transaction(async (tx) => {
    assertSprintOpen(await getSprintOrThrow(tx, goal.sprintId));
    await tx
      .update(goals)
      .set({ title: input.title, requirements: input.requirements, updatedAt: new Date() })
      .where(eq(goals.id, goal.id));
    await audit(tx, {
      actorId: a.id,
      action: "goal.update",
      entityType: "goal",
      entityId: goal.id,
      areaId: goal.areaId,
      data: { title: input.title },
    });
  });
}

export async function deleteGoal(db: DB, actor: Actor | null, raw: unknown): Promise<void> {
  const input = goalIdSchema.parse(raw);
  const { goal, actor: a } = await loadGoalForEdit(db, actor, input.goalId);
  await db.transaction(async (tx) => {
    assertSprintOpen(await getSprintOrThrow(tx, goal.sprintId));
    await tx.update(roadmapSteps).set({ goalId: null }).where(eq(roadmapSteps.goalId, goal.id));
    await tx.delete(goals).where(eq(goals.id, goal.id));
    await audit(tx, {
      actorId: a.id,
      action: "goal.delete",
      entityType: "goal",
      entityId: goal.id,
      areaId: goal.areaId,
      data: { title: goal.title },
    });
  });
}

/* ------------------------------ Basamaklar ----------------------------- */

type RoadmapRow = typeof roadmaps.$inferSelect;

async function lockRoadmap(tx: DbOrTx, roadmapId: string): Promise<RoadmapRow> {
  const [rm] = await tx.select().from(roadmaps).where(eq(roadmaps.id, roadmapId)).for("update").limit(1);
  if (!rm) throw notFound("Roadmap bulunamadı.");
  return rm;
}

/** Basamak değişikliği sonrası: onaylı roadmap yeniden onaya düşer. */
async function resubmitIfApproved(tx: DbOrTx, rm: RoadmapRow, actorId: string) {
  if (rm.status !== "approved") return;
  const now = new Date();
  await tx
    .update(roadmaps)
    .set({ status: "submitted", submittedAt: now, reviewNote: null, updatedAt: now })
    .where(eq(roadmaps.id, rm.id));
  await audit(tx, {
    actorId,
    action: "roadmap.resubmit",
    entityType: "roadmap",
    entityId: rm.id,
    areaId: rm.areaId,
    data: { sprintId: rm.sprintId },
  });
}

async function assertGoalBelongs(tx: DbOrTx, goalId: string | null, areaId: string, sprintId: string) {
  if (!goalId) return;
  const [g] = await tx
    .select({ id: goals.id })
    .from(goals)
    .where(and(eq(goals.id, goalId), eq(goals.areaId, areaId), eq(goals.sprintId, sprintId)))
    .limit(1);
  if (!g) throw invalidState("Seçilen hedef bu alanın bu sprintine ait değil.");
}

export async function addStep(db: DB, actor: Actor | null, raw: unknown): Promise<{ id: string }> {
  const input = addStepSchema.parse(raw);
  const { actor: a } = await requireAreaEditor(db, actor, input.areaId);
  return db.transaction(async (tx) => {
    assertSprintOpen(await getSprintOrThrow(tx, input.sprintId));
    await assertGoalBelongs(tx, input.goalId, input.areaId, input.sprintId);
    await tx
      .insert(roadmaps)
      .values({ areaId: input.areaId, sprintId: input.sprintId })
      .onConflictDoNothing({ target: [roadmaps.sprintId, roadmaps.areaId] });
    const [found] = await tx
      .select({ id: roadmaps.id })
      .from(roadmaps)
      .where(and(eq(roadmaps.areaId, input.areaId), eq(roadmaps.sprintId, input.sprintId)))
      .limit(1);
    if (!found) throw new Error("Roadmap oluşturulamadı.");
    const rm = await lockRoadmap(tx, found.id);
    const existing = await tx
      .select({ id: roadmapSteps.id, position: roadmapSteps.position, lane: roadmapSteps.lane })
      .from(roadmapSteps)
      .where(eq(roadmapSteps.roadmapId, rm.id));
    const cell = appendCell(existing, input.lane);
    const [s] = await tx
      .insert(roadmapSteps)
      .values({
        roadmapId: rm.id,
        goalId: input.goalId,
        position: cell.position,
        lane: cell.lane,
        title: input.title,
        description: input.description,
      })
      .returning({ id: roadmapSteps.id });
    if (!s) throw new Error("Basamak kaydedilemedi.");
    await audit(tx, {
      actorId: a.id,
      action: "roadmap.step_add",
      entityType: "roadmap_step",
      entityId: s.id,
      areaId: rm.areaId,
      data: { roadmapId: rm.id, title: input.title, row: cell.position, lane: cell.lane },
    });
    await resubmitIfApproved(tx, rm, a.id);
    return s;
  });
}

async function loadStepContext(db: DB, actor: Actor | null, stepId: string) {
  const [row] = await db
    .select({ step: roadmapSteps, areaId: roadmaps.areaId, sprintId: roadmaps.sprintId, roadmapId: roadmaps.id })
    .from(roadmapSteps)
    .innerJoin(roadmaps, eq(roadmaps.id, roadmapSteps.roadmapId))
    .where(eq(roadmapSteps.id, stepId))
    .limit(1);
  if (!row) throw notFound("Basamak bulunamadı.");
  const { actor: a } = await requireAreaEditor(db, actor, row.areaId);
  return { ...row, actor: a };
}

export async function updateStep(db: DB, actor: Actor | null, raw: unknown): Promise<void> {
  const input = updateStepSchema.parse(raw);
  const ctx = await loadStepContext(db, actor, input.stepId);
  await db.transaction(async (tx) => {
    assertSprintOpen(await getSprintOrThrow(tx, ctx.sprintId));
    const rm = await lockRoadmap(tx, ctx.roadmapId);
    await assertGoalBelongs(tx, input.goalId, ctx.areaId, ctx.sprintId);
    await tx
      .update(roadmapSteps)
      .set({ title: input.title, description: input.description, goalId: input.goalId })
      .where(eq(roadmapSteps.id, input.stepId));
    await audit(tx, {
      actorId: ctx.actor.id,
      action: "roadmap.step_update",
      entityType: "roadmap_step",
      entityId: input.stepId,
      areaId: ctx.areaId,
      data: { roadmapId: rm.id, title: input.title },
    });
    await resubmitIfApproved(tx, rm, ctx.actor.id);
  });
}

/** Yerleşim değişikliğini yazar. Tekil (roadmap, satır, kol) kısıtı için iki aşamalı: önce geçici negatif satır. */
async function applyLayout(
  tx: DbOrTx,
  current: { id: string; position: number; lane: number }[],
  next: { id: string; position: number; lane: number }[],
) {
  const cur = new Map(current.map((c) => [c.id, c]));
  const changed = next.filter((n) => {
    const c = cur.get(n.id);
    return !c || c.position !== n.position || c.lane !== n.lane;
  });
  for (const [i, n] of changed.entries()) {
    await tx
      .update(roadmapSteps)
      .set({ position: -(i + 1) })
      .where(eq(roadmapSteps.id, n.id));
  }
  for (const n of changed) {
    await tx.update(roadmapSteps).set({ position: n.position, lane: n.lane }).where(eq(roadmapSteps.id, n.id));
  }
}

async function loadLayout(tx: DbOrTx, roadmapId: string) {
  return tx
    .select({ id: roadmapSteps.id, position: roadmapSteps.position, lane: roadmapSteps.lane })
    .from(roadmapSteps)
    .where(eq(roadmapSteps.roadmapId, roadmapId));
}

export async function moveStep(db: DB, actor: Actor | null, raw: unknown): Promise<void> {
  const input = moveStepSchema.parse(raw);
  const ctx = await loadStepContext(db, actor, input.stepId);
  await db.transaction(async (tx) => {
    assertSprintOpen(await getSprintOrThrow(tx, ctx.sprintId));
    const rm = await lockRoadmap(tx, ctx.roadmapId);
    const current = await loadLayout(tx, rm.id);
    if (!current.some((c) => c.id === input.stepId)) throw notFound("Basamak bulunamadı.");
    const next = moveInLayout(current, input.stepId, input.row, input.lane);
    const from = current.find((c) => c.id === input.stepId);
    const to = next.find((c) => c.id === input.stepId);
    await applyLayout(tx, current, next);
    await audit(tx, {
      actorId: ctx.actor.id,
      action: "roadmap.step_move",
      entityType: "roadmap_step",
      entityId: input.stepId,
      areaId: ctx.areaId,
      data: {
        roadmapId: rm.id,
        from: { row: from?.position, lane: from?.lane },
        to: { row: to?.position, lane: to?.lane },
      },
    });
    await resubmitIfApproved(tx, rm, ctx.actor.id);
  });
}

export async function setStepCopies(db: DB, actor: Actor | null, raw: unknown): Promise<void> {
  const input = setStepCopiesSchema.parse(raw);
  const ctx = await loadStepContext(db, actor, input.stepId);
  await db.transaction(async (tx) => {
    assertSprintOpen(await getSprintOrThrow(tx, ctx.sprintId));
    const rm = await lockRoadmap(tx, ctx.roadmapId);
    const [cur] = await tx
      .select({ copies: roadmapSteps.copies })
      .from(roadmapSteps)
      .where(eq(roadmapSteps.id, input.stepId))
      .limit(1);
    if (!cur) throw notFound("Basamak bulunamadı.");
    if (cur.copies === input.copies) return;
    await tx.update(roadmapSteps).set({ copies: input.copies }).where(eq(roadmapSteps.id, input.stepId));
    await audit(tx, {
      actorId: ctx.actor.id,
      action: "roadmap.step_copies",
      entityType: "roadmap_step",
      entityId: input.stepId,
      areaId: ctx.areaId,
      data: { roadmapId: rm.id, from: cur.copies, to: input.copies },
    });
    await resubmitIfApproved(tx, rm, ctx.actor.id);
  });
}

/** Kimse almamış (düzenlenebilir) ticket durumları. */
const UNTAKEN: readonly string[] = ["draft", "available", "returned_to_pool"];

export async function deleteStep(db: DB, actor: Actor | null, raw: unknown): Promise<void> {
  const input = stepIdSchema.parse(raw);
  const ctx = await loadStepContext(db, actor, input.stepId);
  await db.transaction(async (tx) => {
    assertSprintOpen(await getSprintOrThrow(tx, ctx.sprintId));
    const rm = await lockRoadmap(tx, ctx.roadmapId);
    const stepTickets = await tx
      .select({ id: tickets.id, status: tickets.status })
      .from(tickets)
      .where(and(eq(tickets.roadmapStepId, input.stepId), ne(tickets.status, "cancelled")))
      .for("update");
    if (stepTickets.some((t) => !UNTAKEN.includes(t.status))) {
      throw invalidState("Bu kartın işi başlamış; önce ticket'ı çıkar.");
    }
    for (const t of stepTickets) {
      await tx.update(tickets).set({ status: "cancelled", updatedAt: new Date() }).where(eq(tickets.id, t.id));
      await audit(tx, {
        actorId: ctx.actor.id,
        action: "ticket.cancel",
        entityType: "ticket",
        entityId: t.id,
        areaId: ctx.areaId,
        ticketId: t.id,
        data: { previousStatus: t.status, reason: "step_delete" },
      });
    }
    await tx.update(tickets).set({ roadmapStepId: null }).where(eq(tickets.roadmapStepId, input.stepId));
    await tx.delete(roadmapSteps).where(eq(roadmapSteps.id, input.stepId));
    await audit(tx, {
      actorId: ctx.actor.id,
      action: "roadmap.step_delete",
      entityType: "roadmap_step",
      entityId: input.stepId,
      areaId: ctx.areaId,
      data: { roadmapId: rm.id, title: ctx.step.title },
    });
    const rest = await loadLayout(tx, rm.id);
    await applyLayout(tx, rest, normalize(rest));
    await resubmitIfApproved(tx, rm, ctx.actor.id);
  });
}

/* ------------------------------ Ticket eşitleme ------------------------------ */

const ticketTitle = (title: string, copies: number, index: number) =>
  copies > 1 ? `${title} (${index + 1}/${copies})` : title;

/**
 * Roadmap'i ticket'larla eşitler (onayda çağrılır; çağıran transaction açar ve roadmap'i kilitler).
 * Kopya sayısına göre taslak ticket açar / fazlayı iptal eder, kimse almamış ticket'ların başlık-açıklamasını
 * karttan günceller ve ön koşullarını panodan yeniden kurar.
 */
export async function syncRoadmapTickets(
  tx: DbOrTx,
  roadmapId: string,
  actorId: string,
): Promise<{ created: number; cancelled: number }> {
  const [rm] = await tx.select().from(roadmaps).where(eq(roadmaps.id, roadmapId)).limit(1);
  if (!rm) throw notFound("Roadmap bulunamadı.");
  const steps = await tx
    .select()
    .from(roadmapSteps)
    .where(eq(roadmapSteps.roadmapId, roadmapId))
    .orderBy(asc(roadmapSteps.position), asc(roadmapSteps.lane));
  const stepIds = steps.map((s) => s.id);
  const all = stepIds.length
    ? await tx
        .select()
        .from(tickets)
        .where(and(inArray(tickets.roadmapStepId, stepIds), ne(tickets.status, "cancelled")))
        .orderBy(asc(tickets.createdAt), asc(tickets.id))
        .for("update")
    : [];
  let created = 0;
  let cancelled = 0;
  const keptByStep = new Map<string, { id: string; status: string; title: string; description: string }[]>();

  for (const step of steps) {
    let kept = all.filter((t) => t.roadmapStepId === step.id);
    // Fazlalık: en yeniden başlayarak, kimse almamışsa iptal.
    let excess = kept.length - step.copies;
    for (let i = kept.length - 1; i >= 0 && excess > 0; i--) {
      const t = kept[i];
      if (!t || !UNTAKEN.includes(t.status)) continue;
      await tx.update(tickets).set({ status: "cancelled", updatedAt: new Date() }).where(eq(tickets.id, t.id));
      await audit(tx, {
        actorId,
        action: "ticket.cancel",
        entityType: "ticket",
        entityId: t.id,
        areaId: rm.areaId,
        ticketId: t.id,
        data: { previousStatus: t.status, auto: true, reason: "copies" },
      });
      kept = kept.filter((k) => k.id !== t.id);
      cancelled++;
      excess--;
    }
    const list: { id: string; status: string; title: string; description: string }[] = kept.map((t) => ({
      id: t.id,
      status: t.status,
      title: t.title,
      description: t.description,
    }));
    // Eksik: yeni taslaklar.
    while (list.length < step.copies) {
      const title = ticketTitle(step.title, step.copies, list.length);
      const [row] = await tx
        .insert(tickets)
        .values({
          areaId: rm.areaId,
          sprintId: rm.sprintId,
          roadmapStepId: step.id,
          title,
          description: step.description,
          status: "draft",
          createdById: actorId,
        })
        .returning({ id: tickets.id });
      if (!row) throw new Error("Ticket kaydedilemedi.");
      await audit(tx, {
        actorId,
        action: "ticket.create",
        entityType: "ticket",
        entityId: row.id,
        areaId: rm.areaId,
        ticketId: row.id,
        data: { roadmapStepId: step.id, auto: true },
      });
      list.push({ id: row.id, status: "draft", title, description: step.description });
      created++;
    }
    // Kimse almamış ticket'ların başlık/açıklaması karttan.
    for (const [i, t] of list.entries()) {
      if (!UNTAKEN.includes(t.status)) continue;
      const title = ticketTitle(step.title, step.copies, i);
      if (t.title === title && t.description === step.description) continue;
      await tx
        .update(tickets)
        .set({ title, description: step.description, updatedAt: new Date() })
        .where(eq(tickets.id, t.id));
      await audit(tx, {
        actorId,
        action: "ticket.update",
        entityType: "ticket",
        entityId: t.id,
        areaId: rm.areaId,
        ticketId: t.id,
        data: { from: { title: t.title }, to: { title }, auto: true },
      });
    }
    keptByStep.set(step.id, list);
  }

  // Ön koşullar: kimse almamış ticket'lar için panodan yeniden kur (yalnız fark yazılır).
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('ticket_dependencies'))`);
  const layout = steps.map((s) => ({ id: s.id, position: s.position, lane: s.lane }));
  const wanted = new Map<string, Set<string>>();
  for (const step of steps) {
    const preStep = prerequisiteStepId(layout, { id: step.id, position: step.position, lane: step.lane });
    const preIds = preStep ? (keptByStep.get(preStep) ?? []).map((t) => t.id) : [];
    for (const t of keptByStep.get(step.id) ?? []) {
      if (UNTAKEN.includes(t.status)) wanted.set(t.id, new Set(preIds));
    }
  }
  const ids = [...wanted.keys()];
  const existing = ids.length
    ? await tx.select().from(ticketDependencies).where(inArray(ticketDependencies.ticketId, ids))
    : [];
  let removedAny = false;
  for (const d of existing) {
    if (wanted.get(d.ticketId)?.has(d.dependsOnId)) continue;
    await tx
      .delete(ticketDependencies)
      .where(and(eq(ticketDependencies.ticketId, d.ticketId), eq(ticketDependencies.dependsOnId, d.dependsOnId)));
    await audit(tx, {
      actorId,
      action: "ticket.dependency_remove",
      entityType: "ticket",
      entityId: d.ticketId,
      areaId: rm.areaId,
      ticketId: d.ticketId,
      data: { dependsOnId: d.dependsOnId, auto: true },
    });
    removedAny = true;
  }
  if (removedAny) await publishEvent(tx, { kind: "tickets", areaId: rm.areaId });
  for (const [ticketId, pre] of wanted) {
    for (const dependsOnId of pre) {
      await insertDependencyTx(tx, actorId, { id: ticketId, areaId: rm.areaId }, dependsOnId, { auto: true });
    }
  }
  return { created, cancelled };
}

/* ------------------------------ Onay akışı ----------------------------- */

export async function submitRoadmap(db: DB, actor: Actor | null, raw: unknown): Promise<void> {
  const input = roadmapRefSchema.parse(raw);
  const { actor: a } = await requireAreaEditor(db, actor, input.areaId);
  await db.transaction(async (tx) => {
    assertSprintOpen(await getSprintOrThrow(tx, input.sprintId));
    const [found] = await tx
      .select({ id: roadmaps.id })
      .from(roadmaps)
      .where(and(eq(roadmaps.areaId, input.areaId), eq(roadmaps.sprintId, input.sprintId)))
      .limit(1);
    if (!found) throw invalidState("Onaya göndermek için en az bir basamak ekle.");
    const rm = await lockRoadmap(tx, found.id);
    if (rm.status !== "draft" && rm.status !== "returned") {
      throw invalidState("Bu roadmap şu an onaya gönderilemez.");
    }
    const [n] = await tx.select({ n: count() }).from(roadmapSteps).where(eq(roadmapSteps.roadmapId, rm.id));
    if (Number(n?.n ?? 0) < 1) throw invalidState("Onaya göndermek için en az bir basamak ekle.");
    const now = new Date();
    await tx
      .update(roadmaps)
      .set({ status: "submitted", submittedAt: now, reviewNote: null, updatedAt: now })
      .where(eq(roadmaps.id, rm.id));
    await audit(tx, {
      actorId: a.id,
      action: "roadmap.submit",
      entityType: "roadmap",
      entityId: rm.id,
      areaId: rm.areaId,
      data: { sprintId: rm.sprintId },
    });
  });
}

async function review(
  db: DB,
  actor: Actor | null,
  roadmapId: string,
  to: "approved" | "returned",
  note: string | null,
) {
  const a = requireMainAdmin(actor);
  await db.transaction(async (tx) => {
    const rm = await lockRoadmap(tx, roadmapId);
    if (rm.status !== "submitted") throw invalidState("Yalnız onay bekleyen roadmap sonuçlandırılabilir.");
    const now = new Date();
    await tx
      .update(roadmaps)
      .set({ status: to, reviewedById: a.id, reviewedAt: now, reviewNote: note, updatedAt: now })
      .where(eq(roadmaps.id, rm.id));
    await audit(tx, {
      actorId: a.id,
      action: to === "approved" ? "roadmap.approve" : "roadmap.return",
      entityType: "roadmap",
      entityId: rm.id,
      areaId: rm.areaId,
      data: { sprintId: rm.sprintId, ...(note ? { note } : {}) },
    });
    if (to === "approved") await syncRoadmapTickets(tx, rm.id, a.id);
  });
}

export async function approveRoadmap(db: DB, actor: Actor | null, raw: unknown): Promise<void> {
  const input = roadmapIdSchema.parse(raw);
  await review(db, actor, input.roadmapId, "approved", null);
}

export async function returnRoadmap(db: DB, actor: Actor | null, raw: unknown): Promise<void> {
  const input = returnRoadmapSchema.parse(raw);
  await review(db, actor, input.roadmapId, "returned", input.note);
}

export async function listRoadmapsForReview(
  db: DB,
  actor: Actor | null,
  opts: { status: "submitted" | "all" },
): Promise<RoadmapReviewItem[]> {
  requireMainAdmin(actor);
  const rows = await db
    .select({ rm: roadmaps, areaName: areas.name, sprintName: sprints.name })
    .from(roadmaps)
    .innerJoin(areas, eq(areas.id, roadmaps.areaId))
    .innerJoin(sprints, eq(sprints.id, roadmaps.sprintId))
    .where(
      opts.status === "submitted" ? eq(roadmaps.status, "submitted") : inArray(sprints.status, ["active", "planned"]),
    )
    .orderBy(asc(roadmaps.submittedAt), desc(roadmaps.updatedAt));
  if (rows.length === 0) return [];
  const steps = await loadSteps(
    db,
    rows.map((r) => r.rm.id),
  );
  const goalRows = await db
    .select()
    .from(goals)
    .where(
      and(
        inArray(goals.areaId, [...new Set(rows.map((r) => r.rm.areaId))]),
        inArray(goals.sprintId, [...new Set(rows.map((r) => r.rm.sprintId))]),
      ),
    )
    .orderBy(asc(goals.createdAt));
  const items = rows.map(
    (r): RoadmapReviewItem => ({
      roadmapId: r.rm.id,
      area: { id: r.rm.areaId, name: r.areaName },
      sprint: { id: r.rm.sprintId, name: r.sprintName },
      status: r.rm.status as RoadmapStatus,
      submittedAt: iso(r.rm.submittedAt),
      reviewNote: r.rm.reviewNote,
      goals: goalRows.filter((g) => g.areaId === r.rm.areaId && g.sprintId === r.rm.sprintId).map(toGoalRow),
      steps: steps.get(r.rm.id) ?? [],
    }),
  );
  if (opts.status === "all") {
    // Onay bekleyenler önce (eskiden yeniye), sonra kalanlar.
    const rank = (i: RoadmapReviewItem) => (i.status === "submitted" ? 0 : 1);
    return items.sort((x, y) => rank(x) - rank(y));
  }
  return items;
}
