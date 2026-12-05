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
  const field = Object.keys(expected)[0]
  const absent = { ...observed }
  delete absent[field]
  const results = {
    contradiction: classify(expected, {
      ...observed, [field]: typeof expected[field] === 'boolean' ? !expected[field] : expected[field] + '-control',
    }),
    missing: classify(expected, absent),
  }
  assert.deepEqual(results, { contradiction: 'FAIL', missing: 'INSUFFICIENT' })
  return results
}

module.exports = { classify, controls }
