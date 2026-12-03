import assert from 'node:assert/strict'
import { test } from 'node:test'
import { comparePeriods } from '../src/features/dashboard/analytics.ts'

const days = Array.from({ length: 60 }, (_, index) => ({
  date: index * 86400,
  statuses: index === 59 ? { pending: 2, approved: 1 } : index === 52 ? { declined: 1 } : {},
}))

test('compares complete, adjacent reporting periods and sums all statuses', () => {
  const result = comparePeriods(days, 7)
  assert.equal(result.current.length, 7)
  assert.equal(result.total, 3)
  assert.equal(result.previous, 1)
  assert.equal(result.change, 2)
})

test('omits percentage changes when the prior period had no activity', () => {
  const result = comparePeriods(days, 30)
  assert.equal(result.current.length, 30)
  assert.equal(result.total, 4)
  assert.equal(result.previous, 0)
  assert.equal(result.change, null)
})
