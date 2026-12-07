export class SessionDeparture {
  private editor: { prompt: (proceed: () => void) => void } | null = null
  private pending: { actions: (() => void)[]; collecting: boolean } | null = null

  register(prompt: (proceed: () => void) => void): () => void {
    const editor = { prompt }
    this.editor = editor
    this.pending = null
    return () => {
      if (this.editor === editor) {
        this.editor = null
        this.pending = null
      }
    }
  }

  defer(navigate: () => void, required = true): boolean {
    const editor = this.editor
    if (!editor || (!required && !this.pending?.collecting)) return false
    if (this.pending?.collecting) {
      this.pending.actions.push(navigate)
      return true
    }
    const pending = { actions: [navigate], collecting: true }
    this.pending = pending
    queueMicrotask(() => {
      pending.collecting = false
    })
    editor.prompt(() => {
      if (this.editor !== editor || this.pending !== pending) return
      this.editor = null
      this.pending = null
      for (const action of pending.actions) action()
    })
    return true
  }
}
