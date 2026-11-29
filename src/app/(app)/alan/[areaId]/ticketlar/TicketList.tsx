"use client";
import Link from "next/link";
import { TicketStateChip } from "@/components/plan/TicketStateChip";
import { useLiveRefresh } from "@/components/plan/useLiveRefresh";
import type { TicketRow, TicketStatus } from "@/lib/contracts/plan";
import styles from "./TicketList.module.css";

const GROUPS: { id: string; label: string; empty: string; statuses: TicketStatus[] }[] = [
  { id: "draft", label: "Taslak", empty: "Taslak ticket yok.", statuses: ["draft"] },
  { id: "pool", label: "Havuzda", empty: "Havuzda ticket yok.", statuses: ["available", "returned_to_pool"] },
  {
    id: "going",
    label: "Sürmekte",
    empty: "Sürmekte olan ticket yok.",
    statuses: ["offered", "taken", "extension_pending", "withdrawal_pending"],
  },
  { id: "done", label: "Teslim / değerlendirildi", empty: "Teslim edilen ticket yok.", statuses: ["submitted", "evaluated"] },
  { id: "cancelled", label: "İptal", empty: "", statuses: ["cancelled"] },
];

/** Salt liste: ticket'lar durumlarına göre gruplanır; işlemler panodan yapılır. */
export function TicketList({ tickets }: { tickets: TicketRow[] }) {
  useLiveRefresh();
  return (
    <>
      {GROUPS.map((g) => {
        const items = tickets.filter((t) => g.statuses.includes(t.status));
        if (g.id === "cancelled" && items.length === 0) return null;
        return (
          <section key={g.id} className={styles.section} aria-labelledby={`${g.id}-h`}>
            <h2 id={`${g.id}-h`} className="h-wide" style={{ margin: 0, fontSize: 18 }}>
              {g.label} <span className="count">{items.length}</span>
            </h2>
            {items.length === 0 ? (
              <p className={`cut-panel ${styles.empty}`}>{g.empty}</p>
            ) : (
              <ul className={styles.grid}>
                {items.map((t) => (
                  <li key={t.id}>
                    <TicketCard ticket={t} />
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}
    </>
  );
}

function TicketCard({ ticket: t }: { ticket: TicketRow }) {
  const waiting = t.blockedBy.length > 0;
  return (
    <article
      className={`chip ${styles.card} ${t.status === "cancelled" ? styles.cancelled : ""}`}
      aria-labelledby={`t-${t.id}-h`}
    >
      <h3 id={`t-${t.id}-h`} className={`chip-title ${styles.title}`}>
        <Link href={`/ticket/${t.id}`} className={styles.link}>
          {t.title}
        </Link>
      </h3>
      <div className="chip-row">
        <TicketStateChip status={t.status} takeable={t.takeable} blockedCount={t.blockedBy.length} />
      </div>
      {t.description && <p className={styles.desc}>{t.description}</p>}
      {waiting && t.status !== "cancelled" && (
        <div>
          <span className="muted" style={{ fontSize: 13 }}>
            Şunların teslimini bekliyor:
          </span>
          <ul className={styles.waits}>
            {t.blockedBy.map((b) => (
              <li key={b.id}>
                <Link href={`/ticket/${b.id}`}>
                  {b.title} · {b.areaName}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
      {!waiting && t.prerequisites.length > 0 && t.status !== "cancelled" && (
        <span className="muted" style={{ fontSize: 13 }}>
          Ön koşulları tamam.
        </span>
      )}
    </article>
  );
}
