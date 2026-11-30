import Link from "next/link";
import { Suspense } from "react";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { requirePageActor } from "@/lib/auth/session";
import { areas, sprints } from "@/db/schema";
import { SparkRequest } from "@/components/tickets/SparkRequest";
import { MyTicketsView } from "@/components/tickets/MyTicketsView";
import { TicketCardItem } from "@/components/tickets/shared";
import { ChannelGroups, ChannelPreview } from "@/components/messaging/ChannelList";
import { LiveRefresh } from "@/components/messaging/LiveRefresh";
import { ExpandPanel } from "@/components/shell/ExpandPanel";
import { MessageBadge } from "@/components/shell/CountBadge";
import { getMyTickets } from "@/server/pool";
import { getLiveMap } from "@/server/live-map";
import { listChannels } from "@/server/messaging";
import { listManageableAreas } from "@/server/plan-common";
import { LiveMapView } from "./sema/LiveMapView";

export const dynamic = "force-dynamic";

/**
 * Ana sayfa = çalışma alanı. Yönetim dışındaki her şey burada panel olarak durur;
 * panele tıklayınca tam ekrana büyür (`?ac=sema|ticketlar|mesajlar`).
 */
export default async function HomePage() {
  const actor = await requirePageActor();
  const showAreas = actor.isMainAdmin || actor.managedAreaIds.length > 0;
  const [view, map, channels, home, myAreas, closing] = await Promise.all([
    getMyTickets(db, actor),
    getLiveMap(db, actor),
    listChannels(db, actor),
    actor.homeAreaId
      ? db.select({ name: areas.name }).from(areas).where(eq(areas.id, actor.homeAreaId)).limit(1)
      : Promise.resolve([]),
    showAreas ? listManageableAreas(db, actor) : Promise.resolve([]),
    showAreas
      ? db.select({ id: sprints.id, name: sprints.name }).from(sprints).where(eq(sprints.status, "closing"))
      : Promise.resolve([]),
  ]);
  const homeName = home[0]?.name;

  return (
    <div className="page">
      {/* Şema canlı yenilemeyi (ticket + yeniden bağlanma) üstlenir; bu yalnız mesaj olaylarını ekler. */}
      <LiveRefresh onReady={false} />
      <h1 className="h-wide" style={{ margin: 0, fontSize: 26, lineHeight: 1.2 }}>
        Merhaba, {actor.name.split(" ")[0]}
      </h1>

      {closing.map((s) => (
        <Link
          key={s.id}
          href={`/sprint/${s.id}/kapanis`}
          className="notice notice--hot"
          style={{ display: "block", minHeight: 44, fontWeight: 600 }}
        >
          {s.name} kapanıyor — kararlarını ver
        </Link>
      ))}

      <div className="page-split">
        <div className="page-split__main">
          <Suspense>
            <ExpandPanel id="sema" title="Şema" clickToOpen>
              <LiveMapView map={map} />
            </ExpandPanel>
          </Suspense>

          <div className="home-grid">
            <Suspense>
              <ExpandPanel
                id="ticketlar"
                title="Ticket'larım"
                preview={
                  view.active.length === 0 ? (
                    <p className="empty-state">Şu an üstlendiğin bir ticket yok.</p>
                  ) : (
                    <ul className="home-list">
                      {view.active.slice(0, 3).map((t) => (
                        <li key={t.id}>
                          <TicketCardItem t={t} />
                        </li>
                      ))}
                    </ul>
                  )
                }
                full={<MyTicketsView view={view} />}
              />
            </Suspense>

            <Suspense>
              <ExpandPanel
                id="mesajlar"
                title="Mesajlar"
                aside={<MessageBadge />}
                preview={<ChannelPreview v={channels} />}
                full={<ChannelGroups v={channels} />}
              />
            </Suspense>
          </div>
        </div>

        <div className="page-split__side">
          <SparkRequest initial={view} />
          <section className="cut-panel" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <h2 className="panel-h">Ana alanın</h2>
            <p style={{ margin: 0 }}>{homeName ?? <span className="muted">Henüz atanmadı</span>}</p>
            <p className="muted" style={{ margin: 0, fontSize: 14 }}>
              Ticket&apos;ları ana alanın dışındaki alanlardan alırsın. Böylece birçok alanda yetkinlik kazanırsın.
            </p>
          </section>
          {myAreas.length > 0 && (
            <section className="cut-panel" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <h2 className="panel-h">Alanlarım</h2>
              <ul className="home-list">
                {myAreas.map((a) => (
                  <li key={a.id} style={{ display: "flex", alignItems: "stretch", gap: 8 }}>
                    <Link href={`/alan/${a.id}`} className="chip" style={{ flex: 1, minWidth: 0 }}>
                      <span className="chip-title">{a.name}</span>
                      <span className="chip-meta">Plan, ticket&apos;lar, bağımlılıklar</span>
                    </Link>
                    <Link href={`/alan/${a.id}/takip`} className="btn-line" style={{ alignSelf: "center" }}>
                      Takip
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
