-- Knowledge-item embeddings for vector recall (pgvector).
-- Requires the pgvector extension to be installed on the Postgres host
-- (CREATE EXTENSION needs the vector.control file; being a superuser is not enough
-- if the package is missing). Do not apply this migration until `CREATE EXTENSION vector`
-- succeeds. This migration does not touch bid / technical-plan tables.

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE "knowledge_item_embeddings" (
    "id" TEXT NOT NULL,
    "document_id" TEXT NOT NULL,
    "item_id" TEXT NOT NULL,
    "folder_id" TEXT,
    "composite_id" TEXT NOT NULL,
    "content_hash" TEXT NOT NULL,
    "model_name" TEXT NOT NULL,
    "dimension" INTEGER NOT NULL,
    "embedding" vector(1024) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "knowledge_item_embeddings_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "knowledge_item_embeddings_document_id_item_id_key" ON "knowledge_item_embeddings"("document_id", "item_id");
CREATE INDEX "knowledge_item_embeddings_document_id_idx" ON "knowledge_item_embeddings"("document_id");
CREATE INDEX "knowledge_item_embeddings_model_dim_idx" ON "knowledge_item_embeddings"("model_name", "dimension");
CREATE INDEX "knowledge_item_embeddings_embedding_hnsw" ON "knowledge_item_embeddings" USING hnsw ("embedding" vector_cosine_ops);

CREATE TABLE "vector_index_meta" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "model_name" TEXT NOT NULL DEFAULT '',
    "dimension" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'idle',
    "message" TEXT NOT NULL DEFAULT '',
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "vector_index_meta_pkey" PRIMARY KEY ("id")
);
