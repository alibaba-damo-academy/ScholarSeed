/** Isolated document roots honor :root theme selectors without changing the workbench. */
export async function readThemeTokens(
  names: readonly string[],
  mode: 'light' | 'dark'
): Promise<Record<string, string>> {
  const sources = [...document.querySelectorAll('style, link[rel="stylesheet"]')]
  const frame = document.createElement('iframe')
  frame.hidden = true
  frame.tabIndex = -1
  frame.setAttribute('aria-hidden', 'true')
  frame.title = `Token inspection: ${mode}`
  document.body.append(frame)
  const pending: Array<() => void> = []
  try {
    const doc = frame.contentDocument!
    doc.documentElement.dataset.theme = mode
    doc.documentElement.classList.add(mode)
    await Promise.all(
      sources.map((source) => {
        const copy = source.cloneNode(true) as HTMLStyleElement | HTMLLinkElement
        if (source instanceof HTMLLinkElement && copy instanceof HTMLLinkElement) {
          copy.href = source.href
          return new Promise<void>((resolve, reject) => {
            const timer = window.setTimeout(
              () => reject(new Error('Theme stylesheet timed out')),
              10000
            )
            pending.push(() => window.clearTimeout(timer))
            copy.onload = () => {
              window.clearTimeout(timer)
              resolve()
            }
            copy.onerror = () => reject(new Error('Theme stylesheet failed to load'))
            doc.head.append(copy)
          })
        }
        doc.head.append(copy)
        return Promise.resolve()
      })
    )
    const computed = frame.contentWindow!.getComputedStyle(doc.documentElement)
    return Object.fromEntries(
      names.flatMap((name) => {
        const value = computed.getPropertyValue(name).trim()
        return value ? [[name, value]] : []
      })
    )
  } finally {
    pending.forEach((clear) => clear())
    frame.remove()
  }
}
