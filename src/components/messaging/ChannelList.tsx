import Link from "next/link";
import { channelLink, type ChannelListView, type ChannelSummary } from "@/lib/contracts/messaging";
import styles from "@/app/(app)/mesajlar/Mesajlar.module.css";

const fmt = new Intl.DateTimeFormat("tr-TR", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Istanbul" });

function Row({ c, announce = false }: { c: ChannelSummary; announce?: boolean }) {
  return (
    <li>
      <Link href={channelLink(c.id)} className={`${styles.row} ${announce ? styles.announce : ""}`}>
        <span className={styles.name}>
          {c.name}
          <span className={styles.tags}>
            {c.archived ? <span className="badge">arşiv</span> : null}
          </span>
        </span>
        <span className={styles.side}>
          {c.unread > 0 ? (
            <span className={styles.unread} aria-label={`${c.unread} okunmamış mesaj`}>
              {c.unread > 99 ? "99+" : c.unread}
            </span>
          ) : null}
          {c.lastMessageAt ? <time dateTime={c.lastMessageAt}>{fmt.format(new Date(c.lastMessageAt))}</time> : <span>Mesaj yok</span>}
        </span>
      </Link>
    </li>
  );
}

/** Tüm kanallar: duyurular ve alan kanalları. (Ticket konuşmaları ticket sayfasında.) */
export function ChannelGroups({ v }: { v: ChannelListView }) {
  return (
    <>
      <section className={styles.group} aria-labelledby="g-ann">
        <h3 className="panel-h" id="g-ann">
          Duyurular
        </h3>
        <ul className={styles.list}>
          <Row c={v.announcement} announce />
        </ul>
      </section>

      <section className={styles.group} aria-labelledby="g-area">
        <h3 className="panel-h" id="g-area">
          Alan kanalları
        </h3>
        {v.areas.length === 0 ? (
          <p className={styles.empty}>Henüz alan kanalı yok.</p>
        ) : (
          <ul className={styles.list}>
            {v.areas.map((c) => (
              <Row key={c.id} c={c} />
            ))}
          </ul>
        )}
      </section>

    </>
  );
}

/** Ana sayfa özeti: duyurular + okunmamışı olan / en son konuşulan birkaç kanal. */
export function ChannelPreview({ v, limit = 4 }: { v: ChannelListView; limit?: number }) {
  const ts = (c: ChannelSummary) => (c.lastMessageAt ? Date.parse(c.lastMessageAt) : 0);
  const top = v.areas
    .filter((c) => !c.archived)
    .sort((a, b) => Number(b.unread > 0) - Number(a.unread > 0) || ts(b) - ts(a))
    .slice(0, limit);
  return (
    <ul className="home-list">
      <Row c={v.announcement} announce />
      {top.map((c) => (
        <Row key={c.id} c={c} />
      ))}
    </ul>
  );
}
