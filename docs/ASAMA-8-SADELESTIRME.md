# Aşama 8 — Plan akışını sadeleştirme (2026-11-29)

Geliştirici isteği: süreç gereksiz çok aşamalı. Bağımlılıklar sekmesi kalkar; alan planı kartlı bir panoya döner; her kart bir ticket'tır; roadmap onaylanınca ticket'lar kendiliğinden doğrudan havuza girer; yöneticiye yalnız "pasife al / iptal" kalır.

## Yeni akış

1. Alan yöneticisi `/alan/[areaId]` panosunda kart ekler (kart = roadmap basamağı = iş).
2. Kartlar **yukarıdan aşağı** sıralıdır: bir kart, aynı koldaki üstündeki kart bitince açılır.
3. Paralel iş: kart **sağa kaydırılır** (yeni kol). O kol da kendi içinde yukarıdan aşağı ilerler.
4. Kartın yanındaki **+** ile kopya sayısı artar (aynı iş N kişiye): onayda N ayrı ticket açılır; aynı kişi aynı kartın iki kopyasını alamaz.
5. "Onaya gönder" → ana yönetici onaylar → **ticket'lar doğrudan havuza (aktif) kendiliğinden girer, bağımlılıklar panodan kurulur** (ön koşulu bitmemiş olan havuzda bekler, alınamaz).
6. Yönetici ticket başına: **Pasife al** (havuzdaki, kimse almamış ticket → pasif/`draft`; havuzdan çıkar) ve **İptal** (kimse almamış ticket; kartın kopyası 1 düşer, en az 0). Pasif ticket'ta **Aktife al** ve **İptal**. "Aktif et" adımı ve "Tümünü aktif et" kalktı.

Kaldırılanlar: `/alan/[areaId]/bagimliliklar` (React Flow bağımlılık editörü), "ticket'lara böl" adımı, elle ticket oluşturma, basamak ilişkisi (Paralel / Öncekinden sonra) ve sürükle-sırala. Ticket'lar sekmesi salt liste olarak kalır (durumlara göre gruplu, ticket sayfasına bağlantı). Hedefler ve Takip aynen kalır.

## Veri

`roadmap_steps` (göç 0007):
- `position` integer → artık **satır** (0 tabanlı, pano genelinde). Anlamı değişmedi, adı aynı kalır.
- `lane integer not null default 0` → **kol** (0 = ana kol, 1.. = paralel kollar).
- `copies integer not null default 1` → kopya sayısı (1..20).
- `after_previous` kaldırılır.
- Tek hücreye tek kart: `unique (roadmap_id, position, lane)`. Göç, mevcut basamakları lane=0'a, satırları 0..n-1'e sıkıştırır (eski `position` sırası korunur).

Satırlar ve kollar sunucuda **normalize** edilir: her işlemden sonra boş satır kalmaz (satırlar 0..n-1 yoğun), boş kol kalmaz (kollar 0..k-1 yoğun).

## Ön koşul kuralı (saf fonksiyon: `src/lib/roadmap-layout.ts`)

`prerequisiteStepId(steps, step)` — `(row r, lane l)` kartı için:
1. Aynı kolda `row < r` olan kart varsa → en büyük satırlısı.
2. Yoksa ve `l > 0` ise → ana kolda (lane 0) `row < r` olan en büyük satırlı kart (dallanma noktası).
3. Yoksa → ön koşul yok.

Ticket düzeyi: kartın her ticket'ı, ön koşul kartının **iptal edilmemiş her ticket'ına** bağlanır (tüm kopyalar bitmeden sonraki açılmaz). İptal edilen ön koşul engel olmaz (mevcut kural).

## Sunucu (`src/server/plan.ts`, `src/server/tickets.ts`)

Pano işlemleri (alan yöneticisi / ana yönetici, `canEdit`). **Onay kuralı (geliştirici kararı, 2026-11-29):** roadmap yalnız sprintte ilk kez oluşturulurken bir kez onaya gider. Onaylandıktan sonra pano değişiklikleri yeniden onay istemez: onaylı (`approved`) roadmap'te `addStep/updateStep/moveStep/setStepCopies/deleteStep` aynı transaction'da `syncRoadmapTickets` çalıştırır (yeni kart → havuza (`available`) ticket; pasife alınmış `draft` ticket'lar kendiliğinden aktif edilmez, kopya artış/azalışı, başlık güncelleme, kimse almamış ticket'ların bağlarının panodan yeniden kurulması). `roadmap.resubmit` denetimi artık yazılmaz (eski kayıtlar için etiket kalır). Taslak/geri gönderilmiş/onay bekleyen roadmap'te ticket yoktur, değişiklik serbesttir ve durum değişmez. Kilit sırası: önce roadmap satırı `FOR UPDATE`, sonra ticket satırları, sonra `ticket_dependencies` advisory kilidi.

Pano işlemleri:
- `addStep({ areaId, sprintId, title, description, goalId, lane })` → kolun en altına (kol yoksa yeni kol; `lane` en fazla mevcut kol sayısı).
- `updateStep({ stepId, title, description, goalId })` — aynen.
- `moveStep({ stepId, row, lane })` → hedef hücre doluysa o koldaki `>= row` kartlar bir aşağı kayar; sonra normalize. `lane` en fazla mevcut kol sayısı (yeni kol açar).
- `setStepCopies({ stepId, copies })` (1..20).
- `deleteStep({ stepId })` → kartın ticket'ları varsa: hepsi `draft/available/returned_to_pool/cancelled` ise iptal edilir ve `roadmap_step_id` null'lanır, kart silinir; başlamış ticket varsa hata ("Bu kartın işi başlamış; önce ticket'ı iptal et.").
- Kaldırılanlar: `reorderSteps`, `setStepRelation`.

