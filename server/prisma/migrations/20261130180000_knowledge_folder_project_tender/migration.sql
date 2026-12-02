-- Distinguish company knowledge folders from per-project tender-document knowledge bases.
-- Existing folders default to kind=company and remain selectable as enterprise materials.
-- PostgreSQL allows multiple NULLs in a unique (kind, project_id) pair, so company folders stay many-to-none.

ALTER TABLE "knowledge_folders" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'company';
ALTER TABLE "knowledge_folders" ADD COLUMN "project_id" INTEGER;

CREATE INDEX "knowledge_folders_kind_project_id_idx" ON "knowledge_folders"("kind", "project_id");

CREATE UNIQUE INDEX "knowledge_folders_kind_project_id_key" ON "knowledge_folders"("kind", "project_id");
