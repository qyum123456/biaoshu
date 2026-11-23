import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateBidScenario, DEFAULT_BID_SETTINGS, type BidScenario } from './businessBidCalculator';

const bids: BidScenario[] = [
  { id: 'a', name: 'A', price: 90, technicalScore: 30, businessScore: 15, includeInBenchmark: true, excluded: false },
  { id: 'b', name: 'B', price: 100, technicalScore: 32, businessScore: 18, includeInBenchmark: true, excluded: false },
  { id: 'c', name: 'C', price: 110, technicalScore: 35, businessScore: 20, includeInBenchmark: true, excluded: false },
];

test('average-price benchmark calculates asymmetric deductions and ranks complete scores', () => {
  const result = calculateBidScenario({
    ...DEFAULT_BID_SETTINGS,
    method: 'average',
    priceWeight: 40,
    technicalWeight: 40,
    businessWeight: 20,
    belowDeductionPerPercent: 0.5,
    aboveDeductionPerPercent: 1,
  }, bids);
  assert.equal(result[0].benchmarkPrice, 100);
  assert.equal(result[0].deviationPercent, -10);
  assert.equal(result[0].priceScore, 35);
  assert.equal(result[1].totalScore, 90);
  assert.equal(result[2].priceScore, 30);
  assert.equal(result[1].rank, 1);
});

test('budget benchmark applies the configured reduction factor', () => {
  const result = calculateBidScenario({
    ...DEFAULT_BID_SETTINGS,
    method: 'budget',
    budgetPrice: 1000,
    budgetFactor: 0.92,
    priceWeight: 40,
  }, bids.slice(0, 1));
  assert.equal(result[0].benchmarkPrice, 920);
  assert.equal(result[0].priceScore, 0);
});

test('excluded bids do not affect the benchmark and invalid evaluations are not ranked', () => {
  const result = calculateBidScenario({
    ...DEFAULT_BID_SETTINGS,
    method: 'custom',
    customBenchmark: 'lowest',
    technicalWeight: 40,
  }, [
    ...bids,
    { id: 'x', name: 'excluded', price: 1, technicalScore: 1, businessScore: 1, includeInBenchmark: true, excluded: true },
  ]);
  assert.equal(result[0].benchmarkPrice, 90);
  assert.equal(result[3].rank, null);
});

test('custom formula uses custom benchmark and clamps price points at zero', () => {
  const result = calculateBidScenario({
    ...DEFAULT_BID_SETTINGS,
    method: 'custom',
    customBenchmark: 'budget',
    customBenchmarkPrice: 100,
    priceWeight: 30,
    aboveDeductionPerPercent: 2,
  }, [bids[2]]);
  assert.equal(result[0].benchmarkPrice, 100);
  assert.equal(result[0].priceScore, 10);
});

test('government procurement low-price ratio awards full price points to the lowest bid', () => {
  const result = calculateBidScenario({
    ...DEFAULT_BID_SETTINGS,
    method: 'lowest-ratio',
    priceWeight: 30,
  }, bids);
  assert.equal(result[0].priceScore, 30);
  assert.equal(result[1].priceScore, 27);
  assert.equal(result[2].priceScore, 24.545454545454547);
});

test('trimmed average removes the configured proportion at each end before coefficient', () => {
  const ten = [3800000, 4000000, 4100000, 4200000, 4300000, 4500000, 4600000, 4800000, 5000000, 5200000]
    .map((price, i) => ({ ...bids[0], id: String(i), price }));
  const result = calculateBidScenario({
    ...DEFAULT_BID_SETTINGS,
    method: 'trimmed-average',
    trimmedPercent: 20,
    priceFactor: 0.97,
  }, ten);
  assert.equal(Math.round(result[0].benchmarkPrice!), 4284167);
});
