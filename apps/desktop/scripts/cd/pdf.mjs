const PDF_LIB_ES = '/node_modules/pdf-lib/es/'
const VALIDATORS = 'utils/validators.js'
const FORM_FIELDS = new Set([
  'api/form/PDFButton.js',
  'api/form/PDFCheckBox.js',
  'api/form/PDFDropdown.js',
  'api/form/PDFOptionList.js',
  'api/form/PDFRadioGroup.js',
  'api/form/PDFTextField.js',
])
const PROVIDER_CHECK = "assertOrUndefined(provider, 'provider', [Function])"
const CALLBACK_CHECK = /if \(type === Function\)\r?\n        return value instanceof Function;/
const ERROR_LABEL = "else if (type === 'bigint')"

function replaceExpected(code, pattern, replacement, file) {
  const parts = code.split(pattern)
  if (parts.length !== 2) throw new Error(`Unexpected pdf-lib callback validator: ${file}`)
  return parts.join(replacement)
}

// pdf-lib 1.17.1 uses the Function constructor as a type descriptor. Give the
// bundled main process a primitive descriptor, consistent with its other type checks.
/** @returns {import('vite').Plugin} */
export function pdfCallbackValidation() {
  return {
    name: 'scholarseed-pdf-callback-validation',
    enforce: 'pre',
    transform(code, id) {
      const file = id.replaceAll('\\', '/').split(PDF_LIB_ES)[1]
      if (FORM_FIELDS.has(file)) {
        return replaceExpected(code, PROVIDER_CHECK,
          "assertOrUndefined(provider, 'provider', ['function'])", file)
      }
      if (file === VALIDATORS) {
        const validator = replaceExpected(code, CALLBACK_CHECK,
          "if (type === 'function')\n        return typeof value === 'function';", file)
        return replaceExpected(validator, ERROR_LABEL,
          `else if (type === 'function')\n            allowedTypes[idx] = backtick('function');\n        ${ERROR_LABEL}`, file)
      }
    },
  }
}
