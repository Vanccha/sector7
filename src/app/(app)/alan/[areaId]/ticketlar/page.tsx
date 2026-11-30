import { redirect } from "next/navigation";

/** Kart = ticket: ticket'lar panodaki kartların ayrıntısında. Eski adres panoya yönlenir (sprint korunur). */
export default async function TicketsPage({
  params,
  searchParams,
}: {
  params: Promise<{ areaId: string }>;
  searchParams: Promise<{ sprint?: string | string[] }>;
}) {
  const { areaId } = await params;
  const sp = await searchParams;
  const sprint = Array.isArray(sp.sprint) ? sp.sprint[0] : sp.sprint;
  redirect(`/alan/${areaId}${sprint && /^[0-9a-f-]{36}$/i.test(sprint) ? `?sprint=${sprint}` : ""}`);
}
