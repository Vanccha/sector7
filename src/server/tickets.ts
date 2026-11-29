/** Ticket'lar: basamaklardan oluşturma, düzenleme, iptal, yayınlama, listeleme. */
import { and, asc, count, eq, inArray, ne } from "drizzle-orm";
import type { DB, DbOrTx } from "@/db";
import { roadmaps, roadmapSteps, tickets } from "@/db/schema";
import { audit } from "@/lib/audit";
import { canManageArea } from "@/lib/auth/guards";
import type { Actor } from "@/lib/contracts/actor";
import { invalidState, notFound } from "@/lib/contracts/errors";
import {
  createTicketSchema,
  isInPool,
  isPrereqDone,
  isTicketEditable,
  publishTicketsSchema,
  roadmapIdSchema,
  ticketIdSchema,
  updateTicketSchema,
  type AreaTicketsView,
  type TicketRow,
} from "@/lib/contracts/plan";
import { loadDependents, loadPrerequisites } from "./dependencies";
import { syncRoadmapTickets } from "./plan";
import { assertSprintOpen, getSprintOrThrow, requireAreaEditor, requireAreaViewer, resolveSprint } from "./plan-common";

export async function listAreaTickets(
  db: DB,
  actor: Actor | null,
  raw: { areaId: string; sprintId?: string | null },
): Promise<AreaTicketsView> {
  const { actor: a, area } = await requireAreaViewer(db, actor, raw.areaId);
  const sprint = await resolveSprint(db, raw.sprintId);
  const rows = await db
    .select()
    .from(tickets)
    .where(and(eq(tickets.areaId, area.id), eq(tickets.sprintId, sprint.id)))
    .orderBy(asc(tickets.createdAt), asc(tickets.title));
  const prereqs = await loadPrerequisites(
    db,
    rows.map((r) => r.id),
  );
  const dependents = await loadDependents(
    db,
    rows.map((r) => r.id),
  );
  const out: TicketRow[] = rows.map((r) => {
    const prerequisites = prereqs.get(r.id) ?? [];
    const blockedBy = prerequisites.filter((p) => !isPrereqDone(p.status));
    return {
      id: r.id,
      areaId: r.areaId,
      sprintId: r.sprintId,
      roadmapStepId: r.roadmapStepId,
      title: r.title,
      description: r.description,
      status: r.status,
      posX: r.posX,
      posY: r.posY,
      prerequisites,
      blockedBy,
      takeable: isInPool(r.status) && blockedBy.length === 0,
      dependents: dependents.get(r.id) ?? [],
    };
  });
  out.sort((x, y) => Number(x.status === "cancelled") - Number(y.status === "cancelled"));
  const [roadmap] = await db
    .select()
    .from(roadmaps)
    .where(and(eq(roadmaps.areaId, area.id), eq(roadmaps.sprintId, sprint.id)))
    .limit(1);
  return {
    tickets: out,
    roadmapStatus: roadmap?.status ?? null,
    canEdit: canManageArea(a, area.id) && !area.archivedAt && sprint.status !== "closed" && sprint.status !== "closing",
  };
}

async function approvedRoadmapForEdit(tx: DbOrTx, actor: Actor | null, roadmapId: string) {
  const [roadmap] = await tx.select().from(roadmaps).where(eq(roadmaps.id, roadmapId)).limit(1);
  if (!roadmap) throw notFound("Roadmap bulunamadı.");
  const { actor: a } = await requireAreaEditor(tx, actor, roadmap.areaId);
  assertSprintOpen(await getSprintOrThrow(tx, roadmap.sprintId));
  if (roadmap.status !== "approved") throw invalidState("Roadmap onaylanmadan ticket oluşturulamaz.");
  return { roadmap, actor: a };
}

