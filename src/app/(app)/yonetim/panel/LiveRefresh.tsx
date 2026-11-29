"use client";
import { useDebouncedRefresh } from "@/components/plan/useLiveRefresh";

/** Bildirim / ticket (tüm alanlar) / yeniden bağlanma olaylarında paneli yeniler (debounce, gizli sekmede bekler). */
export function LiveRefresh() {
  useDebouncedRefresh((e) => e.kind === "notification" || e.kind === "tickets" || e.kind === "ready");
  return null;
}
