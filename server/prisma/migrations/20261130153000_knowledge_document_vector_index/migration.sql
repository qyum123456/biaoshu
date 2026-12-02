-- Per-document vector index status. Document parse success is independent of
-- whether embeddings were written. This table is updated by automatic indexing
-- and by "重建已有知识库向量索引". It does not touch bid / technical-plan tables.

CREATE TABLE "knowledge_document_vector_index" (
    "document_id" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'idle',
    "indexed_count" INTEGER NOT NULL DEFAULT 0,
    "skipped_count" INTEGER NOT NULL DEFAULT 0,
    "failed_count" INTEGER NOT NULL DEFAULT 0,
    "deleted_count" INTEGER NOT NULL DEFAULT 0,
    "model_name" TEXT NOT NULL DEFAULT '',
    "last_success_at" TIMESTAMP(3),
    "last_failed_at" TIMESTAMP(3),
    "last_attempt_at" TIMESTAMP(3),
    "error" TEXT NOT NULL DEFAULT '',
    "message" TEXT NOT NULL DEFAULT '',
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "knowledge_document_vector_index_pkey" PRIMARY KEY ("document_id")
);

CREATE INDEX "knowledge_document_vector_index_status_idx" ON "knowledge_document_vector_index"("status");
