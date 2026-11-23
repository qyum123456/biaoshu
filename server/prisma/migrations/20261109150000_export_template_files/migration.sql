ALTER TABLE "export_templates"
  ADD COLUMN "templateFileName" TEXT,
  ADD COLUMN "templateFilePath" TEXT,
  ADD COLUMN "templateFileMimeType" TEXT,
  ADD COLUMN "templateFileSize" INTEGER;
