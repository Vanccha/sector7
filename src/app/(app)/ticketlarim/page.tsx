import { redirect } from "next/navigation";

/** Ticket'larım artık ana sayfada; eski adres büyütülmüş paneli açar. */
export default function MyTicketsPage() {
  redirect("/?ac=ticketlar");
}
