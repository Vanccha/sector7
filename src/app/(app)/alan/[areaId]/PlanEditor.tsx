"use client";
import Link from "next/link";
import { useRef, useState, useTransition } from "react";
import { TicketStateChip } from "@/components/plan/TicketStateChip";
import { useLiveRefresh } from "@/components/plan/useLiveRefresh";
import type { ActionResult } from "@/lib/contracts/errors";
import {
  ROADMAP_STATUS_LABELS,
  type AreaPlan,
  type GoalRow,
  type StepRow,
  type StepTicket,
} from "@/lib/contracts/plan";
import {
  activateTicketsAction,
  addStepAction,
  cancelTicketAction,
  createGoalAction,
  deleteGoalAction,
  deleteStepAction,
  moveStepAction,
  setStepCopiesAction,
  submitRoadmapAction,
  unpublishTicketAction,
  updateGoalAction,
  updateStepAction,
} from "./actions";
import styles from "./PlanEditor.module.css";

/** İşlem çalıştırır; hata mesajını ve bekleme durumunu tutar. */
/** İşlem çalıştırır; hata mesajını ve bekleme durumunu tutar. */
function useAct() {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  function act(fn: () => Promise<ActionResult<unknown>>, onOk?: () => void, onFail?: () => void) {
    setError(null);
    setFields({});
    start(async () => {
      const res = await fn();
      if (res.ok) onOk?.();
      else {
        setError(res.error);
        setFields(res.fields ?? {});
        onFail?.();
      }
    });
  }
  return { pending, error, fields, act };
}

