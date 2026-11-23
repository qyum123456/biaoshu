CREATE TABLE "bid_documents" (
    "document_id" TEXT NOT NULL,
    "project_id" INTEGER NOT NULL,
    "current_version" INTEGER NOT NULL DEFAULT 1,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "created_by" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "bid_documents_pkey" PRIMARY KEY ("document_id")
);

CREATE TABLE "bid_document_versions" (
    "id" TEXT NOT NULL,
    "document_id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "schema_version" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "snapshot" JSONB NOT NULL,
    "created_by" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "bid_document_versions_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "bid_documents_project_id_updated_at_idx" ON "bid_documents"("project_id", "updated_at" DESC);
CREATE UNIQUE INDEX "bid_document_versions_document_id_version_key" ON "bid_document_versions"("document_id", "version");
CREATE INDEX "bid_document_versions_document_id_created_at_idx" ON "bid_document_versions"("document_id", "created_at");

ALTER TABLE "bid_documents" ADD CONSTRAINT "bid_documents_project_id_fkey"
    FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "bid_document_versions" ADD CONSTRAINT "bid_document_versions_document_id_fkey"
    FOREIGN KEY ("document_id") REFERENCES "bid_documents"("document_id") ON DELETE CASCADE ON UPDATE CASCADE;
