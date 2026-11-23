// 主题入口守卫：顶栏不再提供切换按钮，但主题能力本身必须保留下来，
// 否则设置页的「应用主题」会失去底层支持。改动这里前请先确认产品预期。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const read = (...segments) => readFileSync(path.resolve(currentDir, ...segments), 'utf8');

const topbarSource = read('../../components/AppTopbar.tsx');
const appShellSource = read('../../components/AppShell.tsx');
const mainSource = read('../../main.tsx');
const settingsSource = read('../../features/settings/pages/SettingsPage.tsx');

test('顶栏不再渲染主题切换按钮', () => {
  assert.doesNotMatch(topbarSource, /topbar-theme-toggle/);
  assert.doesNotMatch(topbarSource, /浅色模式|深色模式/);
  assert.doesNotMatch(topbarSource, /useTheme/);
});

test('应用壳不再向顶栏传主题开关', () => {
  assert.doesNotMatch(appShellSource, /showThemeToggle/);
});

test('主题能力仍然挂载：main.tsx 包了 ThemeProvider', () => {
  assert.match(mainSource, /<ThemeProvider>/);
});

test('设置页仍可切换主题', () => {
  assert.match(settingsSource, /<option value="light">浅色模式<\/option>/);
  assert.match(settingsSource, /<option value="soc-dark">深色模式<\/option>/);
});
