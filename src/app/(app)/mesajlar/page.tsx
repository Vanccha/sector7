import { redirect } from "next/navigation";

/** Mesaj listesi artık ana sayfada; eski adres (ör. sohbetten "← Mesajlar") büyütülmüş paneli açar. */
export default function MesajlarPage() {
  redirect("/?ac=mesajlar");
}
