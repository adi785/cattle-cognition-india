import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateDashboardMetrics } from './dashboardMetrics.ts';
import { getNotesPreview } from './recordPresentation.ts';

test('dashboard metrics describe the records supplied to the calculation', () => {
  const now = new Date('2026-12-07T05:10:00.000Z');
  const records = [
    { confidence_score: 0.8, verification_status: 'pending', created_at: '2026-12-07T04:00:00.000Z' },
    { confidence_score: 0.6, verification_status: 'verified', created_at: '2026-12-06T00:00:00.000Z' },
  ];

  assert.deepEqual(calculateDashboardMetrics(records, now), {
    sampleSize: 2,
    pendingVerification: 1,
    averageConfidence: 0.7,
    recentClassifications: 1,
  });
});

test('notes only receive an ellipsis when longer than the visible limit', () => {
  assert.equal(getNotesPreview('short note'), 'short note');
  assert.equal(getNotesPreview('x'.repeat(50)), 'x'.repeat(50));
  assert.equal(getNotesPreview('x'.repeat(51)), `${'x'.repeat(50)}…`);
});
