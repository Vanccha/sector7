"use client";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { useLiveEvents } from "@/components/realtime/live";
import type { ClientEvent } from "@/lib/contracts/realtime";

/**
 * Canlı yenileme için tek yardımcı: `accept(e)` true dönen olaylarda `router.refresh()` çağırır.
 * - ~2,5 sn debounce (olay fırtınası tek yenileme olur);
 * - sekme gizliyken yenilemez; görünür olunca bekleyen varsa bir kez yeniler;
 * - `busy()` true ise (ör. sürükleme) yenileme ertelenir.
 * `router.refresh()` istemci yönlendirici önbelleğini sıfırladığı için gereksiz yenileme pahalıdır.
 */
export function useDebouncedRefresh(
  accept: (e: ClientEvent) => boolean,
  busy?: () => boolean,
  delay = 2500,
) {
  const router = useRouter();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef(false);
  const busyRef = useRef(busy);
  const acceptRef = useRef(accept);
  useEffect(() => {
    busyRef.current = busy;
    acceptRef.current = accept;
  });

  const flush = useRef<() => void>(() => {});
  useEffect(() => {
    flush.current = () => {
      timer.current = null;
      if (!pending.current) return;
      if (document.visibilityState === "hidden") return; // görünür olunca yenilenir
      if (busyRef.current?.()) {
        timer.current = setTimeout(() => flush.current(), 500);
        return;
      }
      pending.current = false;
      router.refresh();
    };
  }, [router]);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== "visible" || !pending.current) return;
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => flush.current(), 0);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  useLiveEvents((e) => {
    if (!acceptRef.current(e)) return;
    pending.current = true;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => flush.current(), delay);
  });
}

/** Tüm alanların ticket olaylarında (ve yeniden bağlanınca) yeniler: /sema, yönetim paneli. */
export function useLiveRefreshAll() {
  useDebouncedRefresh((e) => e.kind === "tickets" || e.kind === "ready");
}

/**
 * Pano / ticket listesi / takip: yalnız kendi alanının ticket olaylarında (ve yeniden bağlanınca) yeniler.
 * `areaId` verilmezse `/alan/[areaId]/…` rota parametresinden alınır.
 */
export function useLiveRefresh(busy?: () => boolean, areaId?: string) {
  const params = useParams<{ areaId?: string }>();
  const mine = areaId ?? params?.areaId;
  useDebouncedRefresh(
    (e) => e.kind === "ready" || (e.kind === "tickets" && (!mine || e.areaId === mine)),
    busy,
  );
}