function ErrorLine({ error }: { error: string | null }) {
  return (
    <div aria-live="polite">
      {error && (
        <p className={`notice notice--hot ${styles.errorText}`} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export function PlanEditor({ plan }: { plan: AreaPlan }) {
  const { roadmap, canEdit } = plan;
  const submit = useAct();
  const canSubmit = canEdit && (roadmap.status === "draft" || roadmap.status === "returned");

  return (
    <div className={styles.root}>
      {!canEdit && (
        <p className="notice" role="status">
          Bu plan salt okunur: sprint kapanmış ya da alan arşivlenmiş olabilir.
        </p>
      )}

      <section className={`cut-panel ${styles.section}`} aria-labelledby="goals-h">
        <h2 id="goals-h" className={`h-wide ${styles.h2}`}>
          Hedefler
        </h2>
        <GoalList plan={plan} />
      </section>

      <section className={`cut-panel ${styles.section}`} aria-labelledby="roadmap-h">
        <div className={styles.head}>
          <h2 id="roadmap-h" className={`h-wide ${styles.h2}`}>
            Roadmap
          </h2>
          <span
            className={
              roadmap.status === "approved" ? "badge badge--ok" : roadmap.status === "returned" ? "badge badge--hot" : "badge"
            }
          >
            {ROADMAP_STATUS_LABELS[roadmap.status]}
          </span>
        </div>

        {roadmap.status === "returned" && roadmap.reviewNote && (
          <div className="notice notice--hot" role="status">
            <strong>Ana yöneticinin notu</strong>
            <p className={styles.text}>{roadmap.reviewNote}</p>
          </div>
        )}
        {roadmap.status === "approved" && (
          <div className="notice notice--ok" role="status">
            <p className={styles.text}>Roadmap onaylandı; kartlar ticket olarak açıldı. Kartları değiştirirsen yeniden onaya gider.</p>
          </div>
        )}
        {roadmap.status === "submitted" && (
          <p className="notice" role="status">
            Roadmap ana yöneticinin onayını bekliyor.
          </p>
        )}

        <p className={styles.help}>
          Üstteki iş bitince alttaki açılır. Sağa kaydırdığın kart solundaki işle aynı anda yürür. + aynı işi birden çok
          kişiye verir.
        </p>

        <Board plan={plan} />

        {canSubmit && (
          <div className={styles.actions}>
            <button
              type="button"
              className="btn-solid"
              disabled={submit.pending || roadmap.steps.length === 0}
              onClick={() =>
                submit.act(() => submitRoadmapAction({ areaId: plan.area.id, sprintId: plan.sprint.id }))
              }
            >
              Onaya gönder
            </button>
            {roadmap.steps.length === 0 && <span className="muted">Önce en az bir kart ekle.</span>}
          </div>
        )}
        <ErrorLine error={submit.error} />
      </section>
    </div>
  );
}

/* ------------------------------ Hedefler ------------------------------ */

function GoalList({ plan }: { plan: AreaPlan }) {
  const [editing, setEditing] = useState<string | null>(null);
  return (
    <>
      {plan.goals.length === 0 ? (
        <p className="muted">Bu sprint için henüz hedef yok.</p>
      ) : (
        <ul className={styles.list}>
          {plan.goals.map((g) => (
            <li key={g.id} className={styles.item}>
              {editing === g.id ? (
                <GoalForm
                  key={g.id}
                  areaId={plan.area.id}
                  sprintId={plan.sprint.id}
                  goal={g}
                  onDone={() => setEditing(null)}
                />
              ) : (
                <GoalView goal={g} canEdit={plan.canEdit} onEdit={() => setEditing(g.id)} />
              )}
            </li>
          ))}
        </ul>
      )}
      {plan.canEdit && editing !== "new" && (
        <div className={styles.actions}>
          <button type="button" className="btn-line" onClick={() => setEditing("new")}>
            Hedef ekle
          </button>
        </div>
      )}
      {plan.canEdit && editing === "new" && (
        <GoalForm areaId={plan.area.id} sprintId={plan.sprint.id} onDone={() => setEditing(null)} />
      )}
    </>
  );
}

function GoalView({ goal, canEdit, onEdit }: { goal: GoalRow; canEdit: boolean; onEdit: () => void }) {
  const { pending, error, act } = useAct();
  const [confirming, setConfirming] = useState(false);
  return (
    <>
      <p className={styles.itemTitle}>{goal.title}</p>
      {goal.requirements && <p className={styles.text}>{goal.requirements}</p>}
      {canEdit && (
        <div className={styles.actions}>
          <button type="button" className="btn-line" onClick={onEdit} disabled={pending}>
            Düzenle
          </button>
          {!confirming && (
            <button type="button" className="btn-ghost" onClick={() => setConfirming(true)} disabled={pending}>
              Sil
            </button>
          )}
        </div>
      )}
      {confirming && (
        <div className="notice" role="group" aria-label="Silme onayı">
          <p className={styles.text}>Bu hedef silinecek; bağlı basamaklar hedefsiz kalır.</p>
          <div className={styles.actions}>
            <button
              type="button"
              className="btn-line"
              disabled={pending}
              onClick={() => act(() => deleteGoalAction({ goalId: goal.id }), () => setConfirming(false))}
            >
              Evet, sil
            </button>
            <button type="button" className="btn-ghost" onClick={() => setConfirming(false)} disabled={pending}>
              Vazgeç
            </button>
          </div>
        </div>
      )}
      <ErrorLine error={error} />
    </>
  );
}

function GoalForm({
  areaId,
  sprintId,
  goal,
  onDone,
}: {
  areaId: string;
  sprintId: string;
  goal?: GoalRow;
  onDone: () => void;
}) {
  const { pending, error, fields, act } = useAct();
  const [title, setTitle] = useState(goal?.title ?? "");
  const [requirements, setRequirements] = useState(goal?.requirements ?? "");
  const uid = goal?.id ?? "new-goal";
  return (
    <form
      className={styles.form}
      onSubmit={(e) => {
        e.preventDefault();
        act(
          () =>
            goal
              ? updateGoalAction({ goalId: goal.id, title, requirements })
              : createGoalAction({ areaId, sprintId, title, requirements }),
          onDone,
        );
      }}
    >
      <div className="field">
        <label className="label" htmlFor={`${uid}-title`}>
          Hedef nedir
        </label>
        <input
          id={`${uid}-title`}
          className="input"
          value={title}
          maxLength={200}
          required
          onChange={(e) => setTitle(e.target.value)}
        />
        {fields.title && <span className="muted">{fields.title}</span>}
      </div>
      <div className="field">
        <label className="label" htmlFor={`${uid}-req`}>
          Ulaşmak için ne gerekir
        </label>
        <textarea
          id={`${uid}-req`}
          className="textarea"
          rows={3}
          maxLength={5000}
          value={requirements}
          onChange={(e) => setRequirements(e.target.value)}
        />
      </div>
      <div className={styles.actions}>
        <button type="submit" className="btn-solid" disabled={pending}>
          Kaydet
        </button>
        <button type="button" className="btn-ghost" onClick={onDone} disabled={pending}>
          Vazgeç
        </button>
      </div>
      <ErrorLine error={error} />
    </form>
  );
}


/* ------------------------------ Pano ------------------------------ */

type DragState = { id: string; dx: number; dy: number; row: number | null; lane: number | null };

function Board({ plan }: { plan: AreaPlan }) {
  const { roadmap, goals, canEdit } = plan;
  const steps = roadmap.steps;
  const [editing, setEditing] = useState<string | null>(null);
  const [adding, setAdding] = useState<number | null>(null);
  const [drag, setDrag] = useState<DragState | null>(null);
  const [announce, setAnnounce] = useState("");
  const dragRef = useRef<{ id: string; sx: number; sy: number; active: boolean; row: number | null; lane: number | null } | null>(
    null,
  );
  const move = useAct();
  useLiveRefresh(() => dragRef.current?.active === true);

  const lanes = Math.max(1, ...steps.map((s) => s.lane + 1));
  const rows = steps.length ? Math.max(...steps.map((s) => s.position)) + 1 : 0;
  const byCell = new Map<string, StepRow>();
  const byId = new Map<string, StepRow>();
  for (const s of steps) {
    byCell.set(`${s.position}:${s.lane}`, s);
    byId.set(s.id, s);
  }
  // Aynı koldaki ön koşula bağlanan çizgiler: araya düşen boş hücreler de çizgi taşır.
  const linked = new Set<string>();
  const vline = new Set<string>();
  for (const s of steps) {
    const p = s.prerequisiteStepId ? byId.get(s.prerequisiteStepId) : undefined;
    if (p && p.lane === s.lane) {
      linked.add(s.id);
      for (let r = p.position + 1; r < s.position; r++) vline.add(`${r}:${s.lane}`);
    }
  }

  const dragEnabled = canEdit && !!roadmap.id;
  const allTickets = steps.flatMap((s) => s.tickets);
  const drafts = allTickets.filter((t) => t.status === "draft");
  const activateAll = useAct();

  function moveTo(step: StepRow, row: number, lane: number) {
    if (row === step.position && lane === step.lane) return;
    move.act(
      () => moveStepAction({ stepId: step.id, row, lane }),
      () => setAnnounce(`${step.title} kartı taşındı.`),
    );
  }

  /** Aynı kolda aşağıdaki kartın üstüne bırakılırsa, onun arkasına girer. */
  function resolveRow(step: StepRow, row: number, lane: number) {
    const occupant = byCell.get(`${row}:${lane}`);
    if (occupant && occupant.id !== step.id && lane === step.lane && row > step.position) return row + 1;
    return row;
  }

  function cellAt(x: number, y: number) {
    for (const el of document.elementsFromPoint(x, y)) {
      if (!(el instanceof HTMLElement) || el.closest("[data-dragging]")) continue;
      const c = el.closest<HTMLElement>("[data-row]");
      if (c && c.dataset.row !== undefined && c.dataset.lane !== undefined) {
        return { row: Number(c.dataset.row), lane: Number(c.dataset.lane) };
      }
    }
    return null;
  }

  function gripProps(step: StepRow) {
    return {
      onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
        if (!dragEnabled || (e.pointerType === "mouse" && e.button !== 0)) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        dragRef.current = { id: step.id, sx: e.clientX, sy: e.clientY, active: false, row: null, lane: null };
      },
      onPointerMove: (e: React.PointerEvent<HTMLElement>) => {
        const d = dragRef.current;
        if (!d || d.id !== step.id) return;
        const dx = e.clientX - d.sx;
        const dy = e.clientY - d.sy;
        if (!d.active && Math.hypot(dx, dy) < 6) return;
        d.active = true;
        const t = cellAt(e.clientX, e.clientY);
        d.row = t?.row ?? null;
        d.lane = t?.lane ?? null;
        setDrag({ id: step.id, dx, dy, row: d.row, lane: d.lane });
      },
      onPointerUp: () => {
        const d = dragRef.current;
        dragRef.current = null;
        setDrag(null);
        if (d?.active && d.row !== null && d.lane !== null) moveTo(step, resolveRow(step, d.row, d.lane), d.lane);
      },
      onPointerCancel: () => {
        dragRef.current = null;
        setDrag(null);
      },
    };
  }

  function menuMoves(step: StepRow) {
    const inLane = steps.filter((s) => s.lane === step.lane).sort((a, b) => a.position - b.position);
    const prev = [...inLane].reverse().find((s) => s.position < step.position);
    const next = inLane.find((s) => s.position > step.position);
    return {
      up: prev ? () => moveTo(step, prev.position, step.lane) : step.position > 0 ? () => moveTo(step, step.position - 1, step.lane) : null,
      down: next ? () => moveTo(step, next.position + 1, step.lane) : null,
      left: step.lane > 0 ? () => moveTo(step, step.position, step.lane - 1) : null,
      right:
        step.lane === lanes - 1 && inLane.length === 1 ? null : () => moveTo(step, step.position, step.lane + 1),
    };
  }

  const showExtra = canEdit && steps.length > 0;
  const cols = lanes + (showExtra ? 1 : 0);
  const laneIdx = Array.from({ length: lanes }, (_, i) => i);
  const rowIdx = Array.from({ length: rows }, (_, i) => i);
  const over = (r: number, l: number) => drag && drag.row === r && drag.lane === l;

  return (
    <>
      {canEdit && drafts.length > 0 && (
        <div className={styles.actions}>
          <button
            type="button"
            className="btn-solid"
            disabled={activateAll.pending}
            onClick={() => activateAll.act(() => activateTicketsAction({ ticketIds: drafts.map((t) => t.id) }))}
          >
            Tümünü aktif et ({drafts.length})
          </button>
          <ErrorLine error={activateAll.error} />
        </div>
      )}
      <div className="sr-only" aria-live="polite" role="status">
        {announce}
      </div>
      <div className={styles.boardScroll} tabIndex={0} role="region" aria-label="Roadmap panosu">
        <div
          className={styles.board}
          style={{ gridTemplateColumns: `repeat(${cols}, var(--lane-w))` }}
        >
          {laneIdx.map((l) => (
            <div key={`h${l}`} className={styles.laneHead} style={{ gridRow: 1, gridColumn: l + 1 }}>
              {l === 0 ? "Ana kol" : `Kol ${l + 1}`}
            </div>
          ))}
          {showExtra && (
            <div className={`${styles.laneHead} ${styles.extraHead}`} style={{ gridRow: 1, gridColumn: lanes + 1 }}>
              Paralel kol
            </div>
          )}

          {rowIdx.map((r) =>
            laneIdx.map((l) => {
              const s = byCell.get(`${r}:${l}`);
              const prereq = s?.prerequisiteStepId ? byId.get(s.prerequisiteStepId) : undefined;
              return (
                <div
                  key={`c${r}:${l}`}
                  className={styles.cell}
                  style={{ gridRow: r + 2, gridColumn: l + 1 }}
                  data-row={r}
                  data-lane={l}
                  data-over={over(r, l) || undefined}
                  data-vline={vline.has(`${r}:${l}`) || undefined}
                  data-linked={(s && linked.has(s.id)) || undefined}
                >
                  {s &&
                    (editing === s.id ? (
                      <div className={`${styles.card} ${styles.cardEditing}`}>
                        <StepForm key={s.id} plan={plan} step={s} onDone={() => setEditing(null)} />
                      </div>
                    ) : (
                      <StepCard
                        step={s}
                        goalTitle={goals.find((g) => g.id === s.goalId)?.title ?? null}
                        branchFrom={prereq && prereq.lane !== s.lane ? prereq.title : null}
                        canEdit={canEdit}
                        grip={dragEnabled ? gripProps(s) : null}
                        dragging={drag?.id === s.id ? drag : null}
                        moves={menuMoves(s)}
                        onEdit={() => setEditing(s.id)}
                      />
                    ))}
                </div>
              );
            }),
          )}

          {showExtra &&
            rowIdx.map((r) => (
              <div
                key={`x${r}`}
                className={`${styles.cell} ${styles.extraCell}`}
                style={{ gridRow: r + 2, gridColumn: lanes + 1 }}
                data-row={r}
                data-lane={lanes}
                data-over={over(r, lanes) || undefined}
              />
            ))}

          {canEdit &&
            (steps.length === 0 ? [0] : [...laneIdx, ...(showExtra ? [lanes] : [])]).map((l) => (
              <div
                key={`a${l}`}
                className={styles.addCell}
                style={{ gridRow: rows + 2, gridColumn: l + 1 }}
                data-row={rows}
                data-lane={l}
                data-over={over(rows, l) || undefined}
              >
                {adding === l ? (
                  <AddStepForm plan={plan} lane={l} onDone={() => setAdding(null)} />
                ) : (
                  <button
                    type="button"
                    className={`btn-line ${styles.addBtn}`}
                    onClick={() => setAdding(l)}
                    aria-label={l === lanes && steps.length > 0 ? "Yeni paralel kola kart ekle" : `${l === 0 ? "Ana kola" : `${l + 1}. kola`} kart ekle`}
                  >
                    + Kart ekle
                  </button>
                )}
              </div>
            ))}

          {rows === 0 && !canEdit && (
            <p className="muted" style={{ gridRow: 2, gridColumn: 1 }}>
              Henüz kart yok.
            </p>
          )}
        </div>
      </div>
      <ErrorLine error={move.error} />
    </>
  );
}

type Moves = { up: (() => void) | null; down: (() => void) | null; left: (() => void) | null; right: (() => void) | null };

function StepCard({
  step,
  goalTitle,
  branchFrom,
  canEdit,
  grip,
  dragging,
  moves,
  onEdit,
}: {
  step: StepRow;
  goalTitle: string | null;
  branchFrom: string | null;
  canEdit: boolean;
  grip: React.HTMLAttributes<HTMLElement> | null;
  dragging: DragState | null;
  moves: Moves;
  onEdit: () => void;
}) {
  const { pending, error, act } = useAct();
  const [menu, setMenu] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const titleId = `card-${step.id}`;
  const arrows: { key: keyof Moves; label: string; mark: string }[] = [
    { key: "up", label: "Yukarı taşı", mark: "↑" },
    { key: "down", label: "Aşağı taşı", mark: "↓" },
    { key: "left", label: "Sola taşı", mark: "←" },
    { key: "right", label: "Sağa taşı", mark: "→" },
  ];

  return (
    <article
      className={styles.card}
      aria-labelledby={titleId}
      data-dragging={dragging ? "" : undefined}
      data-branch={branchFrom ? "" : undefined}
      style={dragging ? { transform: `translate(${dragging.dx}px, ${dragging.dy}px)` } : undefined}
    >
      <div className={styles.cardHead}>
        {grip && (
          <span className={styles.grip} aria-hidden="true" {...grip}>
            ⋮⋮
          </span>
        )}
        <h3 id={titleId} className={styles.cardTitle}>
          {step.title}
        </h3>
        {step.copies > 1 && (
          <span className="badge" aria-label={`${step.copies} kopya`}>
            ×{step.copies}
          </span>
        )}
      </div>
      {branchFrom && <p className={styles.branchNote}>Dal: «{branchFrom}» işinden sonra, paralel</p>}
      {step.description && <p className={styles.cardDesc}>{step.description}</p>}
      {goalTitle && <span className="chip">Hedef: {goalTitle}</span>}

      {step.tickets.length > 0 && (
        <ul className={styles.tickets} aria-label="Ticket'lar">
          {step.tickets.map((t) => (
            <li key={t.id}>
              <TicketItem ticket={t} canEdit={canEdit} />
            </li>
          ))}
        </ul>
      )}

      {canEdit && (
        <div className={styles.cardFoot}>
          <div className={styles.copies} role="group" aria-label={`${step.title}: kopya sayısı`}>
            {step.copies > 1 && (
              <button
                type="button"
                className={styles.iconBtn}
                aria-label="Kopyayı azalt"
                disabled={pending}
                onClick={() => act(() => setStepCopiesAction({ stepId: step.id, copies: step.copies - 1 }))}
              >
                −
              </button>
            )}
            <button
              type="button"
              className={styles.iconBtn}
              aria-label="Kopyayı artır"
              disabled={pending || step.copies >= 20}
              onClick={() => act(() => setStepCopiesAction({ stepId: step.id, copies: step.copies + 1 }))}
            >
              +
            </button>
          </div>
          <button
            type="button"
            className={`btn-ghost ${styles.menuBtn}`}
            aria-expanded={menu}
            aria-controls={`${titleId}-menu`}
            onClick={() => setMenu((m) => !m)}
          >
            Menü
          </button>
        </div>
      )}

      {canEdit && menu && (
        <div id={`${titleId}-menu`} className={styles.menu}>
          <div className={styles.arrows} role="group" aria-label={`${step.title}: taşı`}>
            {arrows.map((a) => (
              <button
                key={a.key}
                type="button"
                className={styles.iconBtn}
                aria-label={a.label}
                disabled={pending || !moves[a.key]}
                onClick={() => moves[a.key]?.()}
              >
                {a.mark}
              </button>
            ))}
          </div>
          <div className={styles.actions}>
            <button type="button" className="btn-line" onClick={onEdit} disabled={pending}>
              Düzenle
            </button>
            {!confirming && (
              <button type="button" className="btn-ghost" onClick={() => setConfirming(true)} disabled={pending}>
                Sil
              </button>
            )}
          </div>
          {confirming && (
            <div className="notice" role="group" aria-label="Silme onayı">
              <p className={styles.text}>
                Bu kart silinecek; kimse almamış ticket&apos;ları iptal edilir. Onaylı roadmap ise yeniden onaya gider.
              </p>
              <div className={styles.actions}>
                <button
                  type="button"
                  className="btn-line"
                  disabled={pending}
                  onClick={() => act(() => deleteStepAction({ stepId: step.id }), () => setConfirming(false))}
                >
                  Evet, sil
                </button>
                <button type="button" className="btn-ghost" onClick={() => setConfirming(false)} disabled={pending}>
                  Vazgeç
                </button>
              </div>
            </div>
          )}
        </div>
      )}
      <ErrorLine error={error} />
    </article>
  );
}

/** Kart içindeki bir ticket: durum çipi (ticket sayfasına bağlı), kişi ve yönetici işlemleri. */
function TicketItem({ ticket: t, canEdit }: { ticket: StepTicket; canEdit: boolean }) {
  const { pending, error, act } = useAct();
  const [confirming, setConfirming] = useState(false);
  const unassigned = t.status === "draft" || t.status === "available" || t.status === "returned_to_pool";
  const inPool = t.status === "available" || t.status === "returned_to_pool";
  return (
    <div className={styles.ticket}>
      <Link href={`/ticket/${t.id}`} className={styles.ticketLink}>
        <TicketStateChip status={t.status} takeable={t.takeable} blockedCount={t.blockedCount} short />
        <span className={styles.who}>{t.assigneeName ?? "Kimse yok"}</span>
      </Link>
      {canEdit && unassigned && (
        <div className={styles.ticketActs}>
          {t.status === "draft" && (
            <button
              type="button"
              className="btn-line"
              disabled={pending}
              onClick={() => act(() => activateTicketsAction({ ticketIds: [t.id] }))}
            >
              Aktif et
            </button>
          )}
          {inPool && (
            <button
              type="button"
              className="btn-line"
              disabled={pending}
              onClick={() => act(() => unpublishTicketAction({ ticketId: t.id }))}
            >
              Havuzdan çek
            </button>
          )}
          {confirming ? (
            <>
              <button
                type="button"
                className="btn-line"
                disabled={pending}
                onClick={() => act(() => cancelTicketAction({ ticketId: t.id }), () => setConfirming(false), () => setConfirming(false))}
              >
                Evet, çıkar
              </button>
              <button type="button" className="btn-ghost" disabled={pending} onClick={() => setConfirming(false)}>
                Vazgeç
              </button>
            </>
          ) : (
            <button type="button" className="btn-ghost" disabled={pending} onClick={() => setConfirming(true)}>
              Çıkar
            </button>
          )}
        </div>
      )}
      <ErrorLine error={error} />
    </div>
  );
}

function GoalSelect({
  id,
  goals,
  value,
  onChange,
}: {
  id: string;
  goals: GoalRow[];
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div className="field">
      <label className="label" htmlFor={id}>
        Bağlı hedef (isteğe bağlı)
      </label>
      <select id={id} className="select" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">Hedef seçilmedi</option>
        {goals.map((g) => (
          <option key={g.id} value={g.id}>
            {g.title}
          </option>
        ))}
      </select>
    </div>
  );
}

function StepForm({ plan, step, onDone }: { plan: AreaPlan; step: StepRow; onDone: () => void }) {
  const { pending, error, fields, act } = useAct();
  const [title, setTitle] = useState(step.title);
  const [description, setDescription] = useState(step.description);
  const [goalId, setGoalId] = useState(step.goalId ?? "");
  const uid = `edit-${step.id}`;
  return (
    <form
      className={styles.form}
      onSubmit={(e) => {
        e.preventDefault();
        act(() => updateStepAction({ stepId: step.id, title, description, goalId: goalId || null }), onDone);
      }}
    >
      <div className="field">
        <label className="label" htmlFor={`${uid}-title`}>
          Başlık
        </label>
        <input
          id={`${uid}-title`}
          className="input"
          value={title}
          maxLength={200}
          required
          onChange={(e) => setTitle(e.target.value)}
        />
        {fields.title && <span className="muted">{fields.title}</span>}
      </div>
      <div className="field">
        <label className="label" htmlFor={`${uid}-desc`}>
          Açıklama
        </label>
        <textarea
          id={`${uid}-desc`}
          className="textarea"
          rows={3}
          maxLength={5000}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </div>
      <GoalSelect id={`${uid}-goal`} goals={plan.goals} value={goalId} onChange={setGoalId} />
      <div className={styles.actions}>
        <button type="submit" className="btn-solid" disabled={pending}>
          Kaydet
        </button>
        <button type="button" className="btn-ghost" onClick={onDone} disabled={pending}>
          Vazgeç
        </button>
      </div>
      <ErrorLine error={error} />
    </form>
  );
}

function AddStepForm({ plan, lane, onDone }: { plan: AreaPlan; lane: number; onDone: () => void }) {
  const { pending, error, fields, act } = useAct();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [goalId, setGoalId] = useState("");
  const uid = `add-${lane}`;
  return (
    <form
      className={styles.form}
      aria-label="Kart ekle"
      onSubmit={(e) => {
        e.preventDefault();
        act(
          () =>
            addStepAction({
              areaId: plan.area.id,
              sprintId: plan.sprint.id,
              title,
              description,
              goalId: goalId || null,
              lane,
            }),
          onDone,
        );
      }}
    >
      <div className="field">
        <label className="label" htmlFor={`${uid}-title`}>
          Başlık
        </label>
        <input
          id={`${uid}-title`}
          className="input"
          value={title}
          maxLength={200}
          required
          onChange={(e) => setTitle(e.target.value)}
        />
        {fields.title && <span className="muted">{fields.title}</span>}
      </div>
      <div className="field">
        <label className="label" htmlFor={`${uid}-desc`}>
          Açıklama
        </label>
        <textarea
          id={`${uid}-desc`}
          className="textarea"
          rows={3}
          maxLength={5000}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </div>
      <GoalSelect id={`${uid}-goal`} goals={plan.goals} value={goalId} onChange={setGoalId} />
      <div className={styles.actions}>
        <button type="submit" className="btn-solid" disabled={pending}>
          Ekle
        </button>
        <button type="button" className="btn-ghost" onClick={onDone} disabled={pending}>
          Vazgeç
        </button>
      </div>
      <ErrorLine error={error} />
    </form>
  );
}