export async function createTicket(
  db: DB,
  actor: Actor | null,
  raw: { roadmapStepId: string; title?: string; description?: string },
): Promise<{ id: string }> {
  const input = createTicketSchema.parse(raw);
  return db.transaction(async (tx) => {
    const [step] = await tx.select().from(roadmapSteps).where(eq(roadmapSteps.id, input.roadmapStepId)).limit(1);
    if (!step) throw notFound("Basamak bulunamadı.");
    const { roadmap, actor: a } = await approvedRoadmapForEdit(tx, actor, step.roadmapId);
    const [row] = await tx
      .insert(tickets)
      .values({
        areaId: roadmap.areaId,
        sprintId: roadmap.sprintId,
        roadmapStepId: step.id,
        title: input.title || step.title,
        description: input.description ?? step.description,
        status: "draft",
        createdById: a.id,
      })
      .returning({ id: tickets.id });
    if (!row) throw new Error("Ticket kaydedilemedi.");
    await audit(tx, {
      actorId: a.id,
      action: "ticket.create",
      entityType: "ticket",
      entityId: row.id,
      areaId: roadmap.areaId,
      ticketId: row.id,
      data: { roadmapStepId: step.id },
    });
    return row;
  });
}

/** Roadmap'i kopya sayılarına göre ticket'larla eşitler (onayda otomatik çalışır; elle çağrı iç kullanım içindir). */
export async function createTicketsFromSteps(
  db: DB,
  actor: Actor | null,
  raw: { roadmapId: string },
): Promise<{ created: number }> {
  const input = roadmapIdSchema.parse(raw);
  return db.transaction(async (tx) => {
    const { roadmap, actor: a } = await approvedRoadmapForEdit(tx, actor, input.roadmapId);
    const r = await syncRoadmapTickets(tx, roadmap.id, a.id);
    return { created: r.created };
  });
}

async function lockTicket(tx: DbOrTx, ticketId: string) {
  const [t] = await tx.select().from(tickets).where(eq(tickets.id, ticketId)).for("update").limit(1);
  if (!t) throw notFound("Ticket bulunamadı.");
  return t;
}

export async function updateTicket(
  db: DB,
  actor: Actor | null,
  raw: { ticketId: string; title: string; description?: string },
) {
  const input = updateTicketSchema.parse(raw);
  await db.transaction(async (tx) => {
    const t = await lockTicket(tx, input.ticketId);
    const { actor: a } = await requireAreaEditor(tx, actor, t.areaId);
    assertSprintOpen(await getSprintOrThrow(tx, t.sprintId));
    if (!isTicketEditable(t.status)) throw invalidState("Bu ticket artık düzenlenemez.");
    await tx
      .update(tickets)
      .set({ title: input.title, description: input.description, updatedAt: new Date() })
      .where(eq(tickets.id, t.id));
    await audit(tx, {
      actorId: a.id,
      action: "ticket.update",
      entityType: "ticket",
      entityId: t.id,
      areaId: t.areaId,
      ticketId: t.id,
      data: { from: { title: t.title, description: t.description }, to: { title: input.title } },
    });
  });
}

