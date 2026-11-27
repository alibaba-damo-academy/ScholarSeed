const SUPPORT_UNITS = Object.freeze(['cleanup.m', 'preparation.m', 'readiness.m'])
const REPAIR_FRAMEWORKS = Object.freeze(['Foundation', 'AppKit', 'Security', 'ServiceManagement'])
const COMPILE_FLAGS = Object.freeze(['-fobjc-arc', '-fblocks', '-Wno-deprecated-declarations'])
const LINK_FLAGS = Object.freeze(REPAIR_FRAMEWORKS.flatMap(name => ['-framework', name]))
const REPAIR_FLAGS = Object.freeze([...COMPILE_FLAGS, ...LINK_FLAGS])

module.exports = { SUPPORT_UNITS, REPAIR_FRAMEWORKS, REPAIR_FLAGS, COMPILE_FLAGS, LINK_FLAGS }
