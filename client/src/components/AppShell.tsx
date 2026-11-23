import * as Tooltip from '@radix-ui/react-tooltip';
import { useEffect, type ReactNode } from 'react';
import { getParentMenuItemBySection } from '../app/menuConfig';
import { useAuth } from '../shared/api/auth';
import type { SectionId } from '../shared/types/navigation';
import AppTopbar from './AppTopbar';
import Sidebar, { ProjectSwitcher } from './Sidebar';

interface AppShellProps {
  activeSection: SectionId;
  children: ReactNode;
  developerMode: boolean;
  onSectionChange: (section: SectionId) => void;
}

function AppShell({ activeSection, children, developerMode, onSectionChange }: AppShellProps) {
  const isMac = navigator.platform.toLowerCase().includes('mac');
  const { user, refreshUser } = useAuth();

  // 权限即时生效：窗口聚焦 + 可见性恢复 + 60s 定时拉 /me 刷新本地用户快照。
  // 仅登录后挂载；静默刷新，失败只在 401/403 时由 refreshUser 内部 logout。
  useEffect(() => {
    if (!user) return;
    const trigger = () => {
      if (document.visibilityState === 'visible') void refreshUser();
    };
    document.addEventListener('visibilitychange', trigger);
    window.addEventListener('focus', trigger);
    const timer = window.setInterval(() => void refreshUser(), 60_000);
    return () => {
      document.removeEventListener('visibilitychange', trigger);
      window.removeEventListener('focus', trigger);
      window.clearInterval(timer);
    };
  }, [user, refreshUser]);

  // 只有「二级菜单项下面的页面」才给返回入口（如 技术方案 → 标书生成）。
  // 一级菜单和分组页本身走左侧导航，不加返回，避免多此一举。
  const parent = getParentMenuItemBySection(activeSection, developerMode);
  const backTarget = parent && parent.id !== activeSection ? parent.id : null;

  return (
    <Tooltip.Provider delayDuration={120} skipDelayDuration={80}>
      <div className={`app-shell${isMac ? ' is-mac' : ''}`}>
        <AppTopbar><ProjectSwitcher onSectionChange={onSectionChange} /></AppTopbar>
        <Sidebar activeSection={activeSection} developerMode={developerMode} onSectionChange={onSectionChange} />

        <main className="main-area">
          {backTarget && (
            <div className="shell-back-row">
              <button
                type="button"
                className="shell-back"
                onClick={() => onSectionChange(backTarget)}
                aria-label={`返回${parent?.label ?? '上一级'}`}
                title={`返回${parent?.label ?? '上一级'}`}
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M15 18l-6-6 6-6" />
                </svg>
              </button>
            </div>
          )}
          <section className="content-shell" aria-label="主内容">
            {children}
          </section>
        </main>
      </div>
    </Tooltip.Provider>
  );
}

export default AppShell;
