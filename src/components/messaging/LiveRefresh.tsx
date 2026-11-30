"use client";
import { useDebouncedRefresh } from "@/components/plan/useLiveRefresh";

/**
 * Mesaj olaylarında / yeniden bağlanınca sunucu verisini yeniler (debounce, gizli sekmede bekler).
 * `onReady={false}`: yeniden bağlanmayı başka bir yenileyici (ör. ana sayfadaki şema) zaten karşılıyorsa çift yenilemeyi önler.
 */
export function LiveRefresh({ onReady = true }: { onReady?: boolean }) {
  useDebouncedRefresh((e) => e.kind === "message" || (onReady && e.kind === "ready"));
  return null;
}
