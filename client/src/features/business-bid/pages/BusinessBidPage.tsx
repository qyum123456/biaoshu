import { useMemo, useState } from 'react';
import { useProject } from '../../../app/ProjectContext';
import { useToast } from '../../../shared/ui';
import {
  calculateBidScenario,
  DEFAULT_BID_SETTINGS,
  type BidCalculationSettings,
  type BidScenario,
  type PriceScoringMethod,
} from '../businessBidCalculator';

const defaultBids: BidScenario[] = [
  { id: 'ours', name: '我方方案', price: 0, technicalScore: 0, businessScore: 0, includeInBenchmark: true, excluded: false },
  { id: 'competitor-1', name: '竞品方案 1', price: 0, technicalScore: 0, businessScore: 0, includeInBenchmark: true, excluded: false },
];

const methodOptions: Array<{ value: PriceScoringMethod; label: string; description: string }> = [
  { value: 'lowest-ratio', label: '最低价比例法', description: '最低有效报价满分，其余按最低价/投标价折算。' },
  { value: 'average', label: '平均价偏差法', description: '以有效报价平均值为基准，按高低于基准的比例扣分。' },
  { value: 'trimmed-average', label: '去极值平均价法', description: '去掉两端一定比例报价，平均后乘系数形成基准价。' },
  { value: 'weighted-ceiling', label: '平均价与限价加权法', description: '平均价与最高限价按权重合成基准价，再乘系数。' },
  { value: 'budget', label: '预算折扣基准法', description: '预算价乘折扣系数作为基准价。' },
  { value: 'custom', label: '自定义公式', description: '自行设置基准价、权重和高低报价扣分参数。' },
];

