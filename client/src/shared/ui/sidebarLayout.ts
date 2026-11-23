export type SidebarLayout = 'classic' | 'compact';

export const SIDEBAR_LAYOUT_KEY = 'yibiao_sidebar_layout';
export const SIDEBAR_LAYOUT_EVENT = 'yibiao-sidebar-layout';

export function readSidebarLayout(): SidebarLayout {
  try {
    return window.localStorage.getItem(SIDEBAR_LAYOUT_KEY) === 'compact' ? 'compact' : 'classic';
  } catch {
    return 'classic';
  }
}

export function writeSidebarLayout(layout: SidebarLayout): void {
  try {
    window.localStorage.setItem(SIDEBAR_LAYOUT_KEY, layout);
  } catch {
    // 浏览器禁用存储时只更新当前页面。
  }
  window.dispatchEvent(new CustomEvent<SidebarLayout>(SIDEBAR_LAYOUT_EVENT, { detail: layout }));
}
