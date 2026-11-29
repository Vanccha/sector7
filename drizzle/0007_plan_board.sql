ALTER TABLE "roadmap_steps" ADD COLUMN "lane" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "roadmap_steps" ADD COLUMN "copies" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
-- Mevcut basamaklar ana kola (lane=0) alınır; satırlar eski sıraya göre 0..n-1'e sıkıştırılır.
UPDATE "roadmap_steps" s SET "position" = r.rn FROM (
  SELECT "id", (row_number() OVER (PARTITION BY "roadmap_id" ORDER BY "position", "created_at", "id") - 1) AS rn
  FROM "roadmap_steps"
) r WHERE s."id" = r."id";--> statement-breakpoint
CREATE UNIQUE INDEX "roadmap_steps_cell_uq" ON "roadmap_steps" USING btree ("roadmap_id","position","lane");--> statement-breakpoint
ALTER TABLE "roadmap_steps" DROP COLUMN "after_previous";