function BusinessBidPage() {
  const { activeProject } = useProject();
  const { showToast } = useToast();
  const storageKey = `yibiao-bid-calculator-${activeProject?.id || 'none'}`;
  const [settings, setSettings] = useState<BidCalculationSettings>(DEFAULT_BID_SETTINGS);
  const [scenarios, setScenarios] = useState<BidScenario[]>(defaultBids);
  const results = useMemo(() => calculateBidScenario(settings, scenarios), [scenarios, settings]);
  const updateScenario = (id: string, patch: Partial<BidScenario>) => setScenarios((items) => items.map((item) => item.id === id ? { ...item, ...patch } : item));
  const save = () => {
    localStorage.setItem(storageKey, JSON.stringify({ settings, scenarios }));
    showToast('当前项目的投标测算方案已保存', 'success');
  };
  const load = () => {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) || 'null');
      if (saved?.settings && Array.isArray(saved.scenarios)) {
        setSettings({ ...DEFAULT_BID_SETTINGS, ...saved.settings });
        setScenarios(saved.scenarios);
        showToast('已加载当前项目的测算方案', 'success');
      }
    } catch { showToast('测算方案数据损坏，无法加载', 'error'); }
  };
  return (
    <div className="business-bid-calculator">
      <section className="bid-calculator-header">
        <div>
          <span className="section-kicker">投标计算器</span>
          <h2>按招标文件规则测算报价与综合得分</h2>
          <p>系统只提供通用计算模板，最终以本项目招标文件的评分条款、有效报价范围、修约和扣分规则为准。</p>
        </div>
        <div className="bid-calculator-actions"><button className="secondary-action" onClick={load}>加载方案</button><button className="primary-action" onClick={save}>保存方案</button></div>
      </section>
      <div className="bid-calculator-grid">
        <section className="bid-calculator-card">
          <h3>1. 选择价格评分方法</h3>
          <div className="bid-method-grid">{methodOptions.map((option) => <label key={option.value} className={settings.method === option.value ? 'is-selected' : ''}><input type="radio" checked={settings.method === option.value} onChange={() => setSettings((value) => ({ ...value, method: option.value }))} /><strong>{option.label}</strong><small>{option.description}</small></label>)}</div>
          <div className="bid-input-grid">
            <label>报价分值<input type="number" value={settings.priceWeight} onChange={(e) => setSettings((v) => ({ ...v, priceWeight: Number(e.target.value) }))} /></label>
            <label>技术分值<input type="number" value={settings.technicalWeight} onChange={(e) => setSettings((v) => ({ ...v, technicalWeight: Number(e.target.value) }))} /></label>
            <label>商务分值<input type="number" value={settings.businessWeight} onChange={(e) => setSettings((v) => ({ ...v, businessWeight: Number(e.target.value) }))} /></label>
            {(settings.method === 'budget' || settings.method === 'custom') && <label>预算价<input type="number" value={settings.budgetPrice} onChange={(e) => setSettings((v) => ({ ...v, budgetPrice: Number(e.target.value) }))} /></label>}
            {(settings.method === 'budget' || settings.method === 'custom') && <label>预算折扣系数<input type="number" step="0.01" min="0" value={settings.budgetFactor} onChange={(e) => setSettings((v) => ({ ...v, budgetFactor: Number(e.target.value) }))} /></label>}
            {(settings.method === 'trimmed-average' || settings.method === 'custom') && <label>去除两端比例 %<input type="number" value={settings.trimmedPercent} onChange={(e) => setSettings((v) => ({ ...v, trimmedPercent: Number(e.target.value) }))} /></label>}
            {(settings.method === 'trimmed-average' || settings.method === 'weighted-ceiling' || settings.method === 'custom') && <label>基准价系数<input type="number" step="0.01" value={settings.priceFactor} onChange={(e) => setSettings((v) => ({ ...v, priceFactor: Number(e.target.value) }))} /></label>}
            {(settings.method === 'weighted-ceiling' || settings.method === 'custom') && <label>最高限价<input type="number" value={settings.ceilingPrice} onChange={(e) => setSettings((v) => ({ ...v, ceilingPrice: Number(e.target.value) }))} /></label>}
            {(settings.method === 'weighted-ceiling' || settings.method === 'custom') && <label>平均价权重<input type="number" step="0.05" min="0" max="1" value={settings.averageWeight} onChange={(e) => setSettings((v) => ({ ...v, averageWeight: Number(e.target.value) }))} /></label>}
            {(settings.method === 'weighted-ceiling' || settings.method === 'custom') && <label>最高限价权重<input type="number" step="0.05" min="0" max="1" value={settings.ceilingWeight} onChange={(e) => setSettings((v) => ({ ...v, ceilingWeight: Number(e.target.value) }))} /></label>}
            {settings.method === 'custom' && <label>自定义基准价<input type="number" value={settings.customBenchmarkPrice} onChange={(e) => setSettings((v) => ({ ...v, customBenchmarkPrice: Number(e.target.value) }))} /></label>}
            {settings.method === 'custom' && <label>自定义基准来源<select value={settings.customBenchmark} onChange={(e) => setSettings((v) => ({ ...v, customBenchmark: e.target.value as BidCalculationSettings['customBenchmark'] }))}><option value="lowest">最低有效报价</option><option value="average">有效报价平均值</option><option value="budget">预算折扣价</option><option value="trimmed-average">去极值平均价</option><option value="weighted-ceiling">平均价与最高限价加权</option></select></label>}
            <label>低于基准每 1% 扣分<input type="number" step="0.1" value={settings.belowDeductionPerPercent} onChange={(e) => setSettings((v) => ({ ...v, belowDeductionPerPercent: Number(e.target.value) }))} /></label>
            <label>高于基准每 1% 扣分<input type="number" step="0.1" value={settings.aboveDeductionPerPercent} onChange={(e) => setSettings((v) => ({ ...v, aboveDeductionPerPercent: Number(e.target.value) }))} /></label>
          </div>
        </section>
        <section className="bid-calculator-card">
          <h3>2. 录入投标方案</h3>
          <div className="bid-scenario-list">{scenarios.map((item) => <div className="bid-scenario-row" key={item.id}><input value={item.name} onChange={(e) => updateScenario(item.id, { name: e.target.value })} /><input type="number" placeholder="报价" value={item.price || ''} onChange={(e) => updateScenario(item.id, { price: Number(e.target.value) })} /><input type="number" placeholder="技术分" value={item.technicalScore || ''} onChange={(e) => updateScenario(item.id, { technicalScore: Number(e.target.value) })} /><input type="number" placeholder="商务分" value={item.businessScore || ''} onChange={(e) => updateScenario(item.id, { businessScore: Number(e.target.value) })} /><label><input type="checkbox" checked={item.includeInBenchmark} onChange={(e) => updateScenario(item.id, { includeInBenchmark: e.target.checked })} />计入基准</label></div>)}</div>
          <button className="secondary-action" onClick={() => setScenarios((items) => [...items, { id: `bid-${Date.now()}`, name: `方案 ${items.length + 1}`, price: 0, technicalScore: 0, businessScore: 0, includeInBenchmark: true, excluded: false }])}>增加方案</button>
        </section>
        <section className="bid-calculator-card bid-results-card"><h3>3. 测算结果</h3><table><thead><tr><th>方案</th><th>价格分</th><th>技术分</th><th>商务分</th><th>总分</th><th>排名</th></tr></thead><tbody>{results.map((item) => <tr key={item.id}><td>{item.name}</td><td>{item.priceScore.toFixed(2)}</td><td>{item.technicalScore.toFixed(2)}</td><td>{item.businessScore.toFixed(2)}</td><td><strong>{item.totalScore.toFixed(2)}</strong></td><td>{item.rank || '—'}</td></tr>)}</tbody></table></section>
      </div>
    </div>
  );
}

export default BusinessBidPage;
