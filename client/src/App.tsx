import { useEffect, useRef, useState } from 'react';
import AppRouter from './app/AppRouter';
import AppShell from './components/AppShell';
import DeveloperTokenStatsWindow from './features/developer/pages/DeveloperTokenStatsWindow';
import { OPEN_TOKEN_STATS_EVENT } from './shared/developer/tokenStatsWindow';
import type { SectionId } from './shared/types/navigation';

function isDeveloperSection(section: SectionId) {
  return section.startsWith('developer-');
}

function App() {
  const [activeSection, setActiveSection] = useState<SectionId>('dashboard');
  const [developerMode, setDeveloperMode] = useState(false);
  const [tokenStatsOpen, setTokenStatsOpen] = useState(false);
  const leaveGuardRef = useRef<((nextSection?: string) => Promise<boolean>) | null>(null);

  useEffect(() => {
    void window.yibiao?.config.load()
      .then((config) => {
        const enabled = Boolean(config?.developer_mode);
        setDeveloperMode(enabled);
        if (enabled && config?.developer_token_stats_auto_open) {
          setTokenStatsOpen(true);
        }
      })
      .catch((error) => console.warn('读取开发者模式失败', error));
  }, []);

  useEffect(() => {
    const open = () => setTokenStatsOpen(true);
    window.addEventListener(OPEN_TOKEN_STATS_EVENT, open);
    return () => window.removeEventListener(OPEN_TOKEN_STATS_EVENT, open);
  }, []);

  useEffect(() => {
    if (!developerMode && isDeveloperSection(activeSection)) {
      setActiveSection('dashboard');
    }
  }, [activeSection, developerMode]);

  const requestSectionChange = async (section: SectionId) => {
    if (section === activeSection) {
      return;
    }
    const allowed = await (leaveGuardRef.current?.(section) ?? Promise.resolve(true));
    if (allowed) {
      setActiveSection(section);
    }
  };

  return (
    <>
      <AppShell
        activeSection={activeSection}
        developerMode={developerMode}
        onSectionChange={(section) => { void requestSectionChange(section); }}
      >
        <AppRouter
          activeSection={activeSection}
          developerMode={developerMode}
          onDeveloperModeChange={setDeveloperMode}
          onSectionChange={(section) => { void requestSectionChange(section); }}
          registerLeaveGuard={(guard) => {
            leaveGuardRef.current = guard;
          }}
        />
      </AppShell>
      {tokenStatsOpen && (
        <div className="token-stats-overlay">
          <DeveloperTokenStatsWindow onClose={() => setTokenStatsOpen(false)} />
        </div>
      )}
    </>
  );
}

export default App;