export async function cancelTicket(db: DB, actor: Actor | null, raw: { ticketId: string }) {
  const input = ticketIdSchema.parse(raw);
  await db.transaction(async (tx) => {
    const t = await lockTicket(tx, input.ticketId);
    const { actor: a } = await requireAreaEditor(tx, actor, t.areaId);
    assertSprintOpen(await getSprintOrThrow(tx, t.sprintId));
    if (!isTicketEditable(t.status)) throw invalidState("Bu ticket artık iptal edilemez.");
    // Aşama 8: kartın ticket'ını çıkarmak kopya sayısını düşürür (yeniden onayda iş geri gelmez);
    // roadmap yeniden onaya düşmez. Tek kopyalı kartın tek canlı ticket'ı çıkarılamaz (kart silinmeli).
    if (t.roadmapStepId) {
      const [step] = await tx
        .select({ id: roadmapSteps.id, copies: roadmapSteps.copies })
        .from(roadmapSteps)
        .where(eq(roadmapSteps.id, t.roadmapStepId))
        .for("update")
        .limit(1);
      if (step) {
        const [live] = await tx
          .select({ n: count() })
          .from(tickets)
          .where(and(eq(tickets.roadmapStepId, step.id), ne(tickets.status, "cancelled")));
        if (step.copies > 1) {
          await tx.update(roadmapSteps).set({ copies: step.copies - 1 }).where(eq(roadmapSteps.id, step.id));
          await audit(tx, {
            actorId: a.id,
            action: "roadmap.step_copies",
            entityType: "roadmap_step",
            entityId: step.id,
            areaId: t.areaId,
            data: { from: step.copies, to: step.copies - 1, auto: true, ticketId: t.id },
          });
        } else if (Number(live?.n ?? 0) <= 1) {
          throw invalidState("Tek kopyalı kartın işini kaldırmak için kartı sil.");
        }
      }
    }
    await tx.update(tickets).set({ status: "cancelled", updatedAt: new Date() }).where(eq(tickets.id, t.id));
    await audit(tx, {
      actorId: a.id,
      action: "ticket.cancel",
      entityType: "ticket",
      entityId: t.id,
      areaId: t.areaId,
      ticketId: t.id,
      data: { previousStatus: t.status },
    });
  });
}

export async function publishTickets(
  db: DB,
  actor: Actor | null,
  raw: { ticketIds: string[] },
): Promise<{ published: number }> {
  const input = publishTicketsSchema.parse(raw);
  const ids = [...new Set(input.ticketIds)];
  return db.transaction(async (tx) => {
    const rows = await tx.select().from(tickets).where(inArray(tickets.id, ids)).for("update");
    if (rows.length !== ids.length) throw notFound("Ticket'lardan biri bulunamadı.");
    let actorId = "";
    for (const areaId of new Set(rows.map((r) => r.areaId))) {
      actorId = (await requireAreaEditor(tx, actor, areaId)).actor.id;
    }
    for (const sprintId of new Set(rows.map((r) => r.sprintId))) {
      assertSprintOpen(await getSprintOrThrow(tx, sprintId));
    }
    if (rows.some((r) => r.status !== "draft")) {
      throw invalidState("Yalnız taslak ticket'lar yayınlanabilir; seçimde taslak olmayan var.");
    }
    await tx
      .update(tickets)
      .set({ status: "available", updatedAt: new Date() })
      .where(and(inArray(tickets.id, ids), eq(tickets.status, "draft")));
    for (const r of rows) {
      await audit(tx, {
        actorId,
        action: "ticket.publish",
        entityType: "ticket",
        entityId: r.id,
        areaId: r.areaId,
        ticketId: r.id,
      });
    }
    return { published: rows.length };
  });
}

/** Havuzdan çek: havuzdaki (kimsenin almadığı) ticket taslağa döner. */
export async function unpublishTicket(db: DB, actor: Actor | null, raw: { ticketId: string }) {
  const input = ticketIdSchema.parse(raw);
  await db.transaction(async (tx) => {
    const t = await lockTicket(tx, input.ticketId);
    const { actor: a } = await requireAreaEditor(tx, actor, t.areaId);
    assertSprintOpen(await getSprintOrThrow(tx, t.sprintId));
    if (!isInPool(t.status)) {
      throw invalidState("Yalnız havuzdaki ticket havuzdan çekilebilir; teklif edilmiş ya da alınmış olamaz.");
    }
    await tx
      .update(tickets)
      .set({ status: "draft", assigneeId: null, updatedAt: new Date() })
      .where(eq(tickets.id, t.id));
    await audit(tx, {
      actorId: a.id,
      action: "ticket.unpublish",
      entityType: "ticket",
      entityId: t.id,
      areaId: t.areaId,
      ticketId: t.id,
      data: { previousStatus: t.status },
    });
  });
}
