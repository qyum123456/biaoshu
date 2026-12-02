export const COMPANY_FOLDER_KIND = 'company';
export const PROJECT_TENDER_FOLDER_KIND = 'project_tender';

export function isProjectTenderKnowledgeFolder(folder: { kind?: string | null } | null | undefined): boolean {
  return String(folder?.kind || '') === PROJECT_TENDER_FOLDER_KIND;
}

export function isCompanyKnowledgeFolder(folder: { kind?: string | null } | null | undefined): boolean {
  return !isProjectTenderKnowledgeFolder(folder);
}
