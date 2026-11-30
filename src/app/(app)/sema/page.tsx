import { redirect } from "next/navigation";

/** Şema artık ana sayfada; eski adres büyütülmüş paneli açar. */
export default function SemaPage() {
  redirect("/?ac=sema");
}
