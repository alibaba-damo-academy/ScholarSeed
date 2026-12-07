const assert = require('node:assert/strict')

function classify(expected, observed) {
  let missing = false
  for (const [field, value] of Object.entries(expected)) {
    if (observed[field] == null) missing = true
    else if (observed[field] !== value) return 'FAIL'
  }
  return missing ? 'INSUFFICIENT' : 'PASS'
}

// Exercise the classifier separately from the product observation.
function controls(expected, observed) {
  return Object.fromEntries(Object.keys(expected).map(field => [field, fieldControls(expected, observed, field)]))
}

function fieldControls(expected, observed, field) {
  const absent = { ...observed }
  delete absent[field]
  const results = {
    contradiction: classify(expected, {
      ...observed, [field]: typeof expected[field] === 'boolean' ? !expected[field] : expected[field] + '-control',
    }),
    missing: classify(expected, absent),
  }
  assert.deepEqual(results, { contradiction: 'FAIL', missing: 'INSUFFICIENT' })
  for (const other of Object.keys(expected).filter(key => key !== field)) {
    assert.equal(classify(expected, { ...absent, [other]: 'contradictory-control' }), 'FAIL')
  }
  return results
}

module.exports = { classify, controls }
