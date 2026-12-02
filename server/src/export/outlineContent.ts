// Helpers used by official-format Word export and preview to pass generated
// section text into the compiler without rewriting persisted markdown.
export function mergeOutlineWithSectionContent(
  outline: unknown,
  sections?: Record<string, { content?: string }> | null,
): unknown[] {
  if (!Array.isArray(outline)) return [];
  return outline.map((raw) => {
    if (!raw || typeof raw !== 'object') return raw;
    const item = raw as Record<string, unknown>;
    const id = String(item.id || '');
    // An explicitly cleared section must not resurrect an old outline body.
    const content = String(sections?.[id]?.content ?? item.content ?? '');
    const children = Array.isArray(item.children)
      ? mergeOutlineWithSectionContent(item.children, sections)
      : item.children;
    const next: Record<string, unknown> = { ...item, children };
    if (content) next.content = content;
    else delete next.content;
    return next;
  });
}

/** An empty allow-list would block every generated chapter; treat it as unset. */
export function resolveGeneratedAllowedTitles(titles: Iterable<string> | null | undefined): Set<string> | undefined {
  const resolved = new Set([...titles || []].map((title) => String(title || '').trim()).filter(Boolean));
  return resolved.size ? resolved : undefined;
}

export function outlineTitleHasBody(outline: unknown, title: string): boolean {
  const wanted = String(title || '').replace(/\s+/g, '').toLowerCase();
  if (!wanted || !Array.isArray(outline)) return false;
  const visit = (items: unknown[]): boolean => {
    for (const raw of items) {
      if (!raw || typeof raw !== 'object') continue;
      const item = raw as Record<string, unknown>;
      const current = String(item.title || '').replace(/\s+/g, '').toLowerCase();
      if (current === wanted && String(item.content || '').trim()) return true;
      if (Array.isArray(item.children) && visit(item.children)) return true;
    }
    return false;
  };
  return visit(outline);
}
