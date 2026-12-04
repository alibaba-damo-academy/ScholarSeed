import { contextBridge, ipcRenderer } from 'electron'
import { PDFE_CHANNEL, type PdfeNativeBridge, type PdfeScreenshot } from '../../common/contracts/pdfe'
import { WINDOW_FULLSCREEN_CHANNEL } from '../../common/contracts/window'
import { FEEDBACK_SHORTCUT_CHANNEL } from '../../common/contracts/feedback'

if (process.isMainFrame) {
  const boot = ipcRenderer.sendSync(PDFE_CHANNEL.boot) as Pick<
    PdfeNativeBridge,
    'kind' | 'platform' | 'systemVersion' | 'version' | 'fullscreen' | 'dock' | 'workbench'
  > & { iterationWritable?: boolean; restartAvailable?: boolean; realFeedbackEnabled?: boolean }
  if (!boot || (boot.kind !== 'product' && boot.kind !== 'controls'))
    throw new Error('PDFE native bootstrap denied')
  const { iterationWritable, restartAvailable, realFeedbackEnabled, ...surface } = boot
  const bridge: PdfeNativeBridge = {
    ...surface,
    openScenario: (target) => ipcRenderer.invoke(PDFE_CHANNEL.open, target),
    onTargetChange: (callback) => {
      const receive = (_event: unknown, target: Parameters<typeof callback>[0]): void =>
        callback(target)
      ipcRenderer.on(PDFE_CHANNEL.targetChanged, receive)
      return () => ipcRenderer.removeListener(PDFE_CHANNEL.targetChanged, receive)
    },
    reload: () => ipcRenderer.invoke(PDFE_CHANNEL.reload),
    hideControls: () => ipcRenderer.invoke(PDFE_CHANNEL.hide),
    showControls: () => ipcRenderer.invoke(PDFE_CHANNEL.show),
    setWorkbenchOverlay: (open) => ipcRenderer.invoke(PDFE_CHANNEL.overlay, open),
    onWorkbenchChange: (callback) => {
      const receive = (_event: unknown, state: PdfeNativeBridge['workbench']): void =>
        callback(state)
      ipcRenderer.on(PDFE_CHANNEL.layoutChanged, receive)
      return () => ipcRenderer.removeListener(PDFE_CHANNEL.layoutChanged, receive)
    },
    setDock: (mode) => ipcRenderer.invoke(PDFE_CHANNEL.dock, mode),
    resizeControls: (width) => ipcRenderer.invoke(PDFE_CHANNEL.resize, width),
    recordDiagnosticEnvironment: (generation, code) =>
      ipcRenderer.invoke(PDFE_CHANNEL.diagnosticEnvironment, generation, code),
    ...(boot.kind === 'controls'
      ? {
          moveToolbar: (x, y) => ipcRenderer.invoke(PDFE_CHANNEL.moveToolbar, x, y),
          copyScene: (target, locale) => ipcRenderer.invoke(PDFE_CHANNEL.copyScene, target, locale),
          captureScreenshot: () => ipcRenderer.invoke(PDFE_CHANNEL.captureScreenshot),
          openFeedback: () => ipcRenderer.invoke(PDFE_CHANNEL.openFeedback),
          ...(restartAvailable ? { restart: () => ipcRenderer.invoke(PDFE_CHANNEL.restart) } : {}),
          readDiagnostics: () => ipcRenderer.invoke(PDFE_CHANNEL.diagnostics),
          copyDiagnostics: (generation, sequences) =>
            ipcRenderer.invoke(PDFE_CHANNEL.copyDiagnostics, generation, sequences),
          readIterations: () => ipcRenderer.invoke(PDFE_CHANNEL.iterations),
        }
      : {
          onFeedbackRequested: (callback) => {
            const receive = (): void => callback()
            ipcRenderer.on(PDFE_CHANNEL.feedbackRequested, receive)
            return () => ipcRenderer.removeListener(PDFE_CHANNEL.feedbackRequested, receive)
          },
          onFeedbackShortcut: (callback: () => void) => {
            const receive = (): void => callback()
            ipcRenderer.on(FEEDBACK_SHORTCUT_CHANNEL, receive)
            return () => ipcRenderer.removeListener(FEEDBACK_SHORTCUT_CHANNEL, receive)
          },
          captureFeedbackScreenshot: () =>
            ipcRenderer.invoke(PDFE_CHANNEL.captureFeedbackScreenshot),
          copyComponent: (text) => ipcRenderer.invoke(PDFE_CHANNEL.copyComponent, text),
          copyScreenshot: (id, bytes) => ipcRenderer.invoke(PDFE_CHANNEL.copyScreenshot, id, bytes),
          closeScreenshot: (id) => ipcRenderer.invoke(PDFE_CHANNEL.closeScreenshot, id),
          ...(realFeedbackEnabled
            ? {
                submitFeedback: (
                  request: Parameters<NonNullable<PdfeNativeBridge['submitFeedback']>>[0]
                ) => ipcRenderer.invoke(PDFE_CHANNEL.submitFeedback, request),
              }
            : {}),
          onScreenshotCaptured: (callback) => {
            const receive = (_event: unknown, capture: PdfeScreenshot): void => callback(capture)
            ipcRenderer.on(PDFE_CHANNEL.screenshotCaptured, receive)
            return () => ipcRenderer.removeListener(PDFE_CHANNEL.screenshotCaptured, receive)
          },
        }),
    ...(boot.kind === 'controls' && iterationWritable
      ? {
          saveIteration: (revision, edit) =>
            ipcRenderer.invoke(PDFE_CHANNEL.saveIteration, revision, edit),
          setIterationDraft: (dirty, locale) =>
            ipcRenderer.invoke(PDFE_CHANNEL.iterationDraft, dirty, locale),
        }
      : {}),
    onDockChange: (callback) => {
      const receive = (_event: unknown, mode: PdfeNativeBridge['dock']): void => callback(mode)
      ipcRenderer.on(PDFE_CHANNEL.dockChanged, receive)
      return () => ipcRenderer.removeListener(PDFE_CHANNEL.dockChanged, receive)
    },
    onFullscreenChange: (callback) => {
      const receive = (_event: unknown, value: boolean): void => callback(value)
      ipcRenderer.on(WINDOW_FULLSCREEN_CHANNEL, receive)
      return () => ipcRenderer.removeListener(WINDOW_FULLSCREEN_CHANNEL, receive)
    },
  }
  contextBridge.exposeInMainWorld('pdfe', bridge)
}
