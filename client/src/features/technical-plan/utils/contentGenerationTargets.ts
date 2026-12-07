export {
  isContentGenerationTarget, isTemplateFillNode, collectLeafItems,
  collectContentGenerationLeaves, isOutlineDisplayTarget, visibleOutlineItems,
  outlineDisplayIds, outlineBody, nodeContent, stripInternalOfficialLocationDecorations, isWholeForm, sourceHeadingTitle,
  inferSectionType, sectionTypeLabel, isFillOnlySection, isProseWriteSection, isExpandableSection,
  hasSubstantiveSectionBody, isStructuralGroupContainer, isContentInventorySection,
  collectContentInventoryLeaves, countContentInventoryLeaves, isInventorySectionComplete,
  countCompletedContentInventoryLeaves, isContentInventoryIncomplete, displayContentSectionStatus, rollupContentTreeStatus,
} from '../../../../../shared/outlineContract.mjs';
export {
  buildSectionTitleMap,
  displaySectionTitle,
  humanizeContentTaskLog,
  resolveContentProgressView,
} from '../../../../../shared/contentProgressView.mjs';