Onay (`approveRoadmap`) ve onaylı roadmap'teki her pano işlemi aynı transaction'da roadmap'i ticket'larla **eşitler** (`syncRoadmapTickets`, ayrıca dışa açık):
- Her kart: iptal edilmemiş ticket sayısı < `copies` → eksik kadar `available` ticket (başlık = kart başlığı; kopya > 1 ise sona ` (2/3)` gibi ek). Fazlaysa fazlası, en yeniden başlayarak, kimse almamışsa (`draft/available/returned_to_pool`) iptal edilir; iptal edilemeyen fazlalık kalır.
- Kimse almamış (pasifler dahil) ticket'ların başlık/açıklaması karttan güncellenir.
- Kimse almamış ticket'ların ön koşulları silinip panodan yeniden kurulur (`pg_advisory_xact_lock` ile, `insertDependencyTx`, denetimde `auto: true`). Başlamış ticket'ların bağları elle değiştirilmez.
- Sprint, ticket'ın sprinti; alan, roadmap'in alanı. Denetim: `roadmap.approve` + `ticket.create` (auto).

Ticket işlemleri:
- `publishTickets({ ticketIds })` — yalnız pasif (`draft`) ticket'ı tekrar aktif eder (Aktife al).
- `pauseTicket({ ticketId })` — `available/returned_to_pool` → `draft` (Pasife al); teklif/alınmış ticket'ta INVALID_STATE; denetim `ticket.pause`; yetki alanı yöneten / ana yönetici.
- `cancelTicket({ ticketId })` — aynen (İptal). Karta bağlıysa kartın `copies` değeri 1 düşer (en az 0; tek kopyalı kart da iptal edilebilir); roadmap yeniden onaya düşmez. copies 0 kartın canlı ticket'ı yoktur, yeniden onayda ticket açılmaz; + ile 1'e çıkarılıp onaylanırsa açılır. `setStepCopies` en az 1 ister; 0 yalnız iptalle olur.
- UI'dan kaldırılan ama testlerin kullandığı servis fonksiyonları (`createTicket`, `createTicketsFromSteps`, `addDependency`, `removeDependency`) iç kullanım için kalabilir; action'ları ve ekranları kalkar. `setTicketPosition`, `searchPrereqCandidates` kalkar.

Havuz (`src/server/pool.ts`): kişinin aynı karttan (`roadmap_step_id`) üzerinde olan ya da daha önce teslim ettiği (status `offered/taken/extension_pending/withdrawal_pending/submitted/evaluated`, `assignee_id = kişi`) ticket'ı varsa o kartın diğer kopyaları ona düşmez.

## Sözleşme tipleri (`src/lib/contracts/plan.ts`)

```ts
export type StepTicket = {
  id: string;
  status: TicketStatus;
  /** Teklif edilen / alan kişi (varsa). */
  assigneeName: string | null;
  /** Havuzda ve ön koşulları bitmiş. */
  takeable: boolean;
  /** Bitmemiş ön koşul sayısı. */
  blockedCount: number;
};

export type StepRow = {
  id: string;
  /** Satır (0 tabanlı). */
  position: number;
  /** Kol (0 = ana kol). */
  lane: number;
  copies: number;
  title: string;
  description: string;
  goalId: string | null;
  /** Panodan hesaplanan ön koşul kartı (çizgi için). */
  prerequisiteStepId: string | null;
  /** İptal edilmemiş ticket'lar, oluşturulma sırasıyla. */
  tickets: StepTicket[];
};
```
`afterPrevious`, `ticket`, `ticketCount` kalkar. Girdi şemaları: `moveStepSchema { stepId, row: int>=0, lane: int 0..19 }`, `setStepCopiesSchema { stepId, copies: int 1..20 }`, `addStepSchema`'ya `lane: int 0..19 default 0`.

## Server action'lar

`src/app/(app)/alan/[areaId]/actions.ts`:
`createGoalAction`, `updateGoalAction`, `deleteGoalAction` (aynen), `addStepAction`, `updateStepAction`, `deleteStepAction`, `moveStepAction`, `setStepCopiesAction`, `submitRoadmapAction`, `activateTicketsAction({ ticketIds })`, `cancelTicketAction({ ticketId })`. Hepsi `input: unknown` alır, `ActionResult` döner, `/alan/[areaId]` yollarını yeniler.
`reorderStepsAction`, `setStepRelationAction` kalkar. `ticketlar/actions.ts` kalkar (ekran salt liste).

## Arayüz

- Pano: CSS grid, kollar sütun, satırlar yukarıdan aşağı. Kartlar arası dikey bağlantı çizgisi; paralel kolun ilk kartına ana koldan dal çizgisi (`prerequisiteStepId`'den). Düzenlenebilirken sağda boş "paralel kol" bırakma sütunu.
- Kart: başlık, kısa açıklama, hedef etiketi, `×N` kopya; yanında **+** (ve N>1 ise **−**); copies 0 ise "İptal edildi" notu, yalnız **+**; `×N` rozeti yalnız N>1. Onaydan sonra ticket çipleri (durum, kişi) ve Aktif et / İptal.
- Taşıma: sürükle-bırak (Pointer Events, dokunmatik) + klavye/mobil için kart menüsünde ↑ ↓ ← → düğmeleri. Aynı `moveStepAction`.
- Mobil önce: pano yatay kayar (sayfa değil, pano kabı); dokunma hedefleri ≥44px.
- Yönetim → Roadmap'ler: basamaklar satır/kol düzeninde salt okunur küçük pano (ya da "Satır 2 · Kol 1 · ×3" listesi); onay metni "Onaylarsan her kart ticket olarak havuza girer."
