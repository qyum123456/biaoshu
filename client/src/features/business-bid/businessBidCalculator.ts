export type PriceScoringMethod = 'lowest-ratio' | 'average' | 'budget' | 'trimmed-average' | 'weighted-ceiling' | 'custom';
export type BenchmarkMethod = 'lowest' | 'average' | 'budget' | 'trimmed-average' | 'weighted-ceiling';

export interface BidScenario {
  id: string;
  name: string;
  price: number;
  technicalScore: number;
  businessScore: number;
  includeInBenchmark: boolean;
  excluded: boolean;
}

export interface BidCalculationSettings {
  method: PriceScoringMethod;
  priceWeight: number;
  technicalWeight: number;
  businessWeight: number;
  budgetPrice: number;
  budgetFactor: number;
  customBenchmark: BenchmarkMethod;
  customBenchmarkPrice: number;
  trimmedPercent: number;
  averageWeight: number;
  ceilingPrice: number;
  ceilingWeight: number;
  priceFactor: number;
  belowDeductionPerPercent: number;
  aboveDeductionPerPercent: number;
}

export interface BidScoreResult extends BidScenario {
  priceScore: number;
  totalScore: number;
  benchmarkPrice: number | null;
  deviationPercent: number | null;
  rank: number | null;
  errors: string[];
}

export const DEFAULT_BID_SETTINGS: BidCalculationSettings = {
  method: 'average',
  priceWeight: 40,
  technicalWeight: 40,
  businessWeight: 20,
  budgetPrice: 0,
  budgetFactor: 0.95,
  customBenchmark: 'average',
  customBenchmarkPrice: 0,
  trimmedPercent: 20,
  averageWeight: 0.7,
  ceilingPrice: 0,
  ceilingWeight: 0.3,
  priceFactor: 0.97,
  belowDeductionPerPercent: 0.5,
  aboveDeductionPerPercent: 1,
};

function validPositivePrice(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

export function calculateBidScenario(
  settings: BidCalculationSettings,
  scenarios: BidScenario[],
): BidScoreResult[] {
  const benchmarkCandidates = scenarios.filter((item) =>
    !item.excluded && item.includeInBenchmark && validPositivePrice(item.price));
  const sortedPrices = benchmarkCandidates.map((item) => item.price).sort((a, b) => a - b);
  const trimCount = Math.floor(sortedPrices.length * Math.min(49, Math.max(0, settings.trimmedPercent)) / 100);
  const trimmedPrices = sortedPrices.slice(trimCount, sortedPrices.length - trimCount || undefined);
  const averagePrice = sortedPrices.length
    ? sortedPrices.reduce((sum, value) => sum + value, 0) / sortedPrices.length
    : null;
  const trimmedAverage = trimmedPrices.length
    ? trimmedPrices.reduce((sum, value) => sum + value, 0) / trimmedPrices.length
    : null;
  const lowestPrice = sortedPrices[0] ?? null;
  const configuredBenchmark = settings.method === 'custom' ? settings.customBenchmark : settings.method;
  const benchmarkPrice = configuredBenchmark === 'lowest'
    ? lowestPrice
    : configuredBenchmark === 'average'
      ? averagePrice
      : configuredBenchmark === 'trimmed-average'
        ? trimmedAverage !== null ? trimmedAverage * settings.priceFactor : null
        : configuredBenchmark === 'weighted-ceiling'
          ? averagePrice !== null && validPositivePrice(settings.ceilingPrice)
            ? (averagePrice * settings.averageWeight + settings.ceilingPrice * settings.ceilingWeight) * settings.priceFactor
            : null
      : validPositivePrice(settings.customBenchmarkPrice)
        ? settings.customBenchmarkPrice
        : validPositivePrice(settings.budgetPrice)
          ? settings.budgetPrice * settings.budgetFactor
          : null;
  const scoreCap = Math.max(0, settings.priceWeight);

  const results = scenarios.map((item): BidScoreResult => {
    const errors: string[] = [];
    if (!validPositivePrice(item.price)) errors.push('报价必须大于 0');
    if (!Number.isFinite(item.technicalScore) || item.technicalScore < 0 || item.technicalScore > settings.technicalWeight) {
      errors.push(`技术得分须在 0 至 ${settings.technicalWeight} 分之间`);
    }
    if (!Number.isFinite(item.businessScore) || item.businessScore < 0 || item.businessScore > settings.businessWeight) {
      errors.push(`商务得分须在 0 至 ${settings.businessWeight} 分之间`);
    }

    const deviationPercent = validPositivePrice(item.price) && validPositivePrice(benchmarkPrice || 0)
      ? ((item.price - benchmarkPrice!) / benchmarkPrice!) * 100
      : null;
    const deduction = deviationPercent === null
      ? 0
      : Math.max(0, deviationPercent) * settings.aboveDeductionPerPercent
        + Math.max(0, -deviationPercent) * settings.belowDeductionPerPercent;
    const priceScore = settings.method === 'lowest-ratio'
      ? validPositivePrice(item.price) && validPositivePrice(lowestPrice || 0)
        ? Math.min(scoreCap, lowestPrice! / item.price * scoreCap)
        : 0
      : deviationPercent === null ? 0 : Math.max(0, scoreCap - deduction);
    const totalScore = errors.length
      ? 0
      : priceScore + item.technicalScore + item.businessScore;

    return { ...item, priceScore, totalScore, benchmarkPrice, deviationPercent, rank: null, errors };
  });

  const ranked = results.filter((item) => !item.excluded && !item.errors.length)
    .sort((a, b) => b.totalScore - a.totalScore || a.price - b.price);
  const rankById = new Map(ranked.map((item, index) => [item.id, index + 1]));
  return results.map((item) => ({ ...item, rank: rankById.get(item.id) ?? null }));
}
