import { sourceBaseline } from './source.ts'
import { UPDATE_PATH_PREFIX } from './release.ts'
import { PackageValidationError } from './nupkg.ts'
import { retryUpdate, transientUpdateFailure } from './retry.ts'
import { listenForSetupExit, setupExitPipe } from './overinstall.ts'
import { ADOPTION_STAGE, reportAdoptionFailure, type AdoptionStage } from './adoption.ts'
import {
  failedImageRequest,
  updateRepairTarget,
  updateRepairSelection,
  updateRepairMode,
  repairInstalledUpdate,
} from './repair.ts'
import { verifyApplication } from './terminal.ts'
import { installationFromImage } from './repairimage.ts'
import { beginDomains } from '../../../distribution/native/domains.cjs'
import { removeLegacyCoordination } from '../../../distribution/native/registry.cjs'
import {
  ensureRepairLaunchDirectory,
  pendingOrphanRecovery,
  type RecoveryNative,
  type TerminalRestorationRuntime,
} from './restoration.ts'
import { systemCacheDir } from './cachedir.ts'
import { TRAY_CHANNEL } from '../../common/contracts/tray'
import {
  DEVELOPMENT_CONTROL_ARGUMENT,
  DEVELOPMENT_CONTROL_TIMEOUT_MS,
  startDevelopmentControl,
} from './development.ts'
import {
  FeedbackSubmissionService,
  collectServeFeedbackBundle,
  feedbackSubmissionRequest,
  redactedHostDiagnostics,
  submitConversationFeedback,
} from './submission'
import { readFeedbackSandboxLog, readFeedbackUpdateLog } from './feedback-log.ts'
import {
  applicationResources,
  applicationRenderer,
  applicationExecutable,
  applicationInstallation,
  applicationIcon,
} from './resources.ts'
import {
  prepareWindowsVelopack,
  type PreparedWindowsVelopack,
  type WindowsPreparationStage,
} from './velopack.ts'
import { redactDiagnosticError } from './redaction.ts'
import { installationFailure } from './family.ts'
import {
  restoreUpdateDebugPort,
  updateDebugArguments,
  updateDebugPortArguments,
} from './debuglaunch.ts'
import { ComponentTimer, COMPONENT_TIMING } from './timing.ts'
import { downloadRuntimeComponents, installedRuntimeManifest } from './components.ts'
import {
  inspectWindowsRuntime,
  prepareWindowsRuntime,
  WindowsHandoffCancelled,
  NATIVE_UPDATE_LOG_FILE,
  WindowsHandoffExitUnconfirmed,
} from './transfer.ts'
import { desktopDirectoryWriter, writePrivateRecord } from './writer'
import { createPluginHost } from './plugins'
import { validatePluginBinding } from './skills'
import {
  PLUGIN_SCHEME,
  PLUGIN_SCHEME_PRIVILEGES,
  PLUGIN_NAVIGATION_CHANNEL,
  type PluginSnapshot,
} from '../../common/contracts/plugins'
import { CoordinationReclamation } from './reclamation'
import {
  uncertainRelease,
  type ReclamationNative,
} from '../../../distribution/native/reclamation.cjs'
import { serveAssets, type AssetServer } from './assets'
import { bundledWindowsRuntime } from '../../../distribution/runtime/components.cjs'
import {
  STARTUP_CHANNEL,
  STARTUP_RETRY_CHANNEL,
  STARTUP_PHASE,
  SCHEMA_UPGRADE_REQUIRED,
} from '../../common/contracts/startup'
import { StartupState } from './startupstate'
import { resolveStartupAccountBase } from './backend'
import { desktopPersistence, closeDesktopPersistence } from './persistence'
import { userInfo } from 'node:os'
import {
  applicationBundle,
  explicitUpdateProfile,
  persistUpdateLaunch,
  observeUpdateLaunch,
  pruneUpdateLaunchDirectories,
  restoreUpdateLaunch,
  updateLaunchContextPath,
} from './relaunch.ts'
import { SCHOLARSEED_HOME_ENV } from './storage'
import { DEFAULT_LANGUAGE } from '../../common/localization/catalog'
import { type as systemType } from 'node:os'
import { formatSystemVersion } from './system'
import type { CredentialProfile } from './product'
import { configureNotificationIdentity } from './identity.ts'
import {
  NOTIFICATION_PROTOCOL,
  WindowsNotifications,
  findNotificationUrl,
  notificationAttentionId,
  notificationLaunchAttentionId,
  type ToastNative,
} from './notification.ts'
import { DesktopReminders } from './reminders.ts'
import {
  ATTENTION_CLICK_CHANNEL,
  ATTENTION_READY_CHANNEL,
} from '../../common/contracts/attention.ts'
import { NOTIFICATION_SYNC_CHANNEL } from '../../common/contracts/notifications.ts'
import { cleanupNotificationShortcut } from './shortcut.ts'
import { migrateLegacyHome } from './legacy.ts'
import { WorkbenchHealth } from './health.ts'
import {
  confirmLegacyMacUpdate,
  pendingLegacyMacUpdateToken,
  watchResourceDirectory,
} from './legacy-mac-update.ts'
import type { DomainNative } from '../../../distribution/native/domains.cjs'
import {
  PREFERENCES_SAVE_CHANNEL,
  PREFERENCES_RECONCILE_CHANNEL,
} from '../../common/contracts/preferences'
import { PreferenceDiagnostics } from '../../common/diagnostics/preferences.ts'
import { parsePreferenceSubmission } from '../../common/contracts/preferencesubmission.ts'
import { PreferenceQuiescence } from './quiescence.ts'
import { PREFERENCE_SHUTDOWN_CHANNEL } from '../../common/contracts/quiescence.ts'
import {
  LOGIN_WINDOW_CHANNEL,
  TASK_RECOVERY_CHANNEL,
  TASK_RECOVERY_OUTCOME,
  TASK_RECOVERY_STATUS,
  WINDOW_CLOSE_REQUEST_CHANNEL,
  WINDOW_CLOSE_REPLY_CHANNEL,
  WINDOW_FULLSCREEN_CHANNEL,
} from '../../common/contracts/window'
import {
  createLoginWindowSizing,
  createStartupWindowHandoff,
  createWindowHiding,
  createWorkspaceWindowOptions,
  WINDOWS_PLATFORM,
} from './window'
import { TaskRecovery, installTaskRecoveryFallback, isRecoverySessionId } from './task-recovery'
import {
  BROWSER_DOWNLOAD_NOTICE_CHANNEL,
  BROWSER_FIND_CHANNEL,
  BROWSER_SNAPSHOT_CHANNEL,
  BROWSER_REVEAL_CHANNEL,
  PAGE_ZOOM_FACTORS,
} from '../../common/contracts/browser'
import { createBrowserRegistry } from './browser'
import { TOOLTIP_OVERLAY_CHANNEL } from '../../common/contracts/overlay'
import { createBrowserOverlay, type BrowserOverlayOwner } from './overlay'
import {
  MENU_ACCOUNT_ACTIONS,
  MENU_ACTION,
  MENU_CHANNEL,
  MENU_ERROR,
  isAccountMenuLanguageValue,
  isAccountMenuAppearanceValue,
  sameMenuTarget,
} from '../../common/contracts/menu'
import { createMenuOwner, MenuActionRegistry, type MenuOwner } from './menuhost'
import { registerBrowserIpc } from './browseripc'
import { WorkbenchToolHost } from './workbenchtools'
import { WORKBENCH_TOOL_CHANNEL } from '../../common/contracts/workbenchtools'
import { createPortalHost, createPortalGroup } from './portal'
import { raiseNativeLayers } from './layers'
import { SETTINGS_PORTAL } from '../../common/contracts/settings'
import {
  CONVERSATION_PORTAL,
  FOREGROUND_PORTAL,
  RESIZE_PORTAL,
  RESIZE_PORTAL_CAPACITY,
  UPDATE_PORTAL,
} from '../../common/contracts/portal'
import { createBrowserPolicy } from './policy'
import { createBrowserReadGrants, type BrowserReadScope } from './grant'
import { inspectProductSearchOrigin, runBrowserSearch } from './search'
import { agentFailureCode, createAgentBrowserController } from './agent'
import { registerBrowserApprovalIpc, registerBrowserHistoryApprovalIpc } from './approval'
import { createLegacyBrowserHost, type ActiveBrowserHost } from './browserhost'
import { createCdpBroker } from './cdp'
import { createStorageConsumer, FixedStorageHelper } from './vaultstorage'
import { url as inspectorUrl } from 'node:inspector'
import { VaultOwner } from './vault'
import { createVaultDebugPolicy } from './vaultdebug'
import { createVaultIpc, PROTECTED_ASSETS, type ProtectedCleanupReport } from './vaultipc'
import { VAULT_CHANNEL, VAULT_ERROR, type VaultStatus } from '../../common/contracts/vault'
// index.ts — Electron main entry.
//

import {
  app,
  autoUpdater,
  BrowserWindow,
  clipboard,
  ClipboardItem,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  powerMonitor,
  protocol,
  shell,
  session,
  WebContentsView,
  type OpenDialogOptions,
} from 'electron'
import {
  SKILLS_CHANNEL,
  skillRequest,
  type DeviceSkillRequest,
  type DeviceSkillResponse,
} from '../../common/contracts/skills'
import {
  MCP_SETTINGS_CHANNEL,
  mcpSettingsRequest,
  type McpSettingsRequest,
  type McpSettingsResponse,
} from '../../common/contracts/mcp-settings'
import {
  TRANSLATION_CHANNEL,
  TRANSLATION_PATH,
  TRANSLATION_TIMEOUT_MS,
  translationRequest,
  type TranslationRequest,
  type TranslationReply,
} from '../../common/contracts/translation'
import {
  SUBSCRIPTION_CHANNEL,
  subscriptionLoginPath,
  subscriptionAuthorizationUrl,
  type SubscriptionRequest,
  type SubscriptionReply,
} from '../../common/contracts/subscriptions'
import { PREVIEW_UPDATE_IPC } from '../../common/contracts/updates.ts'
import type { PreviewUpdatePolicy } from '../../common/contracts/updates.ts'
import { previewScope, samePreviewArtifact } from './preview.ts'
import { randomUUID } from 'crypto'
import { existsSync, realpathSync } from 'fs'
import { resolveDeviceIdentity } from './device'
import { writeFile } from 'fs/promises'
import { homedir, hostname, platform as osPlatform } from 'os'
import { dirname, join, resolve } from 'path'
import type { BackendHandle } from './backend'
import { BackendMaintenanceRejected } from './backend-control.ts'
import {
  startBackend,
  stopBackend,
  drainRetiringBackendDownloads,
  requireCleanBackendStop,
  type BackendStopResult,
  runtimeStoreRoot,
  BACKEND_LOG_FILE,
  LOGS_DIRNAME,
  resolveProductConfig,
  waitForHealth,
  backendHostProcessKey,
  writeBackendDiagnostic,
  backendUpdateControl,
  HOST_PROCESS_HEADER,
} from './backend'
import {
  FEEDBACK_DIAGNOSTICS_CHANNEL,
  FEEDBACK_SUBMIT_CHANNEL,
  FEEDBACK_BUNDLE_PATH,
  FEEDBACK_LIMITS,
  feedbackSubmissionForm,
  FEEDBACK_CAPTURE_CHANNEL,
  FEEDBACK_SHORTCUT_CHANNEL,
  FEEDBACK_CAPTURE_ERROR,
  FEEDBACK_CLIPBOARD_IMAGE_CHANNEL,
  FEEDBACK_CLIPBOARD_IMAGE_ERROR,
  FEEDBACK_SCREENSHOT_MIME_TYPE,
} from '../../common/contracts/feedback'
import {
  captureFeedbackScreenshot,
  matchesFeedbackShortcut,
  isFeedbackCaptureSender,
  writeFeedbackClipboardImage,
} from './feedback'
import {
  REFRESH_AHEAD_SECONDS,
  REFRESH_CHECK_INTERVAL_MS,
  accessExpSeconds,
  loadRefreshToken,
  refreshTokens,
  revokeRefreshFamily,
  saveRefreshToken,
} from './auth-refresh'
import { runShoot, runLiveTurn, runModeCheck } from './shoot'
import { appsForFile, openPathWith } from './appsForFile'
import { runDrive } from './drive'
import { runWorkbenchCheck } from './workbench'
import { runPackageCheck } from './packagecheck'
import { installContentSecurityPolicy, mainWindowContentSecurityPolicy } from './csp'
import { installNetworkDiagnostics } from './latency'
import { finishHeadlessCheck } from './headless'
import { COMPONENT_CHECK_ARGUMENT, renderComponent, runComponentCheck } from './componentcheck'
import {
  loadRendererPreferences,
  commitRendererPreferences,
  reconcileRendererPreferences,
  saveBrowserAutomationPreference,
} from './preferences'
import {
  applyMainLanguage,
  mainLocalization,
  startupFailureTitle,
  storageFailureMessage,
} from './localization'
import { backendFailureMessage, updateInstallFailure, type BackendFailure } from './failure'
import { resolveStartupBudgetMs } from './startupmarker'
import {
  coordinationRoot,
  selectStorage,
  publishStorage,
  desktopStorage,
  desktopHome,
  commitDataHome,
  canCommitDataHome,
  StorageConfigError,
} from './storage'
import { loginNavigation } from './lease-navigation.ts'
import { DesktopHandoff, type AdoptOutcome, type DesktopAuthSnapshot } from './handoff'
import {
  drainInbox,
  INBOX_DRAIN_INTERVAL_MS,
  parkCallbackUrl,
  type HandoffInboxDependencies,
} from './handoff-inbox'
import { reportReceipt } from './receipt'
import { createHandoffCoordinator } from './handoff-local'
import { listenForLoginCallback } from './loopback'
import { findCallbackUrl, handoffFingerprint, parseCallbackUrl } from './handoff-url'
import { callbackTimingLine, findCallbackTiming } from './handoff-timing'
import { processIntegrityLevel } from './integrity'
import { showStartupScreen, type StartupScreen } from './startup'
import {
  MacStartupAdmissionError,
  recoverStartupAdmission,
  reportMacRepair,
  confirmImageRetirement,
  confirmImageSelection,
  reportImageRepairFailure,
} from './admission'
import * as updater from './updater'
import { STARTUP_BUILD_NUMBER, clientVersion, isNewerRelease } from './version'
import { clientReleaseForLogin } from './release-report'
import type {
  StartUpdateResult,
  LatestVersionMeta,
  UpdateCheckResult,
  UpdateProgress,
  UpdateSnapshot,
} from '../../common/contracts/updates'
import {
  LOCAL_LANE_UPDATE_REASON,
  UNSUPPORTED_UPDATE_ARCH,
  UPDATE_HEALTH_CHANNEL,
  sameUpdateArtifactIdentity,
  updateCandidateKey,
  updateHandoffBlocked,
  updateHandoffAction,
} from '../../common/contracts/updates'
import { AuthorizationScope, PathAuthorizer, isAuthorizationScope } from './authorization'
import { saveFileCopy, savePathCopy, SAVE_COPY_SENDER_ERROR } from './save'
import { blocksRendererReload, prepareRendererLoad } from './reload'
import { loadStartupWindow, waitForStartupWindow } from './loading'
import { acquireRemoteImage, readSelectedImage } from './images'
import {
  REMOTE_IMAGE_CHANNEL,
  OfficeImageError,
  type OfficeImageResult,
  type RemoteImageResult,
} from '../../common/contracts/images'
import {
  protocolClientArguments,
  requiresSingleInstanceLock,
  resolveDeveloperToolsEnabled,
} from './environment'
import { writeClipboardContent } from './clipboard'
import { canCopySelection, SELECTION_COPY_ROLE } from './contextmenu'
import { openSystemPermission, readSystemPermissions } from './permissions'
import type { SystemPermissionTarget } from '../../common/contracts/permissions'
import { externalWebUrl } from './external'
import { DEFAULT_SERVE_URL } from '../../common/config/endpoints'
import { installApplicationMenu } from './menu'
import { createWindowController } from './tray'
import { DiagnosticLog, isRendererDiagnostic } from './logfile'
import { AsyncFileLog } from './logging'
import { advancesArtifact, backgroundPreparationPolicy, UpdatePreparation } from './preparation.ts'
import { nextUpdateCheckAt, UpdateChecks } from './checks.ts'
import { decideUpdateRecovery, macRestartFailure, type MacRestartReadiness } from './recovery.ts'
import { retryableSquirrelObservation } from './squirrel.ts'
import {
  IMPORT_PICKER_TARGET,
  IMPORT_PICKER_CHANNEL,
  IMPORT_PICKER_PREVIEW,
  isImportPickerTarget,
  supportsImportPickerTarget,
  type ImportPickerTarget,
} from '../../common/contracts/picker'
import { TRASH_NOT_COMPLETED_ERROR, waitForTrashCompletion } from './trash'
import {
  CLIPBOARD_PASTE_CHANNEL,
  CLIPBOARD_WRITE_CONTENT_CHANNEL,
  type ClipboardContentPayload,
} from '../../common/contracts/clipboard'

protocol.registerSchemesAsPrivileged([
  { scheme: PLUGIN_SCHEME, privileges: PLUGIN_SCHEME_PRIVILEGES },
])
const FAILURE_CODES = {
  clipboardForbidden: 'clipboard_forbidden',
} as const
// Synchronize Electron's notification identity with the installed shortcut before windows exist.
configureNotificationIdentity(app, process.platform)

const storageNative = require('./lease.node') as DomainNative
const nativeRepair =
  process.platform === 'darwin'
    ? (require('./repair.node') as {
        open(configuration: string): { observe(): string; repair(): void; close(): void }
      })
    : null
const coordinationReclamation = new CoordinationReclamation(
  storageNative as ReclamationNative,
  coordinationRoot,
  pushLog
)
let completeUpdateLaunch: (() => void) | undefined
let macShutdownReady = false
let updateStartupVerification: UpdateSnapshot['startupVerification']

let backend: BackendHandle | null = null
let lastBackendFailure: BackendFailure | null = null
let mainWindow: BrowserWindow | null = null
let desktopReminders: DesktopReminders | null = null
let attentionRendererReady = false
let pendingAttentionId: string | null = null
let mainWindowHiding: ReturnType<typeof createWindowHiding> | null = null
const toastNative =
  process.platform === 'win32'
    ? // eslint-disable-next-line @typescript-eslint/no-require-imports -- Load the native platform binding only on Windows.
      (require('./notification.node') as ToastNative & {
        programs(): string
        shortcutId(path: string): string
      })
    : null
const windowsNotifications = toastNative
  ? new WindowsNotifications(toastNative, logWindowLifecycle)
  : null
let browserHost: ActiveBrowserHost | null = null
declare const __VAULT_PROTECTED_WATCH_UNSUPPORTED__: boolean
declare const __VAULT_PROTECTED_BINDING__: string
const VAULT_COMPILED_BINDING = __VAULT_PROTECTED_BINDING__
const [, VAULT_COMPILED_GENERATION, VAULT_COMPILED_MANIFEST_DIGEST] =
  VAULT_COMPILED_BINDING.split(':')
let browserVault: VaultOwner | null = null
let browserVaultIpc: ReturnType<typeof createVaultIpc> | null = null
const retiredProtectedOwners = new Set<ReturnType<typeof createVaultIpc>>()
const protectedCleanupTasks = new Map<ReturnType<typeof createVaultIpc>, Promise<void>>()
const protectedCleanupReports = new Map<ReturnType<typeof createVaultIpc>, ProtectedCleanupReport>()
function protectedOwners(): ReturnType<typeof createVaultIpc>[] {
  return [...retiredProtectedOwners, ...(browserVaultIpc ? [browserVaultIpc] : [])]
}
function secretCustodyReady(): boolean {
  return protectedOwners().every((owner) => owner.secretCustodyReady())
}
function projectVaultStatus(status: VaultStatus): VaultStatus {
  return secretCustodyReady() ? status : { ...status, error: VAULT_ERROR.unavailable }
}
function publishVaultStatus(window: BrowserWindow, status: VaultStatus): void {
  try {
    if (!window.webContents.isDestroyed())
      window.webContents.send(VAULT_CHANNEL.changed, projectVaultStatus(status))
  } catch {
    protectedCleanupDiagnostic('status_publish_failed')
  }
}
function protectedCleanupDiagnostic(code: string): void {
  try {
    pushLog(`[vault-cleanup] code=${code}\n`)
  } catch {}
}
function consumeProtectedCleanupReport(
  owner: ReturnType<typeof createVaultIpc>,
  report: ProtectedCleanupReport
): void {
  if ((protectedCleanupReports.get(owner)?.revision ?? -1) > report.revision) return
  protectedCleanupReports.set(owner, report)
  if (report.status === 'pending') ownProtectedCleanupReport(owner)
  protectedCleanupDiagnostic(
    `${report.owner}:${report.revokeId}:${report.status}:${report.codes.join(',')}`
  )
  if (
    report.status === 'closed' &&
    owner.secretCustodyReady() &&
    retiredProtectedOwners.delete(owner)
  )
    protectedCleanupReports.delete(owner)
  if (browserVault && mainWindow) publishVaultStatus(mainWindow, browserVault.status())
}
function ownProtectedCleanupReport(previous: ReturnType<typeof createVaultIpc>): void {
  if (protectedCleanupTasks.has(previous)) return
  const task = previous
    .cleanupReport()
    .then((report) => consumeProtectedCleanupReport(previous, report))
    .catch(() => protectedCleanupDiagnostic('report_consumer_failed'))
    .finally(() => {
      protectedCleanupTasks.delete(previous)
    })
  protectedCleanupTasks.set(previous, task)
}
function retireBrowserVaultIpc(): void {
  const previous = browserVaultIpc
  if (!previous) return
  retiredProtectedOwners.add(previous)
  previous.dispose()
  ownProtectedCleanupReport(previous)
  browserVaultIpc = null
}
let browserStorage: ReturnType<typeof createStorageConsumer> | null = null
const browserStorageOwners = new Set<ReturnType<typeof createStorageConsumer>>()
function retireBrowserStorage(): void {
  const previous = browserStorage
  browserStorage = null
  if (!previous) return
  previous.close()
  void previous.drain().then(
    () => {
      browserStorageOwners.delete(previous)
    },
    (error) => pushLog(`[browser] storage helper drain failed: ${String(error)}\n`)
  )
}
let browserStorageWindowGeneration = 0
const BROWSER_OVERLAY_PARTITION_PREFIX = 'browser-overlay-'
let browserOverlay: BrowserOverlayOwner | null = null
let browserTooltip: BrowserOverlayOwner | null = null
const BROWSER_MENU_PARTITION_PREFIX = 'browser-menu-'
let browserMenu: MenuOwner | null = null
let browserMenuTargetSubscription: (() => void) | null = null
let browserPolicy: ReturnType<typeof createBrowserPolicy> | null = null
let browserGrants: ReturnType<typeof createBrowserReadGrants> | null = null
let browserAgentController: ReturnType<typeof createAgentBrowserController> | null = null
const browserActionFence = new Set<string>()
let browserGrantPolicySubscription: (() => void) | null = null
let browserGrantTargetSubscription: (() => void) | null = null
let browserGrantScopeSubscription: (() => void) | null = null
let setLoginWindowVisible: ReturnType<typeof createLoginWindowSizing> | null = null
let runtimePreparation: AbortController | null = null
let startupScreen: StartupScreen | null = null
let startupScreenStartedAt: number | null = null
let windowLifecycleLog: AsyncFileLog | null = null
let windowDiagnostics: DiagnosticLog | null = null
const WINDOW_LIFECYCLE_LOG_FILENAME = 'window.log'
const windowController = createWindowController({
  requestSnapshot: (requestId) => sendToMainWindow(TRAY_CHANNEL.request, requestId),
  navigate: (target) => {
    sendToMainWindow(TRAY_CHANNEL.navigate, target)
  },
  localizer: mainLocalization,
  revealWindow: (reason) => revealMainWindow(reason),
  markQuitting: () => {
    appQuitting = true
  },
  log: logWindowLifecycle,
})
const SCHOLARSEED_DEFAULT_WORKSPACE_ENV = 'SCHOLARSEED_DEFAULT_WORKSPACE'
const SCHOLARSEED_SERVE_URL_ENV = 'SCHOLARSEED_SERVE_URL'
const SCHOLARSEED_SERVE_WORKSPACE_ENV = 'SCHOLARSEED_SERVE_WORKSPACE'
const REMOTE_SERVE_WORKSPACE = 'remote'
const SCHOLARSEED_DEVTOOLS_ENV = 'SCHOLARSEED_DEVTOOLS'
const MAIN_DEVTOOLS_DOCK_MODE = 'detach'
const MACOS_PLATFORM = 'darwin'
const MOCK_KEYCHAIN_SWITCH = 'use-mock-keychain'
const DEFAULT_API_BASE = DEFAULT_SERVE_URL
const ROOT_ROUTE = '/'
const BACKEND_RESTART_BASE_DELAY_MS = 1000
const BACKEND_RESTART_MAX_DELAY_MS = 15_000
const BACKEND_PORT_REUSE_ATTEMPTS = 2
// 安装进行中拦截退出的上限（bug 87253073）：准备链每一步都有超时，但最坏情况累加仍可能到
// 十几分钟；期间 before-quit 一律 preventDefault 会把用户锁在应用里（遮罩还承诺「即将关闭」）。
// 超过这个时长仍没结束，放行退出：残留挂载由下一次启动的 stale-mount 清扫回收。
const UPDATE_INSTALL_QUIT_BLOCK_CAP_MS = 300_000
// 取消 IPC 在没有进行中安装时的机器可读错误：不进 UI 文案，故不走 locale（i18n 门禁同口径）。
const NO_INSTALL_IN_PROGRESS = 'no installation in progress'
const BROKEN_STREAM_ERROR_CODES = new Set(['EPIPE', 'EIO'])
// macOS supports a unified file/directory panel. Windows and Linux resolve the
// mixed property set as directory-only, so the renderer offers separate targets there.
const IMPORT_PICKER_DIALOGS: Record<
  ImportPickerTarget,
  {
    titleKey: 'dialogs.importResource' | 'dialogs.importFile' | 'dialogs.importDirectory'
    options: OpenDialogOptions
  }
> = {
  [IMPORT_PICKER_TARGET.RESOURCE]: {
    titleKey: 'dialogs.importResource',
    options: { properties: ['openFile', 'openDirectory', 'multiSelections'] },
  },
  [IMPORT_PICKER_TARGET.FILE]: {
    titleKey: 'dialogs.importFile',
    options: { properties: ['openFile', 'multiSelections'] },
  },
  [IMPORT_PICKER_TARGET.DIRECTORY]: {
    titleKey: 'dialogs.importDirectory',
    options: { properties: ['openDirectory', 'multiSelections'] },
  },
}
const isShoot = process.argv.includes('--shoot')
const isModeCheck = process.argv.includes('--mode-check')
const sayIdx = process.argv.indexOf('--say')
const sayMessage = sayIdx >= 0 ? process.argv[sayIdx + 1] : null
const driveIdx = process.argv.indexOf('--drive')
const driveDir = driveIdx >= 0 ? process.argv[driveIdx + 1] : null
// MVP 0.2 工作台产品流程验收: 在真实渲染进程里点真实 DOM, 每步回读后端核对落盘。
const isWorkbenchCheck = process.argv.includes('--workbench-check')
const packageCheckIndex = process.argv.indexOf('--package-check')
const packageCheckResult = packageCheckIndex >= 0 ? process.argv[packageCheckIndex + 1] : null
const headless =
  isShoot ||
  isModeCheck ||
  Boolean(sayMessage) ||
  Boolean(driveDir) ||
  isWorkbenchCheck ||
  Boolean(packageCheckResult)
let apiBase = DEFAULT_API_BASE
let assetServer: AssetServer | null = null
let rendererBase = ''
let launchAccountBase = ''
let windowServices: BrowserWindow | null = null
let startupFinalized = false
const startupState = new StartupState((snapshot) => sendToMainWindow(STARTUP_CHANNEL, snapshot))
let backendManaged = false
const attachedServeUrl = (process.env[SCHOLARSEED_SERVE_URL_ENV] || '').replace(/\/+$/, '')
const remoteServeWorkspace =
  Boolean(attachedServeUrl) &&
  process.env[SCHOLARSEED_SERVE_WORKSPACE_ENV] === REMOTE_SERVE_WORKSPACE
let mainRendererOrigin: string | null = null
let mainRendererNavigationEpoch = 0
let taskRecoveryOwner: TaskRecovery | undefined
let appQuitting = false
let startupFailureReports = 0
let startupAdmissionResolved = process.platform !== MACOS_PLATFORM || !app.isPackaged
let backendRestartAttempts = 0
let backendRestartTimer: ReturnType<typeof setTimeout> | null = null
let backendStart: Promise<boolean> | null = null
let lastBackendPort: number | undefined
let ipcHandlersRegistered = false
let updateInstallationInProgress = false
let updateRestartRequested = false
// 进行中安装的取消信号与拦截起点（bug 87253073）：遮罩的「取消安装」靠它 abort 准备链，
// before-quit 的拦截靠它算已拦截时长、到上限放行。
let updateInstallAbort: AbortController | null = null
let macInstallCommit: Promise<StartUpdateResult> | null = null
let updateInstallBlockingSince: number | null = null
let updateSnapshot: UpdateSnapshot | null = null
let macStartupDecision: updater.MacStartupAdmission | undefined
let pendingUpdateLaunch: ReturnType<typeof observeUpdateLaunch> = null
let previewPolicyChanging = false
// 弹窗收起确认。主进程是唯一权威：渲染层 origin 含后端随机端口，写在那边的确认跨不了重启。
let updateAnnouncedKey: string | null = null
let refreshNamespace = 'distribution'
// 深链早于主窗口到达（macOS open-url 冷启动）时暂存，createWindow 后消费。
let pendingProtocolUrl: string | null = null
// 首页认领闸：本进程内首页一旦被关闭（登录采纳成功或显式跳过）就不再弹；在此之前
// 渲染层每次挂载都能认领 —— dev 链路上 Vite 依赖优化会在启动后整页 reload 一次，
// 「每进程只认领一次」会被那次 reload 吃掉，用户只看到 401 失败屏而不是首页。
let landingResolved = false
const pathAuthorizer = new PathAuthorizer()
const allowedOpenWithApps = new Set<string>()

const logBuffer: string[] = []
let stdoutUnavailable = false

function isBrokenPipe(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    BROKEN_STREAM_ERROR_CODES.has(String((error as NodeJS.ErrnoException).code))
  )
}

// Electron can be launched by a shell or a test runner whose stdout pipe closes
// before the app and its backend do. Logging must never take down the main process.
process.stdout.on('error', (error) => {
  if (isBrokenPipe(error)) stdoutUnavailable = true
})
process.stderr.on('error', (error) => {
  if (isBrokenPipe(error)) stdoutUnavailable = true
})

function writeStdout(line: string): void {
  if (stdoutUnavailable || process.stdout.destroyed || !process.stdout.writable) return
  try {
    process.stdout.write(line, (error) => {
      if (error && isBrokenPipe(error)) stdoutUnavailable = true
    })
  } catch (error) {
    if (isBrokenPipe(error)) stdoutUnavailable = true
  }
}

function pushLog(line: string): void {
  logBuffer.push(line)
  while (logBuffer.length > 800) logBuffer.shift()
  writeStdout(line)
  sendToMainWindow('scholarseed:backend-log', line)
}

function handleFeedbackShortcut(event: Electron.Event, input: Electron.Input): void {
  const window = aliveMainWindow()
  if (!window || !window.isFocused() || !matchesFeedbackShortcut(input, process.platform)) return
  event.preventDefault()
  window.webContents.send(FEEDBACK_SHORTCUT_CHANNEL)
}

function aliveMainWindow(): BrowserWindow | null {
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return null
  return mainWindow
}

function sendToMainWindow(channel: string, ...args: unknown[]): boolean {
  const win = aliveMainWindow()
  if (!win || win.webContents.isCrashed()) return false
  win.webContents.send(channel, ...args)
  return true
}

function isMainWindowSender(
  sender: Electron.WebContents,
  senderFrame?: Electron.WebFrameMain | null
): boolean {
  const win = aliveMainWindow()
  if (!win || sender !== win.webContents) return false
  return senderFrame === undefined || senderFrame === win.webContents.mainFrame
}

const workbenchToolHost = new WorkbenchToolHost(
  ({ contents, frame, generation }) =>
    !appQuitting &&
    generation === mainRendererNavigationEpoch &&
    isMainWindowSender(contents, frame) &&
    URL.canParse(frame.url) &&
    new URL(frame.url).origin === mainRendererOrigin
)
function taskRecovery(): TaskRecovery {
  return (taskRecoveryOwner ??= new TaskRecovery(desktopStorage().userData, logTaskRecovery))
}

function logTaskRecovery(message: string): void {
  logWindowLifecycle(`[task-recovery] ${message}\n`)
}

function isTaskRecoverySender(
  event: Pick<Electron.IpcMainInvokeEvent, 'sender' | 'senderFrame'>
): boolean {
  const frame = event.senderFrame
  return (
    !appQuitting &&
    !!frame &&
    isMainWindowSender(event.sender, frame) &&
    URL.parse(frame.url)?.origin === mainRendererOrigin
  )
}

function logWindowLifecycle(line: string): void {
  windowLifecycleLog ??= new AsyncFileLog(
    join(desktopHome(), LOGS_DIRNAME, WINDOW_LIFECYCLE_LOG_FILENAME),
    { scope: 'window' }
  )
  desktopPersistence().diagnostics((entry) => {
    void windowLifecycleLog?.write(entry, true)
  })
  windowDiagnostics ??= new DiagnosticLog(windowLifecycleLog, (entry) =>
    writeBackendDiagnostic(backend, entry)
  )
  windowDiagnostics.write(`${new Date().toISOString()} pid=${process.pid} ${line}`)
  pushLog(line)
}

function logPreferenceDiagnostic(line: string): void {
  console.info(line)
  logWindowLifecycle(`${line}\n`)
}

function configureCredentialProvider(profile: CredentialProfile, sessionData: string): void {
  refreshNamespace = profile.refreshNamespace
  app.setPath('sessionData', sessionData)
  if (profile.keyProvider === 'mock_keychain') {
    app.commandLine.appendSwitch(MOCK_KEYCHAIN_SWITCH)
    pushLog('[shell] local credential profile enabled without macOS Keychain access\n')
    return
  }
  if (app.commandLine.hasSwitch(MOCK_KEYCHAIN_SWITCH)) {
    throw new Error('distribution credential profile rejects use-mock-keychain')
  }
}

/**
 * 把主进程持有的弹窗收起确认盖到快照上。
 *
 * 每个出口都要过这一道：部分发布点是新构造的对象而不是展开当前快照，漏盖就等于把用户
 * 的确认丢掉，「更新内容」弹窗下次启动会重新自动弹。
 */
function withAnnouncedKey(snapshot: UpdateSnapshot): UpdateSnapshot {
  return updateAnnouncedKey ? { ...snapshot, announcedKey: updateAnnouncedKey } : snapshot
}

const preparationPolicy = backgroundPreparationPolicy(process.platform)
let latestUpdateCandidate: LatestVersionMeta | null = null
let lastPreparationDeferral: string | null = null

function publishUpdateSnapshot(next: UpdateSnapshot, archiveLimitedId?: string): UpdateSnapshot {
  // Once superseded, the previous success must not come back when the new result clears.
  if (
    updateStartupVerification === 'verified' &&
    (next.candidate ||
      next.phase === 'failed' ||
      next.phase === 'rolled-back' ||
      next.error ||
      next.errorFallback ||
      next.rollbackVersion !== undefined)
  ) {
    updateStartupVerification = undefined
  }
  const stamped = withAnnouncedKey({
    ...next,
    startupVerification: updateStartupVerification,
    latestCandidate:
      preparationPolicy &&
      next.candidate &&
      latestUpdateCandidate &&
      latestUpdateCandidate.id !== archiveLimitedId &&
      !updatePreparation.isArchiveLimited(latestUpdateCandidate) &&
      isNewerRelease(
        { version: next.candidate.version, buildNumber: next.candidate.build_number },
        { version: latestUpdateCandidate.version, buildNumber: latestUpdateCandidate.build_number }
      ) === true
        ? latestUpdateCandidate
        : undefined,
    restartPending:
      next.phase !== 'preparing' &&
      updateInstallAbort !== null &&
      !updateInstallAbort.signal.aborted,
    restartPreparing:
      next.phase === 'preparing' &&
      updateInstallAbort !== null &&
      !updateInstallAbort.signal.aborted,
  })
  updateSnapshot = stamped
  sendToMainWindow('scholarseed:update-state', stamped)
  return stamped
}

// 安装进行中标记的唯一写入口：同时维护 before-quit 拦截的起点时刻。拦截不设上限就会把
// 用户锁死在应用里（bug 87253073），起点时刻是上限判定的唯一依据，不能和标记分开写。
function setUpdateInstallationInProgress(active: boolean): void {
  updateInstallationInProgress = active
  updateInstallBlockingSince = active ? (updateInstallBlockingSince ?? Date.now()) : null
}

// 下载与安装两段共用同一个进度出口：把进度并进权威快照后广播。渲染层只读快照，
// 不再另开一条并行的进度通道 —— 两个通道必然各说一套。
function publishUpdateProgress(progress: UpdateProgress): void {
  if (progress.phase === 'installing') setUpdateInstallationInProgress(true)
  publishUpdateSnapshot({
    ...currentUpdateSnapshot(),
    phase: progress.phase,
    percent: progress.percent,
    receivedBytes: progress.receivedBytes,
    installStage: progress.install_stage,
    installation: progress.installation,
    error: undefined,
    errorFallback: undefined,
    errorOrigin: undefined,
    resumable: undefined,
  })
}

function currentUpdateSnapshot(): UpdateSnapshot {
  if (!updateSnapshot) {
    updateAnnouncedKey = updater.readAnnouncedKey()
    updateSnapshot = withAnnouncedKey(
      updater.updateLaneUnsupported(pushLog) || !updater.archType()
        ? {
            phase: 'unsupported',
            currentVersion: app.getVersion(),
            reason: updater.archType() ? LOCAL_LANE_UPDATE_REASON : UNSUPPORTED_UPDATE_ARCH,
          }
        : process.platform === WINDOWS_PLATFORM
          ? { phase: 'idle', currentVersion: app.getVersion() }
          : updater.initialUpdateSnapshot(pushLog, macStartupDecision)
    )
  }
  return updateSnapshot
}

function backgroundMacSource(snapshot: UpdateSnapshot): boolean | undefined {
  if (
    !snapshot.candidate ||
    (snapshot.phase !== 'available' && snapshot.phase !== 'failed') ||
    snapshot.errorOrigin === 'install' ||
    updateHandoffBlocked(snapshot.errorFallback) ||
    !loadRendererPreferences().autoDownloadUpdates
  )
    return false
  return updater.canResumeMacSourceInBackground(snapshot.candidate)
}

// A listing may fail after a peer's refusal was persisted. Retire only the exact local
// Velopack receipt; a different observed release may still be eligible for preparation.
async function reconcileWindowsPreparation(
  result: UpdateCheckResult | null,
  isActive: () => boolean,
  restoreReceipt?: 'retry' | 'withdrawn-offer' | 'revalidated'
): Promise<UpdateCheckResult | null> {
  const snapshot = currentUpdateSnapshot()
  const receipt = windowsPrepared
  const observationError =
    snapshot.errorOrigin === 'check' || snapshot.errorOrigin === 'preparation'
  const current = () => isActive() && (!result || updater.isCurrentPreviewResult(result, pushLog))
  const candidate = snapshot.candidate
  if (
    !candidate ||
    previewPolicyChanging ||
    updateInstallAbort ||
    updateRestartRequested ||
    updateInstallationInProgress ||
    updateHandoffBlocked(snapshot.errorFallback) ||
    !current()
  )
    return null

  const queued = updatePreparation.latest
  const listed = result?.latest
  const aheadOfListing = (artifact: LatestVersionMeta) =>
    listed &&
    isNewerRelease(
      { version: listed.version, buildNumber: listed.build_number },
      { version: artifact.version, buildNumber: artifact.build_number }
    ) === true
  if (updatePreparation.running) {
    // A delayed listing cannot cancel an eligible download that is already in progress.
    const preparing = updatePreparation.candidate
    if (
      result &&
      preparing &&
      aheadOfListing(preparing) &&
      updater.updateCandidateEligible(preparing, pushLog) &&
      current()
    )
      return result
    return null
  }
  const newerOffer = queued && aheadOfListing(queued)
  if (!receipt) {
    // A failed attempt and a newer offer observed during its download have independent eligibility.
    const desired = updatePreparation.candidate
    if (
      !queued ||
      (result && (!result.has_update || !newerOffer)) ||
      (snapshot.phase !== 'available' &&
        (snapshot.phase !== 'failed' || snapshot.errorOrigin === 'install')) ||
      (!samePreviewArtifact(queued, candidate) &&
        (!desired || !samePreviewArtifact(desired, candidate)))
    )
      return null
    const distinctOffer = desired && !samePreviewArtifact(queued, desired)
    const retry = desired && updatePreparation.isRetryableDownload(desired) ? desired : null
    if (!result && (!distinctOffer || !retry)) return null
    const eligible = updater.updateCandidateEligible(queued, pushLog)
    if (!current()) return result
    // A fresh lower listing may replace a package whose verification definitively failed.
    const invalidPackage = !distinctOffer && desired && updatePreparation.isInvalidPackage(desired)
    if (eligible && !invalidPackage) {
      if (!result) {
        if (
          retry &&
          !updater.updateCandidateEligible(retry, pushLog) &&
          current() &&
          updatePreparation.retirePrepared(queued)
        ) {
          latestUpdateCandidate = queued
          publishUpdateSnapshot({
            phase: 'available',
            currentVersion: snapshot.currentVersion,
            candidate: queued,
          })
        }
        return null
      }
      if (!distinctOffer && snapshot.phase === 'failed' && !retry) return null
      if (!distinctOffer && snapshot.phase === 'failed' && snapshot.errorOrigin === 'check')
        publishUpdateSnapshot({
          ...snapshot,
          error: undefined,
          errorOrigin: 'download',
          errorFallback: 'download_failed',
        })
      return { ...result, latest: queued }
    }
    if (eligible && result && listed && !updater.updateCandidateEligible(listed, pushLog))
      return { ...result, has_update: false, latest: null }
    if (distinctOffer && retry && updater.updateCandidateEligible(retry, pushLog)) {
      if (!current()) return result
      latestUpdateCandidate = null
      publishUpdateSnapshot({
        phase: 'failed',
        currentVersion: snapshot.currentVersion,
        candidate: retry,
        errorOrigin: 'download',
        errorFallback: 'download_failed',
        resumable: false,
      })
      if (!updatePreparation.discardSuccessor(queued, retry))
        return result && { ...result, has_update: false, latest: null }
      if (listed && !aheadOfListing(retry)) return result
      updatePreparation.observe(retry)
      return result && { ...result, latest: retry }
    }
    if (!current()) return result
    if (updatePreparation.retirePrepared(null)) {
      latestUpdateCandidate = null
      publishUpdateSnapshot({ phase: 'idle', currentVersion: snapshot.currentVersion })
    }
    return result
  }
  const owner = receipt.candidate
  if (!samePreviewArtifact(owner, candidate)) {
    if (
      (snapshot.phase !== 'available' && !(snapshot.phase === 'failed' && observationError)) ||
      !advancesArtifact(owner, candidate)
    )
      return null
    // A checkpoint failure can leave the displayed offer behind the queue and ahead of the receipt.
    if (updater.updateCandidateEligible(candidate, pushLog))
      return aheadOfListing(candidate) ? result : null
    if (!current()) return result
    latestUpdateCandidate = null
    publishUpdateSnapshot({
      phase: 'failed',
      currentVersion: snapshot.currentVersion,
      candidate: owner,
      errorOrigin: 'check',
      errorFallback: 'activation_candidate_changed',
    })
    return reconcileWindowsPreparation(result, isActive, 'withdrawn-offer')
  }
  if (!(snapshot.phase === 'ready' || (snapshot.phase === 'failed' && observationError)))
    return null
  const eligible = updater.updateCandidateEligible(owner, pushLog)
  if (!current()) return result
  if (!eligible) {
    latestUpdateCandidate = null
    publishUpdateSnapshot({
      phase: 'failed',
      currentVersion: snapshot.currentVersion,
      candidate: owner,
      errorOrigin: 'check',
      errorFallback: 'activation_candidate_changed',
    })
  }
  const successor = queued && !samePreviewArtifact(queued, owner) ? queued : null
  const allowedSuccessor =
    successor && updater.updateCandidateEligible(successor, pushLog) ? successor : null
  if (!current()) return result

  if (!eligible) {
    // A successful empty preview listing cancels selection. A refused listing
    // cannot cancel an independently eligible offer.
    const keep =
      !result || result.has_update || result.previewRevision === undefined ? allowedSuccessor : null
    previewPolicyChanging = true
    try {
      if (!updatePreparation.retirePrepared(keep)) return result
      windowsPrepared = null
      lastPreparationDeferral = null
      publishUpdateSnapshot(
        keep
          ? { phase: 'available', currentVersion: snapshot.currentVersion, candidate: keep }
          : { phase: 'idle', currentVersion: snapshot.currentVersion }
      )
      await receipt.update.close()
    } catch (error) {
      if (!windowsPrepared)
        publishUpdateSnapshot({
          phase: 'failed',
          currentVersion: snapshot.currentVersion,
          errorOrigin: 'install',
          errorFallback: 'activation_recovery_required',
        })
      throw error
    } finally {
      previewPolicyChanging = false
    }
    if (!result || !current()) return result
    if (
      listed &&
      (samePreviewArtifact(listed, owner) ||
        (successor && !allowedSuccessor && samePreviewArtifact(listed, successor)))
    )
      return { ...result, has_update: !!keep, latest: keep }
    if (keep && (!listed || newerOffer)) return { ...result, has_update: true, latest: keep }
    return result
  }

  const excluded = successor && !allowedSuccessor ? successor : null
  const attempted = updatePreparation.candidate
  const excludedAttempt =
    attempted &&
    !samePreviewArtifact(attempted, owner) &&
    (!successor || !samePreviewArtifact(attempted, successor)) &&
    !updater.updateCandidateEligible(attempted, pushLog)
      ? attempted
      : null
  if (!current()) return result
  if (excluded) {
    latestUpdateCandidate = null
    if (snapshot.latestCandidate) publishUpdateSnapshot(snapshot)
  }
  for (const withdrawn of [excluded, excludedAttempt]) {
    if (!withdrawn) continue
    if (!updatePreparation.discardSuccessor(withdrawn, owner))
      return result && { ...result, has_update: false, latest: null }
    if (result?.latest && samePreviewArtifact(result.latest, withdrawn))
      result = { ...result, has_update: false, latest: null }
  }
  if (
    observationError &&
    (restoreReceipt ||
      (result && (excluded || result.has_update || result.previewRevision === undefined)))
  ) {
    if (
      updater.previewUpdatesEnabled(pushLog) &&
      !updater.previewCandidateValidated(owner, pushLog)
    ) {
      if (snapshot.phase === 'ready')
        publishUpdateSnapshot({
          ...currentUpdateSnapshot(),
          phase: 'failed',
          errorOrigin: 'preparation',
          errorFallback: 'preparation_failed',
        })
      if (restoreReceipt === 'revalidated')
        throw new updater.ActivationCandidateChanged(
          'Preview policy changed during receipt recovery',
          {
            policyChanged: true,
          }
        )
      try {
        await updater.validatePreviewCandidate(owner, pushLog)
      } catch (error) {
        if (!(error instanceof updater.ActivationCandidateChanged)) {
          // A failed owner detail must not hide a newer, independently eligible offer.
          const state = currentUpdateSnapshot()
          if (
            (result?.has_update || (!result && restoreReceipt === 'withdrawn-offer')) &&
            windowsPrepared === receipt &&
            !updatePreparation.running &&
            !previewPolicyChanging &&
            !installationBlocksUpdateCheck() &&
            state.phase === 'failed' &&
            state.errorOrigin !== 'install' &&
            !updateHandoffBlocked(state.errorFallback) &&
            state.candidate &&
            samePreviewArtifact(state.candidate, owner) &&
            current()
          ) {
            const latest = result?.latest
            let waiting = updatePreparation.latest
            if (
              waiting &&
              !samePreviewArtifact(waiting, owner) &&
              !updater.updateCandidateEligible(waiting, pushLog)
            ) {
              // The queue may have been withdrawn while the owner's detail was pending.
              if (!current()) return result
              if (!updatePreparation.discardSuccessor(waiting, owner)) throw error
              if (latestUpdateCandidate && samePreviewArtifact(latestUpdateCandidate, waiting)) {
                latestUpdateCandidate = null
                if (state.latestCandidate) publishUpdateSnapshot(state)
              }
              waiting = null
            }
            const offers = [latest]
            if (waiting && (!latest || !samePreviewArtifact(waiting, latest))) {
              if (!latest || aheadOfListing(waiting)) offers.unshift(waiting)
              else offers.push(waiting)
            }
            const offer = offers.find(
              (entry) =>
                entry &&
                advancesArtifact(owner, entry) &&
                updater.updateCandidateEligible(entry, pushLog)
            )
            if (offer && current()) {
              if (result) return { ...result, has_update: true, latest: offer }
              latestUpdateCandidate = offer
              publishUpdateSnapshot({
                phase: 'available',
                currentVersion: state.currentVersion,
                candidate: offer,
              })
              return null
            }
          }
          throw error
        }
        if (error.evidence?.policyChanged) throw error
        await updater.discardRejectedUpdate(owner, pushLog, error)
      }
      // The receipt, listing generation and successor may have changed during the detail request.
      return reconcileWindowsPreparation(
        result,
        () => isActive() && windowsPrepared === receipt,
        'revalidated'
      )
    }
    latestUpdateCandidate = allowedSuccessor
    publishUpdateSnapshot({
      phase: 'ready',
      currentVersion: snapshot.currentVersion,
      candidate: owner,
      percent: 100,
    })
    return result
  }
  return excluded || aheadOfListing(owner) ? result : null
}

function recoverFailedWindowsPreparation(
  snapshot: UpdateSnapshot
): Promise<StartUpdateResult> | undefined {
  const receipt = windowsPrepared
  if (
    process.platform !== WINDOWS_PLATFORM ||
    !receipt ||
    snapshot.phase !== 'failed' ||
    !(snapshot.errorOrigin === 'check' || snapshot.errorOrigin === 'preparation') ||
    !snapshot.candidate ||
    !samePreviewArtifact(receipt.candidate, snapshot.candidate)
  )
    return undefined
  // The helper already owns these bytes. Recheck this receipt before starting another download.
  return reconcileWindowsPreparation(null, () => windowsPrepared === receipt, 'retry').then(
    () => {
      const current = currentUpdateSnapshot()
      return {
        ok:
          windowsPrepared === receipt &&
          current.phase === 'ready' &&
          !!current.candidate &&
          samePreviewArtifact(current.candidate, receipt.candidate),
      }
    },
    (error) => {
      pushLog(`[update] prepared package recovery failed: ${String(error)}\n`)
      return {
        ok: false,
        errorFallback: currentUpdateSnapshot().errorFallback ?? 'preparation_failed',
      }
    }
  )
}

// Once native preparation owns a candidate, only its exact receipt can activate.
const updateChecks = new UpdateChecks(async (isActive) => {
  const blocked = currentUpdateSnapshot()
  const canObserveHandoff = () =>
    isActive() &&
    currentUpdateSnapshot() === blocked &&
    !completeUpdateLaunch &&
    !macShutdownReady &&
    !updatePreparation.running &&
    !previewPolicyChanging &&
    !updateInstallAbort &&
    !updateRestartRequested &&
    !updateInstallationInProgress &&
    !macMaintenanceUncertain
  let pendingSource: LatestVersionMeta | undefined
  if (
    process.platform === MACOS_PLATFORM &&
    blocked.errorOrigin === 'preparation' &&
    updateHandoffBlocked(blocked.errorFallback) &&
    canObserveHandoff()
  ) {
    if (updateHandoffAction(blocked.errorFallback) === 'check' && blocked.candidate) {
      if (updater.macSourceVerificationPending(blocked.candidate)) pendingSource = blocked.candidate
      else await checkMacRestartReadiness(blocked.candidate)
    } else {
      if (updater.macPreparationRecoveryPending()) {
        await updater.recoverMacPreparation(pushLog, true, blocked.candidate?.build_number, () => {
          if (canObserveHandoff())
            publishUpdateSnapshot({ ...blocked, errorFallback: 'preparation_repair_required' })
        })
      }
      const handoff = canObserveHandoff()
        ? await updater.inspectMacPreparationHandoff(pushLog, 'observe', blocked.candidate)
        : undefined
      if (handoff !== undefined && canObserveHandoff()) {
        const decision = decideUpdateRecovery({
          owner: handoff,
          successorEligibility: 'unrejected',
        })
        if (decision.action === 'prepare') {
          const verified = decision.handoff.verification
          publishUpdateSnapshot(
            verified
              ? { phase: 'available', currentVersion: app.getVersion(), candidate: verified.meta }
              : { phase: 'idle', currentVersion: app.getVersion() }
          )
        } else if (
          blocked.errorFallback !== 'preparation_restart_required' &&
          blocked.errorFallback !== decision.errorFallback
        ) {
          publishUpdateSnapshot({ ...blocked, errorFallback: decision.errorFallback })
        }
      }
    }
  }
  if (
    !pendingSource &&
    process.platform === MACOS_PLATFORM &&
    blocked.candidate &&
    !updateHandoffBlocked(blocked.errorFallback) &&
    canObserveHandoff() &&
    updater.macHandoffCommitted() &&
    backgroundMacSource(blocked)
  )
    pendingSource = blocked.candidate
  let result: UpdateCheckResult
  try {
    result = await updater.checkForUpdate(pushLog, undefined, () =>
      canObserveHandoff() &&
      blocked.errorOrigin !== 'install' &&
      !updateHandoffBlocked(blocked.errorFallback)
        ? updater.readRetainedMacPreparation()?.meta
        : undefined
    )
  } catch (error) {
    if (
      process.platform === WINDOWS_PLATFORM &&
      !(error instanceof updater.ActivationCandidateChanged && error.evidence?.policyChanged) &&
      isActive()
    ) {
      const refused = error instanceof updater.ActivationCandidateChanged
      const revision =
        refused && updater.previewUpdatesEnabled(pushLog)
          ? updater.previewPolicyRevision()
          : undefined
      const current = () =>
        isActive() &&
        (revision === undefined || updater.refreshPreviewPolicyRevision(pushLog) === revision)
      if (windowsPrepared || refused) await reconcileWindowsPreparation(null, current)
      if (refused && !updatePreparation.running && !installationBlocksUpdateCheck()) {
        const snapshot = currentUpdateSnapshot()
        const queued = updatePreparation.latest
        if (
          queued &&
          snapshot.candidate &&
          !previewPolicyChanging &&
          snapshot.errorOrigin !== 'install' &&
          !updateHandoffBlocked(snapshot.errorFallback)
        ) {
          const owner = windowsPrepared?.candidate
          const matchesOffer = samePreviewArtifact(queued, snapshot.candidate)
          const observationFailed =
            snapshot.phase === 'failed' &&
            (snapshot.errorOrigin === 'check' || snapshot.errorOrigin === 'preparation')
          const displayedOffer =
            matchesOffer && (snapshot.phase === 'available' || observationFailed)
          const displayedOwner =
            owner &&
            samePreviewArtifact(owner, snapshot.candidate) &&
            (snapshot.phase === 'ready' || observationFailed)
          const canSchedule = owner
            ? advancesArtifact(owner, queued) && (displayedOwner || displayedOffer)
            : (displayedOffer && !updatePreparation.candidate) ||
              (matchesOffer &&
                snapshot.phase === 'failed' &&
                updatePreparation.isRetryableDownload(queued))
          // An unrelated check can change the visible error while the queue still owns the offer.
          // The shared scheduler rechecks the checkpoint before it starts preparing it.
          if (
            canSchedule &&
            updater.updateCandidateEligible(queued, pushLog, 'observe') &&
            current()
          )
            return { has_update: true, latest: queued, previewRevision: revision }
        }
      }
    }
    throw error
  } finally {
    // Listing can lift the denial in this check. Observe the original request after that decision.
    if (pendingSource && canObserveHandoff()) {
      const observed = updater.observeMacSourceVerification(pendingSource, pushLog)
      if (observed === null)
        publishUpdateSnapshot({
          ...blocked,
          phase: 'failed',
          errorOrigin: 'preparation',
          errorFallback: 'activation_recovery_required',
        })
      else if (typeof observed === 'object') {
        if (updateHandoffBlocked(blocked.errorFallback))
          publishUpdateSnapshot({
            phase: 'available',
            currentVersion: app.getVersion(),
            candidate: observed.meta,
          })
        if (backgroundMacSource(currentUpdateSnapshot()))
          updatePreparation.resumeSource(observed.meta, 'background')
      } else if (blocked.errorFallback !== 'preparation_probe_unavailable') {
        publishUpdateSnapshot({
          ...blocked,
          phase: 'failed',
          errorOrigin: 'preparation',
          errorFallback: 'preparation_probe_unavailable',
        })
      }
    }
  }
  if (process.platform === WINDOWS_PLATFORM) {
    const reconciled = await reconcileWindowsPreparation(result, isActive)
    if (reconciled) return reconciled
  }
  if (
    isActive() &&
    result.previewRevision !== undefined &&
    updater.isCurrentPreviewResult(result, pushLog) &&
    !previewPolicyChanging &&
    !updateInstallAbort &&
    !updateRestartRequested &&
    !updateInstallationInProgress &&
    !macMaintenanceUncertain &&
    !updateHandoffBlocked(currentUpdateSnapshot().errorFallback)
  ) {
    const policyRevision = result.previewRevision
    const snapshot = currentUpdateSnapshot()
    const candidate = snapshot.candidate
    const committed = updater.macHandoffCommitted()
    const available = snapshot.phase === 'available' && !snapshot.errorOrigin
    const canInspect =
      committed &&
      !macShutdownReady &&
      !updatePreparation.running &&
      snapshot.errorOrigin !== 'install'
    const observations: { candidate: LatestVersionMeta; eligible: boolean }[] = []
    const eligible = (artifact: LatestVersionMeta) => {
      let observation = observations.find((entry) => samePreviewArtifact(entry.candidate, artifact))
      if (!observation) {
        observation = {
          candidate: artifact,
          eligible: updater.updateCandidateEligible(artifact, pushLog),
        }
        observations.push(observation)
      }
      return observation.eligible
    }
    // An ineligible offer can remain on screen after a failed read or checkpoint.
    // Use the native receipt to identify the retained preparation in that state.
    const observationError =
      snapshot.errorOrigin === 'check' || snapshot.errorOrigin === 'preparation'
    const display =
      canInspect &&
      (snapshot.phase === 'available' || (snapshot.phase === 'failed' && observationError))
        ? candidate
        : undefined
    const queued = canInspect ? updatePreparation.latest : null
    const excludedOffer = display && !eligible(display) ? display : undefined
    const excludedQueued = queued && !eligible(queued) ? queued : undefined
    const ready = canInspect && snapshot.phase === 'ready' ? candidate : undefined
    const expected = available || excludedOffer || excludedQueued ? undefined : candidate
    const receipt = canInspect && !ready ? updater.readRetainedMacPreparation(expected) : null
    const retained = ready ?? receipt?.meta
    const owner = retained && eligible(retained) ? retained : undefined
    const ineligibleOwner =
      retained && !owner && (snapshot.phase === 'ready' || excludedOffer || excludedQueued)
        ? (receipt ?? updater.readRetainedMacPreparation(retained))
        : null
    if (excludedOffer || excludedQueued) {
      if (!isActive() || !updater.isCurrentPreviewResult(result, pushLog)) return result
      const latest = result.latest
      if (
        latest &&
        [excludedOffer, excludedQueued].some(
          (excluded) => excluded && samePreviewArtifact(latest, excluded)
        )
      )
        result = { ...result, has_update: false, latest: null }
      if (!owner && !ineligibleOwner) return result
      if (excludedQueued) latestUpdateCandidate = null
      if (owner && excludedOffer)
        publishUpdateSnapshot({
          phase: 'checking',
          currentVersion: snapshot.currentVersion,
          candidate: owner,
        })
      else if (excludedQueued && snapshot.latestCandidate) publishUpdateSnapshot(snapshot)
      if (owner && excludedQueued && !updatePreparation.discardSuccessor(excludedQueued, owner)) {
        // The checkpoint owner reports the failure. Retry this observation before scheduling new work.
        return { ...result, has_update: false, latest: null }
      }
    }
    const listed = result.has_update ? result.latest : undefined
    // An independently observed owner may qualify cleanup without displacing another valid offer.
    const restoreOwner =
      owner && (available || excludedOffer || !candidate || samePreviewArtifact(owner, candidate))
    const validated = restoreOwner && updater.previewCandidateValidated(owner, pushLog)
    if (
      restoreOwner &&
      (!validated ||
        available ||
        excludedOffer ||
        snapshot.phase === 'checking' ||
        (snapshot.phase === 'failed' && snapshot.errorOrigin === 'check'))
    ) {
      // The retained receipt may differ from the listing. Restoring it never transfers its old confirmation.
      const offered =
        available && candidate && !samePreviewArtifact(candidate, owner) && !excludedOffer
          ? candidate
          : undefined
      if (!offered && !excludedOffer)
        publishUpdateSnapshot({
          phase: 'checking',
          currentVersion: snapshot.currentVersion,
          candidate: owner,
        })
      const ownsCheck = () => {
        const current = currentUpdateSnapshot()
        return (
          isActive() &&
          !updatePreparation.running &&
          (current.phase === 'checking' || current.phase === 'available') &&
          current.errorOrigin !== 'install' &&
          !updateHandoffBlocked(current.errorFallback) &&
          current.candidate &&
          samePreviewArtifact(current.candidate, offered ?? owner)
        )
      }
      const assertCurrentPolicy = () => {
        if (!updater.isCurrentPreviewResult(result, pushLog))
          throw new updater.ActivationCandidateChanged(
            'Preview policy changed during revalidation',
            {
              policyChanged: true,
            }
          )
      }
      try {
        if (!validated)
          await updater
            .validateListedCandidate(owner, 'selection', pushLog)
            .catch((error: unknown) => {
              if (ownsCheck() && !(error instanceof updater.ActivationCandidateChanged))
                assertCurrentPolicy()
              throw error
            })
        if (!ownsCheck()) return result
        assertCurrentPolicy()
        const status = recheckMacPreviewCandidate(owner)
        if (status === 'ready') {
          updatePreparation.adopt(owner)
          publishUpdateSnapshot({
            phase: 'ready',
            currentVersion: snapshot.currentVersion,
            candidate: owner,
            percent: 100,
          })
        } else await checkMacRestartReadiness(owner, status)
      } catch (error) {
        if (!ownsCheck()) return result
        const changed = error instanceof updater.ActivationCandidateChanged
        if (changed && !error.evidence?.policyChanged) await recoverUpdateConflict(owner)
        else {
          publishUpdateSnapshot({
            phase: 'failed',
            currentVersion: snapshot.currentVersion,
            candidate: owner,
            errorOrigin: 'check',
            error: changed ? undefined : String(error),
            errorFallback: changed ? 'activation_candidate_changed' : undefined,
          })
          // The list still belongs to the caller. A failed owner recheck does not veto a different release.
          if (!changed && listed && !samePreviewArtifact(owner, listed)) return result
        }
        throw error
      }
      return result
    }
    const obsolete =
      !committed &&
      (!result.has_update ||
        (candidate &&
          (!updater.previewCandidateAllowed(candidate, pushLog) ||
            (result.latest &&
              candidate.id !== result.latest.id &&
              isNewerRelease(
                { version: candidate.version, buildNumber: candidate.build_number },
                { version: result.latest.version, buildNumber: result.latest.build_number }
              ) !== true))))
    if (ineligibleOwner || obsolete) {
      if (ineligibleOwner && (!isActive() || !updater.isCurrentPreviewResult(result, pushLog)))
        return result
      previewPolicyChanging = true
      try {
        await resetPreviewCandidates(
          policyRevision,
          ineligibleOwner ? ineligibleOwner.meta : undefined,
          isActive
        )
      } finally {
        previewPolicyChanging = false
      }
    }
  }
  return result
})
let windowsPrepared: { candidate: LatestVersionMeta; update: PreparedWindowsVelopack } | null = null
let windowsUpdateMaintenanceActive = false

function requirePreviewSender(event: Electron.IpcMainInvokeEvent): void {
  if (!event.senderFrame || !isMainWindowSender(event.sender, event.senderFrame))
    throw new Error('Invalid preview policy sender')
}

function requirePreviewPolicyChange(): LatestVersionMeta | undefined {
  requireDesktopWorkbench()
  if (!updater.previewUpdatesEnabled(pushLog))
    throw new Error('Preview update controls are unavailable')
  if (
    previewPolicyChanging ||
    updateInstallAbort ||
    updateInstallationInProgress ||
    updateRestartRequested ||
    macMaintenanceUncertain ||
    updateHandoffBlocked(currentUpdateSnapshot().errorFallback)
  )
    throw new Error('Update installation is busy')
  if (updater.macHandoffCommitted()) {
    const owner = updater.readRetainedMacPreparation()
    if (!owner || updater.updateCandidateEligible(owner.meta, pushLog))
      throw new Error('Update installation is busy')
    return owner.meta
  }
}

async function resetPreviewCandidates(
  policyRevision: number,
  retained?: LatestVersionMeta,
  isCurrent?: () => boolean
): Promise<void> {
  const prepared = windowsPrepared
  await updatePreparation.reset()
  if (isCurrent && !isCurrent()) return
  if (prepared) await prepared.update.close()
  if (windowsPrepared !== prepared) return
  windowsPrepared = null
  let discarded = false
  try {
    if (
      (!isCurrent || isCurrent()) &&
      (!prepared || policyRevision === updater.refreshPreviewPolicyRevision(pushLog))
    )
      discarded = updater.discardPreviewPreparation(pushLog, retained, policyRevision)
  } finally {
    // Shared cleanup belongs to its policy revision. A closed local receipt can no longer install.
    const snapshot = currentUpdateSnapshot()
    const retiredReady =
      prepared &&
      snapshot.phase === 'ready' &&
      snapshot.candidate &&
      samePreviewArtifact(prepared.candidate, snapshot.candidate)
    if (discarded || retiredReady) {
      latestUpdateCandidate = null
      lastPreparationDeferral = null
      publishUpdateSnapshot({ phase: 'idle', currentVersion: app.getVersion() })
    }
  }
}

async function changePreviewPolicy(
  change: updater.PreviewPolicyChange
): Promise<PreviewUpdatePolicy> {
  const retained = requirePreviewPolicyChange()
  let target: LatestVersionMeta | undefined
  previewPolicyChanging = true
  try {
    // Persist intent before draining old work. A crash can never restore its old permission.
    const { policy, revision } = updater.writePreviewUpdatePolicy(change, pushLog)
    target = policy.target
    updateChecks.invalidate()
    await resetPreviewCandidates(revision, retained)
    if (revision !== updater.refreshPreviewPolicyRevision(pushLog))
      throw new Error('Preview selection changed')
    if (target) {
      try {
        await updater.validateListedCandidate(target, 'selection', pushLog)
        if (revision !== updater.refreshPreviewPolicyRevision(pushLog))
          throw new Error('Preview selection changed')
      } catch (error) {
        try {
          updater.writePreviewUpdatePolicy({ cancel: true }, pushLog, revision)
        } catch (rollbackError) {
          pushLog(
            `[update] preview selection rollback failed: ${JSON.stringify(redactDiagnosticError(rollbackError))}\n`
          )
        }
        throw error
      }
    }
  } finally {
    previewPolicyChanging = false
    armBackgroundUpdateCheck()
  }
  if (target) {
    publishUpdateSnapshot({
      phase: 'available',
      currentVersion: app.getVersion(),
      candidate: target,
    })
    updatePreparation.request(target)
  } else runBackgroundUpdateCheck()
  return updater.getPreviewUpdatePolicy(pushLog)
}

interface UpdateConflictRecovery {
  confirmedOwner?: LatestVersionMeta | null
  done: Promise<void>
}
let updateConflictRecovery: UpdateConflictRecovery | undefined

/** Called only after the installation attempt has released its native/maintenance locks. */
function recoverUpdateConflict(confirmedOwner?: LatestVersionMeta): Promise<void> {
  if (updateConflictRecovery) {
    const prior = updateConflictRecovery.confirmedOwner
    if (confirmedOwner && prior !== null) {
      // Conflicting reports require a fresh native observation after the worker drains.
      updateConflictRecovery.confirmedOwner =
        prior && !samePreviewArtifact(prior, confirmedOwner) ? null : confirmedOwner
    }
    return updateConflictRecovery.done
  }
  // Register the shared completion before synchronously fencing stale checks and publications.
  let complete!: (result: Promise<void>) => void
  const recovery: UpdateConflictRecovery = {
    confirmedOwner,
    done: new Promise<void>((resolve) => {
      complete = resolve
    }),
  }
  updateConflictRecovery = recovery
  complete(reconcileUpdateConflict(recovery))
  return recovery.done
}

async function reconcileUpdateConflict(recovery: UpdateConflictRecovery): Promise<void> {
  try {
    updateChecks.invalidate()
    const previous = currentUpdateSnapshot()
    publishUpdateSnapshot({
      phase: 'failed',
      currentVersion: app.getVersion(),
      errorOrigin: 'install',
      errorFallback: 'activation_pending',
    })
    await updatePreparation.reset()
    await windowsPrepared?.update.close()
    windowsPrepared = null
    latestUpdateCandidate = null
    lastPreparationDeferral = null
    const committed = updater.macHandoffCommitted()
    let recoveryOwner: 'retained' | 'released' | null = 'released'
    if (committed) {
      let owner = recovery.confirmedOwner
      if (owner === undefined && previous.errorFallback === 'preparation_probe_unavailable')
        owner = previous.candidate
      let readiness = owner ? updater.macRestartReadiness(owner) : undefined
      if (!owner || readiness === 'invalid') {
        owner = updater.readRetainedMacPreparation()?.meta
        readiness = owner && updater.macRestartReadiness(owner)
      }
      const pending =
        recovery.confirmedOwner === undefined ? previous.candidate : recovery.confirmedOwner
      if (
        !owner &&
        pending &&
        previous.errorOrigin !== 'install' &&
        !macShutdownReady &&
        updater.observeMacSourceVerification(pending, pushLog)
      ) {
        owner = pending
        readiness = 'probe-unavailable'
      }
      if (owner && readiness === 'ready') {
        readiness = recheckMacPreviewCandidate(owner)
        if (readiness === 'ready') {
          updatePreparation.adopt(owner)
          publishUpdateSnapshot({
            phase: 'ready',
            currentVersion: app.getVersion(),
            candidate: owner,
            percent: 100,
          })
          runBackgroundUpdateCheck()
          return
        }
      }
      if (owner && readiness === 'probe-unavailable' && !macShutdownReady) {
        // The archive and request still match. Keep only the identity to probe again.
        publishUpdateSnapshot({
          phase: 'failed',
          currentVersion: app.getVersion(),
          candidate: owner,
          errorOrigin: 'preparation',
          errorFallback: 'preparation_probe_unavailable',
        })
        armBackgroundUpdateCheck()
        return
      }
      recoveryOwner = readiness === 'ready' || readiness === 'ineligible' ? 'retained' : null
    }
    const decision = decideUpdateRecovery({
      owner: recoveryOwner,
      successorEligibility: 'rejected',
    })
    publishUpdateSnapshot({
      phase: 'failed',
      currentVersion: app.getVersion(),
      errorOrigin: decision.action === 'check' ? 'check' : 'install',
      errorFallback: decision.errorFallback,
    })
    if (decision.action === 'check') runBackgroundUpdateCheck()
  } catch (error) {
    pushLog(`[update] conflict recovery failed: ${JSON.stringify(redactDiagnosticError(error))}\n`)
    publishUpdateSnapshot({
      phase: 'failed',
      currentVersion: app.getVersion(),
      errorOrigin: 'install',
      errorFallback: 'activation_recovery_required',
    })
  } finally {
    updateConflictRecovery = undefined
  }
}

function retainedUpdateReady(): ReturnType<typeof updater.readReadyState> {
  if (process.platform !== MACOS_PLATFORM) return null
  const ready = updater.readReadyState()
  return ready &&
    updater.macPreparationReady(ready.meta) &&
    updater.previewCandidateValidated(ready.meta, pushLog)
    ? ready
    : null
}

function installationBlocksUpdateCheck(): boolean {
  return (
    Boolean(updateInstallAbort) ||
    updateInstallationInProgress ||
    updateRestartRequested ||
    macMaintenanceUncertain ||
    (updater.macHandoffCommitted() &&
      !updater.canPrepareMacSuccessor() &&
      !(
        currentUpdateSnapshot().errorFallback === 'activation_candidate_changed' &&
        updater.readRetainedMacPreparation()
      ))
  )
}

function publishUpdateCheckResult(result: UpdateCheckResult): UpdateSnapshot {
  if (
    previewPolicyChanging ||
    !updateChecks.isCurrent(result) ||
    !updater.isCurrentPreviewResult(result, pushLog)
  )
    return currentUpdateSnapshot()
  if (!desktopWorkbenchReady()) {
    backgroundUpdateCheckDeferred = true
    return currentUpdateSnapshot()
  }
  const snapshot = currentUpdateSnapshot()
  if (
    installationBlocksUpdateCheck() ||
    snapshot.phase === 'manual' ||
    updateHandoffBlocked(snapshot.errorFallback)
  ) {
    if (process.platform === MACOS_PLATFORM && result.has_update && result.latest) {
      if (
        preparationPolicy &&
        snapshot.candidate &&
        (snapshot.phase === 'ready' ||
          snapshot.errorFallback === 'activation_pending' ||
          snapshot.errorFallback === 'activation_recovery_required' ||
          snapshot.errorFallback === 'preparation_repair_required') &&
        advancesArtifact(snapshot.candidate, result.latest)
      ) {
        // Persist the offer without starting a worker while the old handoff owns installation.
        updatePreparation.observe(result.latest)
        latestUpdateCandidate = updatePreparation.latest
      }
      updater.recordRecoveryObservation(pushLog, {
        phase: 'recovery',
        event: 'candidate-deferred',
        result: 'pending',
        updateId: result.latest.id,
        previousBuild: snapshot.candidate?.build_number,
        requestedBuild: result.latest.build_number,
        stage: snapshot.phase,
        reason:
          snapshot.errorFallback ??
          (updateRestartRequested ? 'restart-requested' : 'installation-in-progress-or-retained'),
      })
    }
    return snapshot
  }
  const latest = result.has_update ? result.latest : null
  if (latest) {
    // Installation requires an explicit retry. Periodic checks may discover a
    // newer candidate but must not consume/reprepare this failed handoff.
    if (
      snapshot.errorOrigin === 'install' &&
      snapshot.candidate &&
      samePreviewArtifact(snapshot.candidate, latest)
    )
      return publishUpdateSnapshot({
        ...snapshot,
        checkedAt: Date.now(),
        nextBackgroundPreparationAt: undefined,
      })
    const candidate = snapshot.latestCandidate ?? snapshot.candidate
    // A delayed check must never replace a newer in-memory or restored candidate.
    if (
      candidate &&
      candidate.id !== latest.id &&
      isNewerRelease(
        { version: candidate.version, buildNumber: candidate.build_number },
        { version: latest.version, buildNumber: latest.build_number }
      ) !== true
    )
      return snapshot
    if (preparationPolicy) {
      const ready = snapshot.phase === 'ready' ? snapshot.candidate : undefined
      if (ready) updatePreparation.adopt(ready)
      // Publishing a second format for this build does not supersede a live native receipt.
      const sameReadyBuild =
        process.platform === MACOS_PLATFORM &&
        ready !== undefined &&
        ready.id === latest.id &&
        ready.version === latest.version &&
        ready.build_number === latest.build_number &&
        !samePreviewArtifact(ready, latest) &&
        updater.macPreparationReady(ready)
      updatePreparation.observe(sameReadyBuild ? ready : latest)
      latestUpdateCandidate = updatePreparation.latest
      const enabled = loadRendererPreferences().autoDownloadUpdates
      const started =
        (process.platform === MACOS_PLATFORM && updatePreparation.resumeDeferred(latest)) ||
        updatePreparation.background(enabled)
      const current = currentUpdateSnapshot()
      const nextBackgroundPreparationAt = updatePreparation.nextBackgroundAt
      const decision = updatePreparation.decision(enabled)
      if (!started && !updatePreparation.running) {
        const key = `${latest.id}:${decision.reason}:${nextBackgroundPreparationAt}`
        if (lastPreparationDeferral !== key) {
          lastPreparationDeferral = key
          updater.logUpdateEvent(pushLog, {
            phase: 'preparation',
            event: 'deferred',
            updateId: latest.id,
            result: decision.reason,
            nextAttemptAt: nextBackgroundPreparationAt,
          })
        }
      }
      const archiveLimited =
        current.phase !== 'ready' &&
        latestUpdateCandidate &&
        updatePreparation.isArchiveLimited(latestUpdateCandidate)
          ? latestUpdateCandidate
          : null
      let next = current
      if (archiveLimited) {
        next = {
          currentVersion: current.currentVersion,
          phase: 'failed',
          candidate: archiveLimited,
          errorOrigin: 'preparation',
          errorFallback: 'install_archive_limit',
          resumable: false,
        }
      } else if (current.phase !== 'ready' && !updatePreparation.running) {
        const failedCandidate = current.phase === 'failed' ? current.candidate : undefined
        const awaitingUser = current.phase === 'awaiting-user' ? current.candidate : undefined
        const failedWindowsCheckpoint =
          process.platform === WINDOWS_PLATFORM &&
          ready &&
          failedCandidate &&
          current.errorFallback === 'preparation_failed' &&
          windowsPrepared &&
          samePreviewArtifact(failedCandidate, windowsPrepared.candidate)
        if (awaitingUser && samePreviewArtifact(awaitingUser, latest))
          next = {
            phase: 'awaiting-user',
            currentVersion: current.currentVersion,
            candidate: latest,
          }
        else if (failedCandidate && samePreviewArtifact(failedCandidate, latest))
          next = { ...current, candidate: latest }
        else if (!failedWindowsCheckpoint)
          next = { phase: 'available', currentVersion: current.currentVersion, candidate: latest }
      }
      return publishUpdateSnapshot({
        ...next,
        checkedAt: Date.now(),
        nextBackgroundPreparationAt: decision.at,
      })
    }
    const restoreMacPreparation =
      process.platform === 'darwin' &&
      snapshot.phase === 'ready' &&
      snapshot.candidate?.id === latest.id &&
      !updater.macPreparationReady(latest)
    if (
      !restoreMacPreparation &&
      !loadRendererPreferences().autoDownloadUpdates &&
      !updatePreparation.running &&
      !updateInstallAbort
    ) {
      if (snapshot.phase === 'ready' && snapshot.candidate?.id === latest.id) return snapshot
      return publishUpdateSnapshot({
        phase: 'available',
        currentVersion: app.getVersion(),
        candidate: latest,
        checkedAt: Date.now(),
      })
    }
    if (
      !restoreMacPreparation &&
      snapshot.phase === 'ready' &&
      snapshot.candidate?.id === latest.id
    )
      updatePreparation.adopt(latest)
    updatePreparation.offer(latest)
    if (updatePreparation.candidate?.id === latest.id) {
      updatePreparation.resume()
      if (restoreMacPreparation && !updatePreparation.running) updatePreparation.retry()
    }
    return currentUpdateSnapshot()
  }
  if (snapshot.candidate || updatePreparation.running) return snapshot
  if (result.previewRevision !== undefined && updater.getPreviewUpdatePolicy(pushLog).target)
    return publishUpdateSnapshot({
      phase: 'failed',
      currentVersion: app.getVersion(),
      checkedAt: Date.now(),
      errorOrigin: 'check',
      reason: 'preview-target-unavailable',
    })
  return publishUpdateSnapshot({
    phase: 'up-to-date',
    currentVersion: app.getVersion(),
    checkedAt: Date.now(),
  })
}

function assertWindowsInstallationIdle(): void {
  const native = storageNative as DomainNative & {
    assertUpdateInstallationIdle(root: string, executable: string): void
  }
  const installation = applicationInstallation(app)
  const root = realpathSync.native(installation.root)
  for (const executable of installation.executables) {
    native.assertUpdateInstallationIdle(root, executable)
  }
}

async function recoverWindowsInstallationBackend(port?: number): Promise<void> {
  windowsUpdateMaintenanceActive = false
  backendManaged = true
  const pending = startManagedBackend(port)
  const recoveryGeneration = startupState.snapshot().generation
  const expectedBackend = backend
  if (!(await pending)) {
    backendManaged = false
    throw new Error('Runtime restart failed')
  }
  const win = aliveMainWindow()
  if (!win || !currentStartup(recoveryGeneration, expectedBackend, win))
    throw new Error('Workbench changed during update recovery')
  await initializeWindowServices(
    win,
    process.env.ELECTRON_RENDERER_URL || rendererBase + ROOT_ROUTE,
    process.env.ELECTRON_RENDERER_URL,
    browserStorageWindowGeneration
  )
  if (!currentStartup(recoveryGeneration, expectedBackend, win))
    throw new Error('Workbench changed during update recovery')
  startupState.complete(recoveryGeneration, apiBase)
  finalizeStartup('')
}

async function installWindowsPreparedUpdate(): Promise<StartUpdateResult> {
  const controller = new AbortController()
  updateInstallAbort = controller
  const receipt = windowsPrepared
  const source = backend
  let maintenance: ReturnType<typeof backendUpdateControl> | null = null
  let generation: string | null = null
  let drained = false
  let maintenanceAttempted = false
  let recoveryFailed = false
  let candidateChanged = false
  let handoffClosed = false
  let preferencesRequested = false
  try {
    if (
      !receipt ||
      currentUpdateSnapshot().candidate?.id !== receipt.candidate.id ||
      desktopHandoff.isBusy()
    )
      throw new Error('Windows update preparation changed')
    await receipt.update.lock(
      [`--user-data-dir=${desktopStorage().userData}`, ...updateDebugArguments(process.argv)],
      controller.signal
    )
    await receipt.update.verify(controller.signal)
    assertWindowsInstallationIdle()
    controller.signal.throwIfAborted()
    // Freeze and persist renderer state while the workbench can still accept writes.
    // before-quit must reuse this receipt after the backend has been drained.
    setUpdateInstallationInProgress(true)
    preferencesRequested = true
    await preferenceQuiescence.prepare(undefined, 'maintenance')
    controller.signal.throwIfAborted()
    // Complete an already-started rotation before persisting the session for restart.
    await refreshInflight
    controller.signal.throwIfAborted()
    const window = aliveMainWindow()
    if (!window) throw new Error('Main window unavailable while saving Windows update session')
    await window.webContents.session.cookies.flushStore()
    controller.signal.throwIfAborted()
    if (
      aliveMainWindow() !== window ||
      windowsPrepared !== receipt ||
      backend !== source ||
      desktopHandoff.isBusy()
    )
      throw new Error('Workbench changed while saving Windows update state')
    maintenance = backendUpdateControl(source)
    windowsUpdateMaintenanceActive = true
    clearBackendRestart()
    maintenanceAttempted = true
    generation = await maintenance.prepareUpdate()
    controller.signal.throwIfAborted()
    if (windowsPrepared !== receipt || backend !== source || desktopHandoff.isBusy())
      throw new Error('Workbench changed before Windows update')
    publishUpdateSnapshot({
      ...currentUpdateSnapshot(),
      phase: 'installing',
      installStage: 'preparing',
    })
    const stopped = await drainManagedBackend()
    drained = true
    requireCleanBackendStop(stopped)
    await receipt.update.verify(controller.signal)
    assertWindowsInstallationIdle()
    controller.signal.throwIfAborted()
    await receipt.update.apply(
      async () => {
        controller.signal.throwIfAborted()
        assertWindowsInstallationIdle()
        const authorize = await retryUpdate(
          () => updater.authorizeActivation(receipt.candidate, pushLog, controller.signal),
          controller.signal
        )
        return () => {
          controller.signal.throwIfAborted()
          if (windowsPrepared !== receipt || backend !== null || desktopHandoff.isBusy())
            throw new Error('Workbench changed before Windows update')
          assertWindowsInstallationIdle()
          authorize()
        }
      },
      (commit) => updater.commitInstallableCandidate(receipt.candidate, commit, pushLog)
    )
    windowsPrepared = null
    updateRestartRequested = true
    publishUpdateSnapshot({
      ...currentUpdateSnapshot(),
      phase: 'installing',
      installStage: 'handoff',
    })
    appQuitting = true
    app.quit()
    return { ok: true, mode: 'auto' }
  } catch (error) {
    pushLog(`[update] Windows handoff failed: ${JSON.stringify(redactDiagnosticError(error))}\n`)
    // Release the uncommitted helper (including an elevated worker) before recovery.
    try {
      await receipt?.update.close()
      // lock() can fail before its transfer handle is assigned. An empty close
      // cannot confirm the exit of the coordinator reported by that failure.
      handoffClosed = !(error instanceof WindowsHandoffExitUnconfirmed)
      if (!handoffClosed) recoveryFailed = true
    } catch (recovery) {
      pushLog(`[update] handoff cleanup failed: ${String(recovery)}\n`)
      recoveryFailed = true
    }
    candidateChanged = error instanceof updater.ActivationCandidateChanged
    if (error instanceof updater.ActivationCandidateChanged && receipt) {
      try {
        await updater.discardRejectedUpdate(receipt.candidate, pushLog, error)
      } catch (recovery) {
        recoveryFailed = true
        pushLog(`[update] candidate revocation failed: ${String(recovery)}\n`)
      }
    }
    try {
      if (!handoffClosed)
        throw new Error('Windows handoff cleanup is unconfirmed', { cause: error })
      if (maintenanceAttempted && !generation && !(error instanceof BackendMaintenanceRejected)) {
        // A lost preparation response cannot be resumed by guessing its generation.
        // Stop this owned family, then restart the same installed application.
        await drainManagedBackend()
        drained = true
      } else if (source?.stopping && !drained) {
        // Product storage cleanup can fail after process exit. Independently join
        // the process-family barrier before considering a same-version restart.
        await stopBackend(source)
        if (backend === source) backend = null
        drained = true
      }
      if (drained) {
        await recoverWindowsInstallationBackend(source?.port)
      } else if (generation && maintenance && source && !source.stopping) {
        await maintenance.resume(generation)
      } else if (source?.stopping) {
        throw new Error('Runtime exit is not confirmed', { cause: error })
      }
    } catch (recovery) {
      recoveryFailed = true
      pushLog(`[update] runtime recovery failed: ${String(recovery)}\n`)
    }
    const cancelled = controller.signal.aborted || error instanceof WindowsHandoffCancelled
    const maintenanceFailure =
      error instanceof BackendMaintenanceRejected ? error.reason : undefined
    const errorFallback = recoveryFailed
      ? 'activation_recovery_required'
      : candidateChanged
        ? 'activation_candidate_changed'
        : cancelled
          ? undefined
          : (maintenanceFailure ?? installationFailure(error) ?? 'install_failed')
    const result: StartUpdateResult = errorFallback
      ? { ok: false, errorFallback }
      : { ok: false, cancelled: true }
    publishUpdateSnapshot({
      ...currentUpdateSnapshot(),
      phase: recoveryFailed || candidateChanged ? 'failed' : 'ready',
      ...(candidateChanged ? { candidate: undefined, latestCandidate: undefined } : {}),
      error: undefined,
      errorOrigin: errorFallback ? 'install' : undefined,
      installStage: undefined,
      errorFallback,
    })
    return result
  } finally {
    updateInstallAbort = null
    if (!updateRestartRequested) {
      windowsUpdateMaintenanceActive = recoveryFailed
      setUpdateInstallationInProgress(false)
      if (!recoveryFailed) {
        if (preferencesRequested) preferenceQuiescence.resume()
        updatePreparation.release()
        if (candidateChanged) {
          // The installation failure already confirmed that its coordinator closed.
          if (windowsPrepared === receipt) windowsPrepared = null
          await recoverUpdateConflict()
        }
      }
      publishUpdateSnapshot(currentUpdateSnapshot())
    }
  }
}

const updatePreparation = new UpdatePreparation(
  async (attempt) => {
    requireDesktopWorkbench()
    const { candidate, signal, isCurrent } = attempt
    const updateId = `${candidate.id}-${attempt.generation}`
    const record = (
      event: string,
      result?: string,
      evidence?: Pick<
        Parameters<typeof updater.logUpdateEvent>[1],
        'stage' | 'diagnostic' | 'httpStatus' | 'expectedBytes' | 'receivedBytes' | 'writtenBytes'
      >
    ): void =>
      updater.logUpdateEvent(pushLog, {
        phase: 'preparation',
        event,
        result,
        updateId,
        generation: attempt.generation,
        ...evidence,
        fromVersion: `${app.getVersion()}-${updater.resolveDesktopConfig(pushLog).buildNumber}`,
        toVersion: `${candidate.version}-${candidate.build_number}`,
      })
    record('start')
    updater.logUpdateEvent(pushLog, {
      phase: 'preparation',
      event: 'origin',
      result: attempt.origin,
      updateId,
    })
    const windows = process.platform === WINDOWS_PLATFORM
    const snapshot = currentUpdateSnapshot()
    const retainedWindows =
      windows && windowsPrepared && !samePreviewArtifact(candidate, windowsPrepared.candidate)
        ? windowsPrepared
        : null
    let activeCandidate: LatestVersionMeta | undefined
    if (!attempt.verifySource && process.platform === MACOS_PLATFORM) {
      if (snapshot.phase === 'ready') activeCandidate = snapshot.candidate
      else {
        const retained = updater.observeRetainedMacPreparation()
        if (retained === undefined) {
          // The downloaded owner may still occupy the primary slot. Retry this selection before staging.
          record('finish', 'probe-unavailable')
          publishUpdateSnapshot({
            phase: 'failed',
            currentVersion: app.getVersion(),
            candidate,
            errorOrigin: 'preparation',
            errorFallback: 'preparation_failed',
          })
          return false
        }
        activeCandidate = retained?.meta
      }
    }
    const retainedCandidate =
      activeCandidate && !samePreviewArtifact(activeCandidate, candidate)
        ? activeCandidate
        : undefined
    const preparation: {
      windowsStage:
        | WindowsPreparationStage
        | 'preview-candidate'
        | 'receipt-close'
        | 'publication'
        | 'receipt-discard'
        | 'full-download-digest'
    } = { windowsStage: 'preview-candidate' }
    const hasRetainedWindowsReceipt = () =>
      retainedWindows !== null &&
      windowsPrepared === retainedWindows &&
      preparation.windowsStage === 'preview-candidate'
    const retireWindowsDownload = (): false => {
      if (!isCurrent()) return false
      const queued = updatePreparation.latest
      const keep =
        queued && updater.updateCandidateEligible(queued, pushLog, 'observe') ? queued : null
      if (updatePreparation.retirePrepared(keep, signal)) {
        latestUpdateCandidate = keep
        publishUpdateSnapshot(
          keep
            ? { phase: 'available', currentVersion: snapshot.currentVersion, candidate: keep }
            : {
                phase: 'failed',
                currentVersion: snapshot.currentVersion,
                errorOrigin: 'check',
                errorFallback: 'activation_candidate_changed',
              }
        )
      }
      return false
    }
    let errorOrigin: 'download' | 'preparation' =
      windows || attempt.verifySource ? 'preparation' : 'download'
    const progress = (next: UpdateProgress): void => {
      if (next.phase === 'preparing') errorOrigin = 'preparation'
      if (isCurrent()) publishUpdateProgress(next)
    }
    const recheckConflict = (owner = activeCandidate): false => {
      if (hasRetainedWindowsReceipt()) {
        // Until the successor replaces the helper, its refusal belongs only to that offer.
        // Re-read the queue and both permissions after this worker releases its generation.
        void updatePreparation
          .settled()
          .then(() =>
            reconcileWindowsPreparation(
              null,
              () => isCurrent() && windowsPrepared === retainedWindows
            )
          )
          .catch((error: unknown) =>
            pushLog(`[update] Windows successor reconciliation failed: ${String(error)}\n`)
          )
        return false
      }
      // Reset drains this worker. Schedule it after returning instead of awaiting our own job.
      queueMicrotask(() => {
        if (isCurrent()) void recoverUpdateConflict(owner)
      })
      return false
    }
    const publishMacReady = async (
      ready: LatestVersionMeta,
      readyOrigin?: UpdateSnapshot['readyOrigin']
    ): Promise<boolean> => {
      const status = recheckMacPreviewCandidate(ready)
      if (status !== 'ready') {
        record('finish', status)
        if (status === 'ineligible') return recheckConflict(ready)
        await checkMacRestartReadiness(ready, status)
        return false
      }
      record('finish', 'ready')
      publishUpdateSnapshot({
        ...currentUpdateSnapshot(),
        phase: 'ready',
        candidate: ready,
        readyOrigin,
        percent: 100,
        receivedBytes: ready.file_size,
        error: undefined,
        errorOrigin: undefined,
        errorFallback: undefined,
        resumable: undefined,
        installation: undefined,
      })
      runBackgroundUpdateCheck()
      return true
    }
    const awaitMacPreparation = (held: LatestVersionMeta): 'awaiting-user' => {
      record('finish', 'awaiting-user')
      publishUpdateSnapshot({
        phase: 'awaiting-user',
        currentVersion: snapshot.currentVersion,
        candidate: held,
      })
      return 'awaiting-user'
    }
    const retainMacReadyAfterFailure = async (
      active: LatestVersionMeta,
      reason?: StartUpdateResult['errorFallback']
    ): Promise<false | 'archive-limit'> => {
      const status = recheckMacPreviewCandidate(active)
      if (status === 'probe-unavailable') {
        await checkMacRestartReadiness(active, status)
        return false
      }
      if (status !== 'ready') {
        // An ineligible release can still own a verified slot while its successor retries.
        const decision = decideUpdateRecovery({
          owner: status === 'ineligible' ? 'retained' : null,
          successorEligibility: 'unrejected',
        })
        publishUpdateSnapshot({
          ...currentUpdateSnapshot(),
          phase: 'failed',
          candidate,
          errorFallback:
            decision.action === 'prepare'
              ? (reason ?? 'preparation_failed')
              : decision.errorFallback,
          errorOrigin: 'preparation',
        })
      } else if (reason === 'install_archive_limit') {
        publishUpdateSnapshot(currentUpdateSnapshot(), candidate.id)
        return 'archive-limit'
      }
      return false
    }
    try {
      if (updater.isUpdateRejected(candidate)) {
        record('finish', 'activation_candidate_changed')
        return recheckConflict()
      }
      await updater.validatePreviewCandidate(candidate, pushLog, signal)
      if (!isCurrent()) return false
      if (activeCandidate) {
        const current = currentUpdateSnapshot()
        const status = recheckMacPreviewCandidate(activeCandidate)
        if (current.phase !== 'ready' && status === 'ready') {
          if (!retainedCandidate) return publishMacReady(activeCandidate)
          publishUpdateSnapshot({
            ...current,
            phase: 'ready',
            candidate: activeCandidate,
            error: undefined,
            errorOrigin: undefined,
            errorFallback: undefined,
          })
        } else if (current.phase === 'ready' && status !== 'ready') {
          if (status !== 'ineligible') {
            await checkMacRestartReadiness(activeCandidate, status)
            return false
          }
          if (!retainedCandidate) return recheckConflict(activeCandidate)
          publishUpdateSnapshot({
            currentVersion: current.currentVersion,
            phase: 'available',
            candidate,
          })
        }
      }
      if (retainedCandidate) {
        const canPromote = (): boolean => {
          const current = currentUpdateSnapshot()
          return (
            isCurrent() &&
            !appQuitting &&
            !previewPolicyChanging &&
            !updateInstallAbort &&
            !updateRestartRequested &&
            !updateInstallationInProgress &&
            !macMaintenanceUncertain &&
            ((current.phase === 'ready' &&
              current.candidate &&
              samePreviewArtifact(current.candidate, retainedCandidate)) ||
              (current.phase !== 'ready' &&
                !updateHandoffBlocked(current.errorFallback) &&
                (!updater.updateCandidateEligible(retainedCandidate, pushLog, 'observe') ||
                  !updater.previewCandidateValidated(retainedCandidate, pushLog))))
          )
        }
        const replacement = await updater.prepareMacSuccessor(
          candidate,
          // Keep the current ready release installable until its successor has native readiness.
          () => {},
          pushLog,
          signal,
          canPromote,
          attempt.origin === 'manual'
        )
        if (!isCurrent()) return false
        if (!replacement.ok) {
          record('finish', replacement.errorFallback ?? 'failed')
          if (replacement.errorFallback === 'activation_candidate_changed') return recheckConflict()
          return retainMacReadyAfterFailure(retainedCandidate, replacement.errorFallback)
        }
        const previous = currentUpdateSnapshot()
        let readyOrigin: UpdateSnapshot['readyOrigin']
        if (
          previous.phase === 'ready' &&
          previous.candidate &&
          samePreviewArtifact(previous.candidate, retainedCandidate)
        ) {
          try {
            if (
              updater.updateCandidateEligible(retainedCandidate, pushLog, 'observe') &&
              updater.previewCandidateValidated(retainedCandidate, pushLog)
            )
              readyOrigin = previous.readyOrigin ?? {
                id: retainedCandidate.id,
                sha512: retainedCandidate.sha512,
              }
          } catch (error) {
            // Promotion already committed. Require fresh confirmation for the successor.
            record('successor-confirmation', 'unavailable', {
              diagnostic: redactDiagnosticError(error),
            })
          }
        }
        return publishMacReady(candidate, readyOrigin)
      }
      if (windows) {
        if (retainedWindows) {
          if (windowsPrepared !== retainedWindows) return false
          // A detail response can outlive a peer's refusal of this precise artifact.
          if (!updater.updateCandidateEligible(candidate, pushLog, 'observe'))
            return recheckConflict()
        }
        preparation.windowsStage = 'receipt-close'
        await windowsPrepared?.update.close()
        if (!isCurrent()) return false
        windowsPrepared = null
        const config = resolveProductConfig(pushLog)
        publishUpdateSnapshot({ phase: 'preparing', currentVersion: app.getVersion(), candidate })
        const update = await prepareWindowsVelopack({
          baseUrl: `${config.updateBaseUrl}${UPDATE_PATH_PREFIX}/packages/${encodeURIComponent(candidate.id)}/velopack`,
          componentBaseUrl: config.updateBaseUrl,
          native: storageNative,
          candidate,
          keys: config.updatePackageKeys ?? {},
          appId: config.productId,
          diagnosticFile: join(desktopHome(), LOGS_DIRNAME, NATIVE_UPDATE_LOG_FILE),
          signal,
          onStage: (stage) => {
            preparation.windowsStage = stage
            errorOrigin =
              stage === 'delta-download' || stage === 'full-download' ? 'download' : 'preparation'
            progress({
              phase:
                errorOrigin === 'download'
                  ? 'downloading'
                  : stage === 'package-verification'
                    ? 'verifying'
                    : 'preparing',
            })
          },
          onFullDownload: ({ result, ...evidence }) => {
            if (result === 'failed' && evidence.stage === 'digest')
              preparation.windowsStage = 'full-download-digest'
            record('full-download', result, evidence)
          },
          onCleanupError: (error) =>
            record('cleanup', 'failed', {
              stage: 'cleanup',
              diagnostic: redactDiagnosticError(error),
            }),
          log: (message) =>
            record('component', undefined, {
              stage: 'runtime-components',
              diagnostic: redactDiagnosticError(message.trimEnd()),
            }),
          onProgress: (percent) => progress({ phase: 'downloading', percent }),
        })
        // The portable handle is still private. A denial or scope change may have arrived during download.
        preparation.windowsStage = 'publication'
        let publishable = false
        try {
          const preview = updater.previewUpdatesEnabled(pushLog)
          if (
            isCurrent() &&
            preview &&
            !updater.previewCandidateValidated(candidate, pushLog) &&
            updater.updateCandidateEligible(candidate, pushLog, 'observe')
          )
            await updater.validatePreviewCandidate(candidate, pushLog, signal)
          publishable =
            isCurrent() &&
            updater.updateCandidateEligible(candidate, pushLog, 'observe') &&
            (!preview || updater.previewCandidateValidated(candidate, pushLog))
        } finally {
          if (!publishable) {
            preparation.windowsStage = 'receipt-discard'
            await update.close()
            preparation.windowsStage = 'publication'
          }
        }
        if (!isCurrent()) return false
        if (!publishable) return retireWindowsDownload()
        windowsPrepared = { candidate, update }
        record('finish', 'velopack-prepared')
        publishUpdateSnapshot({
          phase: 'ready',
          currentVersion: app.getVersion(),
          candidate,
          percent: 100,
        })
        runBackgroundUpdateCheck()
        return true
      }
      if (
        !attempt.verifySource &&
        !completeUpdateLaunch &&
        !macShutdownReady &&
        updater.macPreparationRecoveryPending()
      ) {
        let repairRequired = false
        const recovered = await updater.recoverMacPreparation(
          pushLog,
          false,
          candidate.build_number,
          () => {
            repairRequired = true
          }
        )
        if (recovered) macStartupDecision = recovered
        if (!isCurrent()) return false
        if (!recovered) {
          record('finish', 'failed')
          publishUpdateSnapshot({
            ...currentUpdateSnapshot(),
            phase: 'failed',
            candidate,
            errorOrigin: 'preparation',
            errorFallback: repairRequired
              ? 'preparation_repair_required'
              : 'activation_recovery_required',
            installation: undefined,
          })
          return false
        }
      }
      if (attempt.verifySource && (completeUpdateLaunch || macShutdownReady)) return false
      const mode = completeUpdateLaunch || macShutdownReady ? 'preserve' : 'prepare'
      const handoff = await updater.inspectMacPreparationHandoff(
        pushLog,
        attempt.verifySource ? 'verify' : mode,
        candidate
      )
      if (!isCurrent()) return false
      if (
        handoff === 'probe-unavailable' &&
        snapshot.phase === 'awaiting-user' &&
        snapshot.candidate &&
        samePreviewArtifact(snapshot.candidate, candidate)
      )
        return awaitMacPreparation(snapshot.candidate)
      const decision = decideUpdateRecovery({ owner: handoff, successorEligibility: 'unrejected' })
      if (decision.action !== 'prepare') {
        const { errorFallback } = decision
        record('finish', errorFallback)
        publishUpdateSnapshot({
          ...currentUpdateSnapshot(),
          phase: 'failed',
          candidate,
          error: undefined,
          errorOrigin: 'preparation',
          errorFallback,
          installation: undefined,
        })
        return false
      }
      if (!decision.handoff.verification) {
        if (!preparationPolicy) updater.supersedeStagedUpdate(candidate, pushLog)
        const continuing =
          snapshot.phase === 'awaiting-user' &&
          snapshot.candidate &&
          samePreviewArtifact(snapshot.candidate, candidate)
        publishUpdateSnapshot({
          phase: continuing ? 'preparing' : 'downloading',
          currentVersion: app.getVersion(),
          candidate,
        })
      }
      const retainedStaged = decision.handoff.verification ?? decision.handoff.authorizationRetry
      const staged = retainedStaged
        ? { ok: true as const, ready: retainedStaged }
        : await updater.stageUpdate(
            candidate,
            progress,
            pushLog,
            signal,
            undefined,
            decision.handoff
          )
      if (!isCurrent()) {
        record('finish', 'interrupted')
        return false
      }
      if (!staged.ok) {
        record('finish', 'failed')
        const retained = preparationPolicy ? retainedUpdateReady() : null
        publishUpdateSnapshot(
          {
            ...currentUpdateSnapshot(),
            phase: retained ? 'ready' : 'failed',
            candidate: retained?.meta ?? candidate,
            error: staged.error,
            errorFallback: staged.errorFallback,
            errorOrigin: staged.errorOrigin,
            resumable: staged.resumable,
          },
          staged.errorFallback === 'install_archive_limit' ? candidate.id : undefined
        )
        return staged.errorFallback === 'install_archive_limit' ? 'archive-limit' : false
      }
      const native = await updater.prepareMacUpdate(
        candidate.id,
        progress,
        pushLog,
        signal,
        decision.handoff.startup,
        attempt.origin === 'manual',
        decision.handoff.verification,
        decision.handoff.authorizationRetry
      )
      if (!isCurrent()) {
        record('finish', 'interrupted')
        return false
      }
      if (native.awaitingUser) return awaitMacPreparation(staged.ready.meta)
      if (!native.ok) {
        record('finish', 'failed')
        if (native.errorFallback === 'activation_candidate_changed') return recheckConflict()
        publishUpdateSnapshot(
          {
            ...currentUpdateSnapshot(),
            phase: 'failed',
            candidate: staged.ready.meta,
            error: native.error,
            errorFallback:
              native.errorFallback !== 'preparation_restart_required' &&
              updater.macPreparationRecoveryPending()
                ? 'preparation_failed'
                : (native.errorFallback ?? 'preparation_failed'),
            errorOrigin: 'preparation',
            installation: undefined,
          },
          native.errorFallback === 'install_archive_limit' ? candidate.id : undefined
        )
        return native.errorFallback === 'install_archive_limit' ? 'archive-limit' : false
      }
      return publishMacReady(staged.ready.meta)
    } catch (error) {
      const failureStage = preparation.windowsStage
      const readingPackage =
        failureStage === 'full-download-digest' ||
        failureStage === 'package-verification' ||
        failureStage === 'runtime-manifest'
      const diagnosticStage =
        failureStage === 'full-download-digest' ? 'package-verification' : failureStage
      record('finish', isCurrent() ? 'failed' : 'interrupted', {
        stage: windows ? diagnosticStage : undefined,
        diagnostic: redactDiagnosticError(error),
      })
      if (isCurrent()) {
        if (
          failureStage === 'receipt-discard' ||
          (failureStage === 'receipt-close' &&
            retainedWindows &&
            windowsPrepared === retainedWindows)
        ) {
          publishUpdateSnapshot({
            phase: 'failed',
            currentVersion: snapshot.currentVersion,
            errorOrigin: 'install',
            errorFallback: 'activation_recovery_required',
          })
          return false
        }
        if (error instanceof updater.ActivationCandidateChanged) {
          try {
            await updater.discardRejectedUpdate(candidate, pushLog, error)
          } catch (failure) {
            if (isCurrent())
              publishUpdateSnapshot({
                phase: 'failed',
                currentVersion: app.getVersion(),
                errorOrigin: 'preparation',
                errorFallback: 'activation_recovery_required',
                error: String(failure),
              })
            return false
          }
          if (failureStage === 'publication') return retireWindowsDownload()
          return recheckConflict()
        }
        if (hasRetainedWindowsReceipt()) return recheckConflict()
        if (retainedCandidate) return retainMacReadyAfterFailure(retainedCandidate)
        const retained = preparationPolicy && !attempt.verifySource ? retainedUpdateReady() : null
        let fallback: UpdateSnapshot['errorFallback'] = attempt.verifySource
          ? 'preparation_failed'
          : undefined
        const retryableDownload =
          windows &&
          (errorOrigin === 'download' || readingPackage) &&
          (transientUpdateFailure(error) || (error as NodeJS.ErrnoException)?.code === 'EIO')
        if (windows) {
          // A failed read cannot establish that the signed digest differs.
          if (readingPackage) errorOrigin = retryableDownload ? 'download' : 'preparation'
          fallback = errorOrigin === 'download' ? 'download_failed' : 'preparation_failed'
          if ((error as NodeJS.ErrnoException)?.code === 'ENOSPC') fallback = 'storage_exhausted'
        }
        publishUpdateSnapshot({
          ...currentUpdateSnapshot(),
          phase: retained ? 'ready' : 'failed',
          candidate: retained?.meta ?? candidate,
          error: windows ? undefined : String(error),
          errorFallback: fallback,
          errorOrigin,
          resumable: windows ? false : undefined,
        })
        if (fallback === 'download_failed' && retryableDownload) return 'retryable-download'
        if (
          windows &&
          (failureStage === 'full-download' || readingPackage) &&
          error instanceof PackageValidationError
        )
          return 'invalid-package'
      }
      return false
    }
  },
  {
    load: () => {
      const checkpoint = updater.readPreparationCheckpoint()
      try {
        return checkpoint &&
          (updater.isUpdateRejected(checkpoint.desiredRelease) ||
            (updater.previewUpdatesEnabled(pushLog) &&
              !updater.previewCandidateAllowed(checkpoint.desiredRelease, pushLog)))
          ? null
          : checkpoint
      } catch (error) {
        // A damaged preview record blocks updates, never application startup.
        pushLog(`[update] preview preparation restore unavailable: ${String(error)}\n`)
        return null
      }
    },
    save: updater.writePreparationCheckpoint,
    failed: (error) => {
      pushLog(`[update] preparation checkpoint failed: ${String(error)}\n`)
      const snapshot = currentUpdateSnapshot()
      const retained = preparationPolicy ? retainedUpdateReady() : null
      // Persisting a successor does not close the ready Velopack helper or invalidate its package.
      let windowsReady = false
      if (
        process.platform === WINDOWS_PLATFORM &&
        snapshot.phase === 'ready' &&
        windowsPrepared &&
        snapshot.candidate &&
        samePreviewArtifact(windowsPrepared.candidate, snapshot.candidate)
      ) {
        try {
          windowsReady = updater.updateCandidateEligible(snapshot.candidate, pushLog, 'observe')
        } catch (observationError) {
          pushLog(
            `[update] prepared package eligibility unavailable: ${String(observationError)}\n`
          )
        }
        if (windowsReady && snapshot.errorOrigin === 'install') return
      }
      publishUpdateSnapshot({
        ...snapshot,
        phase: retained || windowsReady ? 'ready' : 'failed',
        candidate: retained?.meta ?? snapshot.candidate,
        error: process.platform === WINDOWS_PLATFORM ? undefined : String(error),
        errorFallback: process.platform === WINDOWS_PLATFORM ? 'preparation_failed' : undefined,
        errorOrigin: 'preparation',
        resumable: process.platform === WINDOWS_PLATFORM ? false : undefined,
      })
    },
  },
  preparationPolicy,
  Date.now,
  Math.random,
  () => queueMicrotask(armBackgroundUpdateCheck)
)

function reportStartupFailure(title: string, message: string): void {
  pushLog(`[shell] ${title}: ${message}\n`)
  if (headless) {
    void finishApplicationShutdown().then(
      () => app.exit(1),
      (error: unknown) => {
        pushLog(`[startup] failed to drain headless runtime: ${String(error)}\n`)
        app.exit(1)
      }
    )
    return
  }
  if (appQuitting) return
  startupFailureReports += 1
  void app
    .whenReady()
    .then(async () => {
      if (headless || appQuitting || preferenceQuiescence.isPreparing()) return
      if (startupScreen?.isClosing()) await closeStartupScreen()
      if (!windowPresentationAllowed()) return
      const parent = aliveMainWindow()
      if (!startupScreen && parent?.isVisible() && !parent.isMinimized()) {
        await dialog.showMessageBox(parent, { type: 'error', title, message })
        return
      }
      try {
        mainLocalization()
      } catch {
        await applyMainLanguage(DEFAULT_LANGUAGE)
      }
      if (!windowPresentationAllowed()) return
      openStartupScreen()
      if (!startupScreen?.fail(title, message)) {
        await closeStartupScreen()
        if (!windowPresentationAllowed()) return
        openStartupScreen()
        startupScreen?.fail(title, message)
      }
    })
    .catch((error: unknown) => {
      pushLog(`[startup] failure surface unavailable: ${String(error)}\n`)
      app.exit(1)
    })
    .finally(() => {
      startupFailureReports -= 1
    })
}

function openStartupScreen(): void {
  if (!windowPresentationAllowed() || startupScreen) return
  startupScreen = showStartupScreen(
    () => {
      if (startupScreenStartedAt !== null) {
        pushLog(
          `[startup] electron startup screen visible elapsedMs=${Date.now() - startupScreenStartedAt}\n`
        )
      }
    },
    () => {
      runtimePreparation?.abort()
      app.quit()
    },
    (line) => {
      if (windowLifecycleLog) logWindowLifecycle(line)
      else pushLog(line)
    },
    windowPresentationAllowed
  )
  startupScreenStartedAt = Date.now()
  pushLog('[startup] electron startup screen created\n')
}

function setStartupStatus(status: string, fraction?: number): void {
  startupScreen?.setStatus(status, fraction)
}

async function closeStartupScreen(): Promise<void> {
  const current = startupScreen
  if (startupScreenStartedAt !== null) {
    pushLog(
      `[startup] electron startup screen closing elapsedMs=${Date.now() - startupScreenStartedAt}\n`
    )
    startupScreenStartedAt = null
  }
  await current?.close()
  if (startupScreen === current) startupScreen = null
}

async function revealStartupWorkbench(
  window: BrowserWindow,
  usable: () => boolean = () => true
): Promise<boolean> {
  if (
    !usable() ||
    !windowPresentationAllowed() ||
    startupFailureReports > 0 ||
    window.isDestroyed() ||
    startupScreen?.failed()
  )
    return false
  await closeStartupScreen()
  if (
    !usable() ||
    !windowPresentationAllowed() ||
    startupFailureReports > 0 ||
    window.isDestroyed() ||
    startupScreen
  )
    return false
  setLoginWindowVisible?.flush()
  window.show()
  deliverAttentionActivation()
  return true
}

function windowPresentationAllowed(): boolean {
  return (
    !headless && !appQuitting && !preferenceQuiescence.isPreparing() && !startupScreen?.isClosing()
  )
}

function clearBackendRestart(): void {
  if (backendRestartTimer != null) clearTimeout(backendRestartTimer)
  backendRestartTimer = null
}

let finalShutdown: Promise<BackendStopResult> | null = null
const preferenceQuiescence = new PreferenceQuiescence((request) => {
  sendToMainWindow(PREFERENCE_SHUTDOWN_CHANNEL.request, request)
})
let backendQuitFinished = false
let macMaintenanceUncertain = false
let macUpdateMaintenanceActive = false
let developmentControl: Awaited<ReturnType<typeof startDevelopmentControl>> = null

async function connectSetupExit(): Promise<void> {
  if (process.platform !== WINDOWS_PLATFORM || !app.isPackaged || headless) return
  let source: typeof backend = null
  let control: ReturnType<typeof backendUpdateControl> | null = null
  let generation: string | null = null
  let attempted = false
  let drained = false
  let claimed = false
  const server = await listenForSetupExit(
    setupExitPipe(realpathSync.native(applicationInstallation(app).root)),
    {
      confirm: async () => {
        if (
          appQuitting ||
          updateInstallationInProgress ||
          updateInstallAbort ||
          desktopHandoff.isBusy()
        )
          return false
        const text = mainLocalization().getFixedT(null, 'native')
        const result = await dialog.showMessageBox({
          type: 'question',
          title: text('overinstall.title'),
          message: text('overinstall.message'),
          detail: text('overinstall.detail'),
          buttons: [text('overinstall.confirm'), text('tray.cancel')],
          defaultId: 1,
          cancelId: 1,
          noLink: true,
        })
        return result.response === 0
      },
      prepare: async (signal) => {
        if (
          appQuitting ||
          updateInstallationInProgress ||
          updateInstallAbort ||
          desktopHandoff.isBusy()
        )
          throw new Error('Application maintenance is busy')
        source = backend
        control = null
        generation = null
        attempted = false
        drained = false
        claimed = true
        setUpdateInstallationInProgress(true)
        await updatePreparation.stop()
        signal.throwIfAborted()
        assertWindowsInstallationIdle()
        await preferenceQuiescence.prepare(undefined, 'maintenance')
        signal.throwIfAborted()
        if (source !== backend || desktopHandoff.isBusy())
          throw new Error('Workbench changed before installation shutdown')
        control = backendUpdateControl(source)
        windowsUpdateMaintenanceActive = true
        clearBackendRestart()
        attempted = true
        generation = await control.prepareUpdate()
        signal.throwIfAborted()
        const stopped = await drainManagedBackend()
        drained = true
        requireCleanBackendStop(stopped)
        assertWindowsInstallationIdle()
        signal.throwIfAborted()
      },
      recover: async () => {
        if (!claimed) return
        if ((attempted && !generation) || source?.stopping) {
          await drainManagedBackend()
          drained = true
        }
        if (drained) await recoverWindowsInstallationBackend(source?.port)
        else if (control && generation) await control.resume(generation)
        windowsUpdateMaintenanceActive = false
        setUpdateInstallationInProgress(false)
        preferenceQuiescence.resume()
        updatePreparation.resume()
        claimed = false
      },
      exit: () => {
        updateRestartRequested = true
        appQuitting = true
        app.quit()
      },
      failed: (error) => pushLog(`[setup] shutdown coordination failed: ${String(error)}\n`),
    }
  )
  app.once('will-quit', () => server.close())
}

async function connectDevelopmentControl(): Promise<void> {
  let source: typeof backend = null
  let maintenance: ReturnType<typeof backendUpdateControl> | null = null
  developmentControl = await startDevelopmentControl({
    enabled:
      !app.isPackaged &&
      !headless &&
      Boolean(process.env.ELECTRON_RENDERER_URL) &&
      process.argv.includes(DEVELOPMENT_CONTROL_ARGUMENT),
    input: process.stdin,
    timeoutMs: DEVELOPMENT_CONTROL_TIMEOUT_MS,
    quiesceIfIdle: async () => {
      if (
        !backend ||
        appQuitting ||
        desktopHandoff.isBusy() ||
        updateInstallationInProgress ||
        windowsUpdateMaintenanceActive ||
        macUpdateMaintenanceActive
      )
        return null
      const current = backend
      const control = backendUpdateControl(current)
      let generation: string
      try {
        generation = await control.quiesceIfIdle()
      } catch (error) {
        if (error instanceof BackendMaintenanceRejected) return null
        throw error
      }
      try {
        await preferenceQuiescence.prepare()
      } catch {
        await control.resume(generation)
        preferenceQuiescence.resume()
        return null
      }
      if (backend !== current) throw new Error('development backend changed during maintenance')
      source = current
      maintenance = control
      return generation
    },
    resume: async (generation) => {
      if (!maintenance || backend !== source) throw new Error('development maintenance unavailable')
      await maintenance.resume(generation)
      preferenceQuiescence.resume()
      source = null
      maintenance = null
    },
    prepareExit: async () => {
      if (!maintenance || backend !== source) throw new Error('development maintenance unavailable')
      requireCleanBackendStop(await finishApplicationShutdown())
    },
    exit: () => app.quit(),
  })
  if (developmentControl) pushLog('[dev] private development control connected\n')
}

async function finishApplicationShutdown(): Promise<BackendStopResult> {
  if (finalShutdown) return finalShutdown
  appQuitting = true
  browserVaultIpc?.lock()
  browserVault?.lock()
  finalShutdown = drainManagedBackend()
    .then(async (result) => {
      await assetServer?.close()
      backendQuitFinished = true
      return result
    })
    .catch((error) => {
      finalShutdown = null
      throw error
    })
  return finalShutdown
}

async function stopManagedBackend(): Promise<void> {
  await preferenceQuiescence.prepare()
  requireCleanBackendStop(await drainManagedBackend())
}

async function drainManagedBackend(): Promise<BackendStopResult> {
  browserStorage?.revoke()
  const retiringGrants = browserGrants
  browserGrants?.revokeAll()
  revokeAgentBrowserLeases()
  browserGrantScopeSubscription?.()
  browserGrantScopeSubscription = null
  backendManaged = false
  clearBackendRestart()
  const current = backend
  if (current) {
    logWindowLifecycle(
      `[shell] backend stop requested pid=${current.proc?.pid ?? null} port=${current.port} quitting=${appQuitting} installing=${updateInstallationInProgress} restarting=${updateRestartRequested}\n`
    )
  }
  const result = await stopBackend(current)
  if (appQuitting) {
    browserStorage?.close()
    await browserHost?.dispose()
  }
  const storageResults = await Promise.allSettled(
    [...browserStorageOwners].map((owner) => owner.drain())
  )
  const storageFailures = storageResults.filter(
    (result): result is PromiseRejectedResult => result.status === 'rejected'
  )
  if (storageFailures.length)
    throw new AggregateError(
      storageFailures.map((result) => result.reason),
      'Browser storage did not drain'
    )
  for (const owner of browserStorageOwners)
    if (owner !== browserStorage) browserStorageOwners.delete(owner)
  retiringGrants?.retireTransport()
  if (backend === current) backend = null
  return result
}

function restartDelayMs(attempt: number): number {
  return Math.min(BACKEND_RESTART_BASE_DELAY_MS * 2 ** attempt, BACKEND_RESTART_MAX_DELAY_MS)
}

function superviseBackend(handle: BackendHandle): void {
  void handle.exited.then((exit) => {
    if (handle.stopping || !backendManaged || appQuitting || backend !== handle) return
    browserStorage?.revoke()
    const retiringGrants = browserGrants
    browserGrants?.revokeAll()
    browserHost?.historyAgent.revokeAll()
    revokeAgentBrowserLeases()
    browserGrantScopeSubscription?.()
    browserGrantScopeSubscription = null
    backend = null
    startupState.begin()
    lastBackendPort = handle.port
    logWindowLifecycle(
      `[shell] backend stopped unexpectedly pid=${handle.proc?.pid ?? null} port=${handle.port} code=${exit.code} signal=${exit.signal}; draining before recovery\n`
    )
    if (process.platform !== WINDOWS_PLATFORM) {
      void (handle.agentTransport?.close() ?? Promise.resolve()).then(() => {
        retiringGrants?.retireTransport()
      })
      scheduleBackendRestart(handle.port)
      return
    }
    void stopBackend(handle)
      .then(() => {
        retiringGrants?.retireTransport()
        scheduleBackendRestart(handle.port)
      })
      .catch((error: unknown) => {
        logWindowLifecycle(
          `[shell] runtime family drain failed; recovery withheld: ${String(error)}\n`
        )
        reportStartupFailure(startupFailureTitle(), String(error))
      })
  })
}

let preparedToolPrincipal: string | undefined

async function prepareManagedRuntime(onReused: () => void): Promise<boolean> {
  if (process.platform !== WINDOWS_PLATFORM || !app.isPackaged) {
    onReused()
    return true
  }
  const application = dirname(applicationResources(app))
  const config = resolveProductConfig(pushLog)
  const t = mainLocalization().getFixedT(null, 'native')
  runtimePreparation = new AbortController()
  let preparedComponents = false
  try {
    for (;;) {
      const timing = new ComponentTimer(
        { kind: COMPONENT_TIMING.runtime, version: app.getVersion() },
        COMPONENT_TIMING.startup,
        logWindowLifecycle
      )
      try {
        let end = timing.start(COMPONENT_TIMING.inspect)
        preparedToolPrincipal = await inspectWindowsRuntime(
          application,
          logWindowLifecycle,
          runtimePreparation.signal
        )
        end()
        if (preparedToolPrincipal) {
          timing.finish(false)
          if (!preparedComponents) onReused()
          break
        }
        preparedComponents = true
        end = timing.start(COMPONENT_TIMING.manifest)
        const manifest = await installedRuntimeManifest(
          application,
          config.updatePackageKeys ?? {},
          config
        )
        end()
        end = timing.start(COMPONENT_TIMING.download)
        await downloadRuntimeComponents({
          log: logWindowLifecycle,
          root: dirname(application),
          native: storageNative,
          baseUrl: config.updateBaseUrl,
          manifest,
          signal: runtimePreparation.signal,
          onProgress: (state) =>
            setStartupStatus(
              state.phase === 'downloading'
                ? t('startup.componentDownloading', {
                    name: state.kind,
                    percent: Math.floor((state.received / state.total) * 100),
                  })
                : t('startup.componentChecking', { name: state.kind }),
              state.phase === 'downloading' && state.total > 0
                ? state.received / state.total
                : undefined
            ),
        })
        end()
        setStartupStatus(t('startup.stages.components'))
        end = timing.start(COMPONENT_TIMING.helper)
        preparedToolPrincipal = await prepareWindowsRuntime(
          application,
          logWindowLifecycle,
          runtimePreparation.signal,
          (progress) => {
            const options = {
              name: progress.kind,
              count: progress.files,
              total: progress.totalFiles,
              percent:
                progress.totalBytes > 0
                  ? Math.floor((progress.bytes / progress.totalBytes) * 100)
                  : 0,
            }
            setStartupStatus(
              progress.phase === 'extracting'
                ? t('startup.componentExtracting', options)
                : progress.phase === 'publishing'
                  ? t('startup.componentPublishing', options)
                  : progress.phase === 'complete' || progress.phase === 'reused'
                    ? t('startup.componentReady', options)
                    : t('startup.componentChecking', options),
              progress.phase === 'extracting' && progress.totalBytes > 0
                ? progress.bytes / progress.totalBytes
                : undefined
            )
          }
        )
        end()
        timing.finish(false)
        break
      } catch (error) {
        timing.finish(true)
        pushLog(`[runtime] component preparation failed: ${String(error)}\n`)
        if (runtimePreparation.signal.aborted || appQuitting) return false
        if (headless) throw error
        const result = await dialog.showMessageBox({
          type: 'error',
          title: t('startup.title'),
          message: t('startup.componentFailed'),
          detail: String(error),
          buttons: [t('startup.retry'), t('startup.exit')],
          defaultId: 0,
          cancelId: 1,
          noLink: true,
        })
        if (result.response !== 0) {
          app.quit()
          return false
        }
      }
    }
  } catch (error) {
    reportStartupFailure(t('startup.title'), `${t('startup.componentFailed')}\n${String(error)}`)
    return false
  } finally {
    runtimePreparation = null
  }
  if (appQuitting) return false
  return true
}

async function startPreparedBackend(onReused: () => void = () => {}): Promise<boolean> {
  const generation = startupState.begin()
  const timing = new ComponentTimer(
    { kind: COMPONENT_TIMING.desktop, version: app.getVersion() },
    COMPONENT_TIMING.startup,
    logWindowLifecycle
  )
  let ready = false
  try {
    let end = timing.start(COMPONENT_TIMING.runtimePreparation)
    if (!(await prepareManagedRuntime(onReused))) {
      startupState.fail(generation, 'startupFailed', false)
      return false
    }
    end()
    end = timing.start(COMPONENT_TIMING.backendReady)
    ready = await startManagedBackend(undefined, generation)
    if (ready) end()
    return ready
  } catch (error) {
    startupState.fail(generation, 'startupFailed', false)
    pushLog(`[shell] runtime preparation failed: ${String(error)}\n`)
    return false
  } finally {
    timing.finish(!ready)
  }
}

async function startManagedBackend(
  preferredPort?: number,
  preparedGeneration?: number
): Promise<boolean> {
  if (appQuitting) return false
  if (macUpdateMaintenanceActive || windowsUpdateMaintenanceActive || updateRestartRequested)
    return false
  if (backendStart) return backendStart
  lastBackendFailure = null
  const generation = preparedGeneration ?? startupState.begin()
  const historyOwner = {}
  const next = startBackend(pushLog, {
    downloadBrowser: () =>
      browserPolicy?.agentUseEnabled() ? (browserHost?.download ?? null) : null,
    downloadReveal: (tabId, sessionId) => {
      const host = browserHost
      void host?.ui
        .page({ kind: 'target', tabId })
        .then((reply) => {
          if (reply.ok && host === browserHost)
            sendToMainWindow(BROWSER_REVEAL_CHANNEL, {
              source: 'download',
              sessionId,
              target: reply.target,
            })
        })
        .catch(() => pushLog('[download-browser] page reveal failed\n'))
    },
    defaultProjectName: mainLocalization().t('project:defaultName'),
    ...(preferredPort == null ? {} : { port: preferredPort }),
    testHarness: headless,
    toolPrincipal: preparedToolPrincipal,
    accountBaseUrl: launchAccountBase,
    lifecycleLog: logWindowLifecycle,
    browserList: () => {
      if (!browserPolicy?.agentUseEnabled()) throw new Error('browser_agent_use_disabled')
      const host = browserHost
      if (!host) return []
      return host
        .snapshot()
        .tabs.filter((tab) => !host.agent.isDownloadTarget(tab.tabId))
        .map((tab) => ({
          tab_id: tab.tabId,
          origin: (() => {
            try {
              return new URL(tab.url).origin
            } catch {
              return ''
            }
          })(),
          title: tab.title.slice(0, 256),
        }))
    },
    browserListAuthority: () => browserPolicy?.agentUseRevision() ?? null,
    componentCheck: renderComponent,
    workbenchToolAction: async (turn, operation, requestId) => {
      const result = await workbenchToolHost.invoke(turn, operation, requestId)
      logWindowLifecycle(
        `[workbench-tool] ${JSON.stringify({
          requestId,
          sessionId: turn.sessionId,
          productTurnId: turn.productTurnId,
          operation: operation.operation,
          ...(operation.operation === 'invoke_tool'
            ? { name: operation.name }
            : { capability: operation.capability }),
          status: result.status,
          ...(typeof result.error === 'string' ? { error: result.error } : {}),
        })}`
      )
      return result
    },
    browserSearchAction: (input) => {
      const host = browserHost
      const backendOwner = backend
      if (!host || !backendOwner || !browserGrants || !browserAgentController)
        return Promise.reject(new Error('browser_unavailable'))
      return runBrowserSearch(input, {
        registry: host.search,
        grants: browserGrants,
        controller: browserAgentController,
        enabled: () =>
          !appQuitting &&
          backend === backendOwner &&
          !backendOwner.stopping &&
          browserHost === host,
        onStage: (stage, tabId) =>
          pushLog(
            `[browser-search] ${JSON.stringify({
              requestId: input.requestId,
              sessionId: input.scope.sessionId,
              tabId,
              stage,
            })}\n`
          ),
        onFailure: (stage, code, tabId) =>
          pushLog(
            `[browser-search] failed ${JSON.stringify({
              requestId: input.requestId,
              sessionId: input.scope.sessionId,
              tabId,
              stage,
              code,
            })}\n`
          ),
      })
    },
    browserPrepareRead: (input) => {
      if (!browserGrants) throw new Error('browser_grant_unavailable')
      return browserGrants.prepareRead({
        sessionId: input.scope.sessionId,
        turnId: input.scope.turnId,
        requestId: input.requestId,
        tabId: input.tabId,
        intent: input.intent,
      })
    },
    browserReadActions: {
      snapshot: async (input) => {
        const grants = browserGrants
        const controller = browserAgentController
        if (!grants || !controller) throw new Error('browser_unavailable')
        const onAbort = (): void => {
          grants.cancelSnapshot(input.grantRequestId)
          controller.revoke(input.tabId)
        }
        input.signal.addEventListener('abort', onAbort, { once: true })
        try {
          const authority = await grants.acquireSnapshot({
            scope: input.scope,
            requestId: input.grantRequestId,
            proofId: input.proofId,
            tabId: input.tabId,
          })
          if (input.signal.aborted) throw new Error('request_expired')
          const snapshot = await controller.snapshot(authority)
          if (input.signal.aborted) throw new Error('request_expired')
          grants.finishSnapshot(authority, snapshot.snapshotId)
          return snapshot
        } catch (error) {
          grants.cancelSnapshot(input.grantRequestId)
          controller.revoke(input.tabId)
          throw error
        } finally {
          input.signal.removeEventListener('abort', onAbort)
        }
      },
      read: async (input) => {
        const grants = browserGrants
        const controller = browserAgentController
        if (!grants || !controller) throw new Error('browser_unavailable')
        const authority = grants.readAuthority({
          scope: input.scope,
          tabId: input.tabId,
          snapshotId: input.snapshotId,
        })
        const onAbort = (): void => {
          grants.cancelSnapshot(authority.grantRequestId)
          controller.revoke(input.tabId)
        }
        input.signal.addEventListener('abort', onAbort, { once: true })
        try {
          if (input.signal.aborted) throw new Error('request_expired')
          const element = await controller.read({
            ...authority,
            snapshotId: input.snapshotId,
            elementRef: input.elementRef,
          })
          if (input.signal.aborted) throw new Error('request_expired')
          return element
        } finally {
          input.signal.removeEventListener('abort', onAbort)
        }
      },
      cancel: (input) => {
        const grants = browserGrants
        if (!grants) throw new Error('browser_unavailable')
        if (
          grants.cancelRead({
            scope: input.scope,
            requestId: input.grantRequestId,
            tabId: input.tabId,
          })
        ) {
          browserAgentController?.revoke(input.tabId)
        }
      },
    },
    browserNavigateActions: {
      close: (input) => {
        const host = browserHost
        if (!host || input.signal.aborted || !browserPolicy?.agentUseEnabled())
          throw new Error('browser_unavailable')
        host.agent.closeAgentTarget(input.scope.sessionId, input.tabId)
      },
      open: async (input) => {
        const host = browserHost
        if (!host || input.signal.aborted || !browserPolicy?.agentUseEnabled())
          throw new Error('browser_unavailable')
        const target = await host.agent.createAgentTarget(input.scope.sessionId)
        if (input.signal.aborted || browserHost !== host || !browserPolicy?.agentUseEnabled()) {
          target.close()
          throw new Error('browser_unavailable')
        }
        return target
      },
      prepare: (input) => {
        const grants = browserGrants
        const controller = browserAgentController
        if (!grants || !controller || !browserPolicy?.agentUseEnabled())
          throw new Error('browser_unavailable')
        if (
          !resolveProductConfig(pushLog).features.browserAdvancedSettings &&
          !browserHost?.agent.isAgentTarget(input.tabId, input.scope.sessionId)
        )
          throw new Error('browser_unavailable')
        const proof = grants.prepareNavigate({
          sessionId: input.scope.sessionId,
          turnId: input.scope.turnId,
          requestId: input.requestId,
          tabId: input.tabId,
          url: input.url,
          intent: input.intent,
        })
        try {
          controller.prepareNavigate(proof)
        } catch (error) {
          grants.cancelNavigate({
            scope: input.scope,
            requestId: input.requestId,
            tabId: input.tabId,
          })
          throw error
        }
        return proof
      },
      execute: async (input) => {
        const grants = browserGrants
        const controller = browserAgentController
        if (!grants || !controller || !browserPolicy?.agentUseEnabled())
          throw new Error('browser_unavailable')
        const onAbort = (): void => {
          try {
            const revokedTabId = grants.cancelNavigate({
              scope: input.scope,
              requestId: input.grantRequestId,
              tabId: input.tabId,
            })
            if (revokedTabId) controller.cancelNavigate(input.grantRequestId, revokedTabId)
          } catch {}
        }
        input.signal.addEventListener('abort', onAbort, { once: true })
        try {
          if (input.signal.aborted) throw new Error('request_expired')
          const grant = await grants
            .acquireNavigate({
              scope: input.scope,
              requestId: input.grantRequestId,
              proofId: input.proofId,
              tabId: input.tabId,
            })
            .catch((error) => {
              pushLog(
                `[browser-navigation] acquire failed request=${input.requestId} error=${error instanceof Error ? error.message : 'unknown'}\n`
              )
              throw error
            })
          if (input.signal.aborted || !browserPolicy?.agentUseEnabled())
            throw new Error('request_expired')
          await controller.executeNavigate(grant).catch((error) => {
            pushLog(
              `[browser-navigation] execute failed request=${input.requestId} error=${error instanceof Error ? error.message : 'unknown'}\n`
            )
            throw error
          })
          if (input.signal.aborted) throw new Error('request_expired')
          const host = browserHost
          if (host && host.snapshot().activeTabId !== input.tabId) return
          const page = await host?.ui.page({ kind: 'target', tabId: input.tabId })
          if (input.signal.aborted || browserHost !== host || !browserPolicy?.agentUseEnabled())
            throw new Error('request_expired')
          if (page?.ok)
            sendToMainWindow(BROWSER_REVEAL_CHANNEL, {
              sessionId: input.scope.sessionId,
              target: page.target,
            })
        } finally {
          input.signal.removeEventListener('abort', onAbort)
        }
      },
      cancel: (input) => {
        const revokedTabId = browserGrants?.cancelNavigate({
          scope: input.scope,
          requestId: input.grantRequestId,
          tabId: input.tabId,
        })
        if (revokedTabId) browserAgentController?.cancelNavigate(input.grantRequestId, revokedTabId)
      },
    },
    browserActionActions: {
      captureLifecycle: () => {
        const owner = browserAgentController
        return () => owner !== null && owner === browserAgentController && owner.isAvailable()
      },
      prepare: async (input) => {
        const controller = browserAgentController
        const grants = browserGrants
        if (!controller || !grants || !browserPolicy?.agentUseEnabled())
          throw new Error('browser_action_unavailable')
        let proof: Awaited<ReturnType<typeof controller.prepareAction>> | null = null
        let stage = 'prepare'
        try {
          if (input.readGrant) {
            stage = 'acquire-read'
            const authority = await grants.acquireSnapshot({
              scope: input.scope,
              requestId: input.readGrant.requestId,
              proofId: input.readGrant.proofId,
              tabId: input.tabId,
            })
            if (
              controller !== browserAgentController ||
              grants !== browserGrants ||
              input.signal.aborted
            )
              throw new Error('stale_grant')
            stage = 'revalidate-observation'
            proof = await controller.prepareObservedAction({ ...input, ...authority })
            if (
              controller !== browserAgentController ||
              grants !== browserGrants ||
              input.signal.aborted
            )
              throw new Error('stale_grant')
            stage = 'bind-observation'
            grants.finishActionObservation(authority, input.snapshotId)
          } else proof = await controller.prepareAction(input)
          stage = 'extend-grant'
          grants.extendActionLease(
            {
              scope: proof.scope,
              tabId: proof.tabId,
              grantId: proof.grantId,
              grantRequestId: proof.grantRequestId,
              grantRevision: proof.grantRevision,
            },
            proof.snapshotId,
            proof.expiresAt
          )
          stage = 'extend-action'
          controller.extendActionLease(proof.requestId, proof.proofId)
          return proof
        } catch (error) {
          console.info(
            '[browser-agent] action preparation failed',
            JSON.stringify({
              stage,
              code: agentFailureCode(error),
              errorType:
                error instanceof TypeError
                  ? 'type'
                  : error instanceof ReferenceError
                    ? 'reference'
                    : 'operation',
            })
          )
          if (proof) controller.cancelAction(proof.requestId, proof.tabId)
          if (input.readGrant) grants.cancelSnapshot(input.readGrant.requestId)
          throw error
        }
      },
      execute: async (input) => {
        const controller = browserAgentController
        if (!controller || !browserPolicy?.agentUseEnabled())
          throw new Error('browser_action_unavailable')
        const onAbort = (): void => {
          controller.revoke(input.tabId)
        }
        input.signal.addEventListener('abort', onAbort, { once: true })
        try {
          if (input.signal.aborted) throw new Error('request_expired')
          await controller.executeApprovedAction({
            scope: input.scope,
            requestId: input.grantRequestId,
            proofId: input.proofId,
            tabId: input.tabId,
          })
          if (input.signal.aborted) throw new Error('action_outcome_unknown')
        } finally {
          input.signal.removeEventListener('abort', onAbort)
        }
      },
      cancel: (input) => {
        browserAgentController?.cancelAction(input.grantRequestId, input.tabId)
      },
      waitForEffects: (scope, signal) => {
        if (!browserAgentController) throw new Error('browser_unavailable')
        return browserAgentController.waitForEffects(scope, signal)
      },
    },
    browserHistoryActions: {
      prepare: (input) => {
        const authority = browserHost?.historyAgent
        if (!authority) throw new Error('browser_unavailable')
        return authority.prepare(input)
      },
      execute: async (input) => {
        const authority = browserHost?.historyAgent
        if (!authority) throw new Error('browser_unavailable')
        authority.watchOwner(historyOwner, next.exited)
        const request = {
          scope: input.scope,
          requestId: input.grantRequestId,
          proofId: input.proofId,
          owner: historyOwner,
          signal: input.signal,
        }
        await authority.waitForApproval(request)
        return authority.execute(request)
      },
      cancel: (input) => {
        browserHost?.historyAgent.cancel({
          scope: input.scope,
          requestId: input.grantRequestId,
          proofId: input.proofId,
        })
      },
      complete: (input) => {
        const authority = browserHost?.historyAgent
        if (!authority) throw new Error('browser_unavailable')
        authority.complete({
          scope: input.scope,
          requestId: input.grantRequestId,
          proofId: input.proofId,
        })
      },
      waitForLeases: (scope, signal) =>
        browserHost?.historyAgent.waitForLeases(scope, signal) ?? Promise.resolve(),
    },
  })
  backend = next
  const start = (async (): Promise<boolean> => {
    let ready = false
    try {
      ready = await next.ready
    } catch (e) {
      next.error ??= { kind: 'startupFailed', detail: String(e) }
    }
    if (appQuitting || next.stopping || backend !== next) return false
    if (!ready) {
      lastBackendFailure = next.error
      logWindowLifecycle(
        `[shell] backend startup failed pid=${next.proc?.pid ?? null} port=${next.port} failure=${next.error?.kind ?? null}\n`
      )
      startupState.fail(
        generation,
        next.error?.kind ?? 'startupFailed',
        next.error?.kind !== SCHEMA_UPGRADE_REQUIRED
      )
      await stopBackend(next)
      if (backend === next) backend = null
      return false
    }
    apiBase = next.baseUrl || apiBase
    bindBrowserGrantScope()
    await browserHost?.setApiBase(apiBase)
    lastBackendPort = next.port
    logWindowLifecycle(`[shell] backend ready pid=${next.proc?.pid ?? null} port=${next.port}\n`)
    superviseBackend(next)
    if (backend === next && !next.stopping && !appQuitting) void browserStorage?.activate()
    return true
  })()
  backendStart = start
  try {
    return await start
  } finally {
    if (backendStart === start) backendStart = null
  }
}

function bindBrowserGrantScope(): void {
  browserGrantScopeSubscription?.()
  browserGrantScopeSubscription =
    backend?.agentTransport?.onScopeEnd((scope) => {
      browserGrants?.revokeScope(scope)
      browserHost?.historyAgent.revokeScope(scope)
      revokeAgentBrowserLeases(scope)
    }) ?? null
}

function revokeAgentBrowserLeases(scope?: BrowserReadScope): void {
  for (const tab of browserHost?.snapshot().tabs ?? [])
    browserAgentController?.revoke(tab.tabId, scope)
}

function scheduleBackendRestart(previousPort?: number): void {
  if (macUpdateMaintenanceActive || windowsUpdateMaintenanceActive || updateRestartRequested) return
  if (!backendManaged || appQuitting || backendRestartTimer != null) return
  const attempt = backendRestartAttempts
  const delay = restartDelayMs(attempt)
  const reusePort = attempt < BACKEND_PORT_REUSE_ATTEMPTS ? previousPort : undefined
  backendRestartAttempts += 1
  logWindowLifecycle(
    `[shell] backend recovery attempt ${backendRestartAttempts} in ${delay}ms${reusePort ? ` (reuse port ${reusePort})` : ''}\n`
  )
  backendRestartTimer = setTimeout(() => {
    backendRestartTimer = null
    void (async () => {
      const pending = startManagedBackend(reusePort)
      const generation = startupState.snapshot().generation
      const expectedBackend = backend
      const ready = await pending
      if (!ready) {
        logWindowLifecycle('[shell] backend recovery failed\n')
        scheduleBackendRestart(previousPort)
        return
      }
      const win = aliveMainWindow()
      if (win && currentStartup(generation, expectedBackend, win)) {
        await initializeWindowServices(
          win,
          process.env.ELECTRON_RENDERER_URL || rendererBase + ROOT_ROUTE,
          process.env.ELECTRON_RENDERER_URL,
          browserStorageWindowGeneration
        )
        if (!currentStartup(generation, expectedBackend, win)) return
        startupState.complete(generation, apiBase)
        finalizeStartup('')
      }
      backendRestartAttempts = 0
      logWindowLifecycle(
        `[shell] backend recovered pid=${backend?.proc?.pid ?? null} port=${backend?.port ?? null}\n`
      )
    })().catch((error: unknown) => {
      logWindowLifecycle(`[shell] backend recovery failed: ${String(error)}\n`)
      reportStartupFailure(startupFailureTitle(), String(error))
    })
  }, delay)
}

async function ensureBackendForWindow(): Promise<boolean> {
  if (!backendManaged || backend) return true
  clearBackendRestart()
  const ready = await startManagedBackend(lastBackendPort)
  if (!ready) scheduleBackendRestart(lastBackendPort)
  return ready
}

const configuredWorkspace = process.env[SCHOLARSEED_DEFAULT_WORKSPACE_ENV]
if (configuredWorkspace && !remoteServeWorkspace) {
  pathAuthorizer.add('workspace', configuredWorkspace)
}

function pathAuthorizerForApplication(path: string): string {
  return realpathSync.native(resolve(path))
}

// ---------------------------------------------------------------------------
// 凭据 cookie 与设备身份
// ---------------------------------------------------------------------------

const AUTH_STATUS_REQUEST_TIMEOUT_MS = 5000
const AUTH_COOKIE_NAME = 'scholarseed_token'
const AUTH_COOKIE_TTL_SECONDS = 30 * 24 * 3600
// 采纳结果回报（proposal 73 §6.3）：把最后一公里也变成网页可见。用刚换到的 access
// token 做 Bearer，所以 exchange 失败的两类根本回报不了 —— 那两种情况下没有 token。
// 终结型交接失败时主进程主动把首页推回渲染层。认领原本是 pull-only（渲染层挂载时拉
// 一次），而失败发生时渲染层早就挂载完了，不会再拉一次 —— 所以需要这条推送边。
const LANDING_REOPEN_CHANNEL = 'scholarseed:landing-reopen'
// 本机协调的进程实例 id（proposal 74 §7.4）。刻意不用 pid：pid 会被复用，重启后的新
// 进程可能拿到同一个 pid，从而意外接管前身的 claim —— 那恰好违反「重启后重新登录」。
const HANDOFF_INSTANCE_ID = randomUUID()
// 设备身份落产品家目录: 账号服务的设备列表/远程登出靠这个 id 认机器, 所以它必须
// 跳重启稳定 (不能每次启动新生一个, 否则后台设备列表会无限膨胀)。

function isExternalUrl(url: string): boolean {
  try {
    const u = new URL(url)
    const isLocalhost = u.hostname === '127.0.0.1' || u.hostname === 'localhost'
    return u.protocol === 'https:' || (u.protocol === 'http:' && !isLocalhost)
  } catch {
    return false
  }
}

function revealMainWindow(reason: string): boolean {
  if (!windowPresentationAllowed() || startupFailureReports > 0) return false
  if (startupScreen?.failed()) {
    startupScreen.reveal()
    return false
  }
  if (startupScreen && startupState.snapshot().phase !== STARTUP_PHASE.failed) {
    logWindowLifecycle(`[shell] reveal deferred until startup completes; ${reason}\n`)
    return false
  }
  const win = mainWindow
  if (!win || win.isDestroyed()) {
    logWindowLifecycle(`[shell] reveal unavailable; ${reason}\n`)
    return false
  }
  mainWindowHiding?.cancel()
  setLoginWindowVisible?.flush()
  logWindowLifecycle(
    `[shell] reveal window=${win.id} visible=${win.isVisible()} minimized=${win.isMinimized()} enabled=${win.isEnabled()}; ${reason}\n`
  )
  if (win.isMinimized()) win.restore()
  win.show()
  if (process.platform === MACOS_PLATFORM) app.focus({ steal: true })
  win.focus()
  logWindowLifecycle(
    `[shell] main window shown visible=${win.isVisible()} focused=${win.isFocused()}; ${reason}\n`
  )
  return true
}

function activateAttention(id: string): void {
  pendingAttentionId = id
  revealMainWindow('notification activation')
  deliverAttentionActivation()
}

function deliverAttentionActivation(): void {
  const window = aliveMainWindow()
  if (!attentionRendererReady || !window || !pendingAttentionId) return
  if (!revealMainWindow('notification route ready')) return
  const id = pendingAttentionId
  pendingAttentionId = null
  window.webContents.send(ATTENTION_CLICK_CHANNEL, id)
  pushLog(`[attention] id=${id} activated\n`)
}

// A shared session cookie authenticates both renderer fetch and EventSource,
// which cannot supply an Authorization header.
async function setAuthCookie(win: BrowserWindow, token: string): Promise<void> {
  const url = apiBase + ROOT_ROUTE
  if (!token) {
    await win.webContents.session.cookies.remove(url, AUTH_COOKIE_NAME)
    return
  }
  await win.webContents.session.cookies.set({
    url,
    name: AUTH_COOKIE_NAME,
    value: token,
    path: ROOT_ROUTE,
    httpOnly: true,
    // dev 期 renderer 在 Vite 源 (localhost:5173)、后端在 127.0.0.1:<port>: 不同主机即
    // 跨站。SameSite=Lax 只放行顶层导航, 不会跟着 XHR/SSE 发出去 —— 表现成「登录
    // 看上去成功进了主页, 但每个数据请求都 401」这种最难查的假成功。
    // SameSite=None 必须配 Secure; localhost/127.0.0.1 是 Chromium 认定的可信源,
    // http 下也接受 Secure cookie。
    sameSite: 'no_restriction',
    secure: true,
    expirationDate: Date.now() / 1000 + AUTH_COOKIE_TTL_SECONDS,
  })
}

async function readAuthCookie(win: BrowserWindow): Promise<string> {
  const found = await win.webContents.session.cookies.get({ name: AUTH_COOKIE_NAME })
  return found.length > 0 ? found[0].value : ''
}

// ---------------------------------------------------------------------------
// 双 token 续期 — access 快到期时拿 safeStorage 里的 refresh 静默换新（轮转）。
// ---------------------------------------------------------------------------

/** 账号服务地址从 serve 的 /api/auth/status 取（与渲染层同源，不自带配置）。 */
async function accountBaseUrlFromServe(signal?: AbortSignal): Promise<string> {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), AUTH_STATUS_REQUEST_TIMEOUT_MS)
  try {
    const r = await fetch(`${apiBase}/api/auth/status`, {
      signal: signal ? AbortSignal.any([signal, ctl.signal]) : ctl.signal,
    })
    const status = (await r.json()) as { account_base_url?: string }
    return String(status.account_base_url || '').replace(/\/+$/, '')
  } catch {
    return ''
  } finally {
    clearTimeout(timer)
  }
}

// 单飞闸: 启动触发与每小时定时可能撞在一起, 并发轮转会让第二个请求出示已轮转的
// 旧 refresh, 被服务端判成重放把整个会话族掐断 —— 用户会因为自己的客户端打架被登出。
let refreshInflight: Promise<void> | null = null
let refreshTimerRegistered = false

function ensureFreshAuth(startup = false): Promise<void> | undefined {
  // Token rotation changes both remote and local credentials. Native candidates
  // must first commit their current workbench; a timer cannot start this write
  // during warmup or inherit readiness from an earlier backend/document.
  if (refreshInflight) return refreshInflight
  if (appQuitting || updateInstallationInProgress || !desktopWorkbenchReady()) return
  const win = aliveMainWindow()
  if (!win) return
  refreshInflight = Promise.resolve().then(async () => {
    try {
      const access = await readAuthCookie(win)
      if (!access) {
        if (startup) logWindowLifecycle('[auth] startup renewal skipped: access cookie absent')
        return
      }
      const exp = accessExpSeconds(access)
      // Tokens without a JWT expiry do not participate in account refresh.
      if (exp == null) return
      if (exp - Date.now() / 1000 > REFRESH_AHEAD_SECONDS) return
      const refreshToken = loadRefreshToken(refreshNamespace)
      // 存量单 token 登录没有 refresh 文件: 续不了, 到期重登一次即进入新体系
      if (!refreshToken) {
        if (startup)
          logWindowLifecycle('[auth] startup renewal skipped: refresh credential unavailable')
        return
      }
      const accountBase = await accountBaseUrlFromServe()
      if (!accountBase) return
      const outcome = await refreshTokens(accountBase, refreshToken)
      if (outcome.ok) {
        await setAuthCookie(win, outcome.data.token)
        saveRefreshToken(outcome.data.refresh_token, refreshNamespace, pushLog)
        pushLog('[shell] access token renewed via refresh rotation\n')
      } else if (outcome.rejected) {
        // 服务端明确拒绝 = 族已不可信（吊销/重放/超出宽限期的旧 refresh）: 清凭据。
        // 登录不是门禁, 清完不会把用户踢去登录页 —— 应用退回未登录态, 界面上的身份
        // 随随后的 401 清空, 要登录由用户自己从账户菜单打开。
        // 网络抖动（rejected=false）不清, 等下个检查周期重试 —— 服务端有宽限窗口，
        // 「上次轮转成功但响应丢了」这种重试会被判成重试而不是重放。
        saveRefreshToken('', refreshNamespace, pushLog)
        await setAuthCookie(win, '')
        pushLog(`[shell] token refresh rejected (${outcome.error}); credentials cleared\n`)
      } else {
        pushLog(`[shell] token refresh deferred (${outcome.error})\n`)
      }
    } catch (e) {
      pushLog(`[shell] WARN token refresh error: ${String(e)}\n`)
    } finally {
      refreshInflight = null
    }
  })
  return refreshInflight
}

function registerRefreshTimer(): void {
  if (refreshTimerRegistered) return
  refreshTimerRegistered = true
  setInterval(() => ensureFreshAuth(), REFRESH_CHECK_INTERVAL_MS)
}

async function restoreScheduleCredentials(win: BrowserWindow): Promise<void> {
  const current = backend
  await ensureFreshAuth(true)
  if (backendManaged && current) void startDesktopSchedules(win, current)
}

async function startDesktopSchedules(win: BrowserWindow, current: BackendHandle): Promise<void> {
  let attempt = 0
  while (!appQuitting && !current.stopping && backend === current && aliveMainWindow() === win) {
    try {
      const response = await win.webContents.session.fetch(
        `${current.baseUrl}/api/serve/schedules/start`,
        {
          method: 'POST',
          credentials: 'include',
          redirect: 'error',
          headers: { [HOST_PROCESS_HEADER]: backendHostProcessKey() },
        }
      )
      if (response.ok) return
      if (!attempt) pushLog(`[schedules] startup request returned ${response.status}\n`)
    } catch {
      if (!attempt) pushLog('[schedules] startup request unavailable\n')
    }
    await new Promise((resolve) => setTimeout(resolve, restartDelayMs(attempt++)))
  }
}

/** 登出后台腿: 通知账号服务吊销整族。永不 await —— 本地凭据已经清掉, 这一步失败
 *  只意味着服务端那条族要等 refresh 自然过期, 不该让用户为它等一次网络超时。 */
async function revokeFamilyInBackground(refreshToken: string): Promise<void> {
  try {
    const accountBase = await accountBaseUrlFromServe()
    if (!accountBase) return
    await revokeRefreshFamily(accountBase, refreshToken)
    pushLog('[shell] refresh family revoked on account service\n')
  } catch (e) {
    pushLog(`[shell] WARN remote logout failed: ${String(e)}\n`)
  }
}

/** 读/建设备身份 (账号服务的登录上报用它填 devices 表)。 */
function resolveDeviceInfo(): { device_id: string; device_label: string } {
  const home = desktopHome()
  return resolveDeviceIdentity(home, `${osPlatform()} ${hostname()}`, {
    beforeCreate: requireDesktopWorkbench,
    acquireWriter: () => desktopDirectoryWriter(home),
    log: pushLog,
  })
}

// 拦截主窗口跳向外链：在系统浏览器打开，避免渲染层离开本机应用。
function installExternalNavigationGuard(win: BrowserWindow): void {
  const guard = (event: Electron.Event, url: string): void => {
    if (isExternalUrl(url)) {
      event.preventDefault()
      pushLog(`[shell] intercepted external navigation, opening in browser: ${url}\n`)
      shell.openExternal(url)
    }
  }
  win.webContents.on('will-navigate', guard)
  win.webContents.on('will-redirect', guard)
}

// ---------------------------------------------------------------------------
// 桌面登录交接 — 官网浏览器登录 + scholarseed:// 深链一次性 code 交换
// ---------------------------------------------------------------------------

/** 凭据采纳的单一实现：access 写窗口 session cookie（fetch 与 SSE 共用），refresh 交
 *  safeStorage 加密落盘供续期。应用内登录（veda:auth-token-set）与深链交接共用它 ——
 *  两处各写一份存储就会出现「一条登录线续不上期」的漂移。空 token = 登出语义。 */
async function adoptAuthTokens(
  win: BrowserWindow,
  token: string,
  refreshToken: string
): Promise<{ ok: boolean; error?: string }> {
  let stage: AdoptionStage = ADOPTION_STAGE.workbench
  try {
    requireDesktopWorkbench()
    stage = ADOPTION_STAGE.refreshRead
    const stored = token ? '' : loadRefreshToken(refreshNamespace)
    // 登出: 本地凭据先清干净再通知服务端吊销整族。反过来写的话, 账号服务不可达时
    // 用户点「退出登录」要干等十几秒 (两段 HTTP 超时), 期间进程被杀则本地凭据根本
    // 没清掉 —— 而整族吊销只需要上面已经读出的那个 refresh 值, 与清理顺序无关。
    stage = ADOPTION_STAGE.refreshWrite
    saveRefreshToken(token ? refreshToken : '', refreshNamespace, pushLog)
    stage = ADOPTION_STAGE.identity
    desktopReminders?.identityChanged()
    stage = ADOPTION_STAGE.cookie
    await setAuthCookie(win, token)
    stage = ADOPTION_STAGE.synchronize
    if (token) desktopReminders?.synchronize()
    if (stored) void revokeFamilyInBackground(stored)
    // 首页只在 renderer 验通本地会话并回执后关闭；写入凭据不等于登录成功。
    return { ok: true }
  } catch (e) {
    reportAdoptionFailure(logWindowLifecycle, stage, e)
    return { ok: false, error: String(e) }
  }
}

/** 采纳结果回报（proposal 73 §6.3）。

只有 renderer 验证本地会话通过后才回报 adopted。网页在 consumed 阶段继续等待；
回报失败不能推翻本地验证结果，网页等待超时后提示检查客户端。 */
async function reportHandoffOutcome(
  state: string,
  outcome: AdoptOutcome,
  token: string,
  isCurrent: () => boolean
): Promise<void> {
  await reportReceipt(state, outcome, token, isCurrent, {
    base: accountBaseUrlFromServe,
    request: fetch,
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    log: logWindowLifecycle,
  })
}

/** 终结型交接失败驱动的首页重新认领（proposal 73 §6.4）。

首页被关掉之后 failed 本来无处可见，用户只能对着一个没有任何错误的界面猜。可重试型
不弹 —— 那种情况成功页再点一次真能救回来，弹首页只会打断它。

复位 `landingResolved` 是必须的：它是单向布尔闸（采纳成功或显式跳过后置位），原本
没有复位入口，所以本进程内首页一旦关掉就再也不弹。 */
function reopenLandingForFailure(error?: string): void {
  if (headless) return
  landingResolved = false
  const win = aliveMainWindow()
  if (!win) return
  revealMainWindow('desktop handoff failed')
  win.webContents.send(LANDING_REOPEN_CHANNEL, { error: error || '' })
}

function publishDesktopAuth(snapshot: DesktopAuthSnapshot): void {
  sendToMainWindow('scholarseed:desktop-auth', snapshot)
  // 顺序要紧：先把快照（带错误码）送到渲染层，再让它开首页，否则首页开出来时还没有
  // 错误可显示。
  if (snapshot.phase === 'failed' && snapshot.terminal) reopenLandingForFailure(snapshot.error)
}

const desktopHandoff = new DesktopHandoff({
  onLoginStarted: () => updateInstallAbort?.abort(),
  log: logWindowLifecycle,
  accountBaseUrl: accountBaseUrlFromServe,
  deviceFields: resolveDeviceInfo,
  clientReleaseFields: (base) =>
    clientReleaseForLogin(
      resolveProductConfig(logWindowLifecycle),
      app.getVersion(),
      base,
      app.runningUnderARM64Translation
    ),
  adoptTokens: async (token, refreshToken) => {
    const win = mainWindow
    if (!win || win.isDestroyed()) {
      reportAdoptionFailure(logWindowLifecycle, ADOPTION_STAGE.window, {
        code: 'ERR_WINDOW_UNAVAILABLE',
      })
      return false
    }
    return (await adoptAuthTokens(win, token, refreshToken)).ok
  },
  publish: publishDesktopAuth,
  revealWindow: (reason) => revealMainWindow(reason),
  openExternal: loginNavigation((url) => shell.openExternal(url)),
  loopback: listenForLoginCallback,
  // 87515374：orphaned/失败相位落身份账（实例 id / app 路径 / home），下次同类反馈能直接
  // 判定「哪份副本、哪个 home 收到深链」。SCHOLARSEED_PROTOCOL 在闭包调用时才求值，
  // 不受其 const 声明位置（文件后部）的 TDZ 影响。
  identity: () => `instance=${HANDOFF_INSTANCE_ID} app=${app.getAppPath()} home=${desktopHome()}`,
  isDefaultProtocolHandler: () => app.isDefaultProtocolClient(SCHOLARSEED_PROTOCOL),
  // 本机协调腿（proposal 74）。宿主头在这里拼好整张表传进去，于是 handoff-local.ts
  // 不必认识头名、也就不必 import 带 electron 的 backend.ts —— 那条链要被 node --test
  // 直接加载，正是 handoff-url.ts 当初被拆出来的同一个理由。
  local: createHandoffCoordinator({
    log: pushLog,
    baseUrl: () => apiBase,
    instanceId: HANDOFF_INSTANCE_ID,
    hostHeaders: () => ({ [HOST_PROCESS_HEADER]: backendHostProcessKey() }),
  }),
  reportOutcome: reportHandoffOutcome,
})

/** 首页被关闭（跳过或登录采纳）后，本进程内不再重新认领。 */
function dismissLanding(): void {
  landingResolved = true
}

function dismissLandingForTaskRecovery(): void {
  if (landingResolved) return
  const handoff = desktopHandoff.current()
  if (handoff.phase !== 'failed' || !handoff.terminal) dismissLanding()
}

const workbenchHealth = new WorkbenchHealth()
let backgroundUpdateCheckDeferred = false

function desktopWorkbenchReady(): boolean {
  // Velopack has no health-commit gate. A same-version runtime restart must not
  // wait for a renderer receipt that was already sent for this document.
  return (
    process.platform !== WINDOWS_PLATFORM ||
    Boolean(
      backendManaged &&
      backend &&
      !backend.stopping &&
      !backend.error &&
      backend.proc &&
      backend.proc.exitCode === null &&
      backend.proc.signalCode === null
    )
  )
}

function workbenchObservation(event: Electron.IpcMainInvokeEvent) {
  const sender = event.sender
  const frame = event.senderFrame
  const currentBackend = backend
  const isCurrent = () =>
    !!frame &&
    isMainWindowSender(sender, frame) &&
    !sender.isLoadingMainFrame() &&
    backendManaged &&
    backend === currentBackend &&
    !!currentBackend &&
    !appQuitting &&
    !currentBackend.stopping &&
    !currentBackend.error &&
    !!currentBackend.proc &&
    currentBackend.proc.exitCode === null &&
    currentBackend.proc.signalCode === null &&
    !currentBackend.proc.killed
  return { currentBackend, isCurrent }
}

const DESKTOP_WORKBENCH_NOT_READY = 'ERR_WORKBENCH_NOT_READY'

function requireDesktopWorkbench(): void {
  if (!desktopWorkbenchReady()) {
    throw new Error(DESKTOP_WORKBENCH_NOT_READY)
  }
}

function recheckMacPreviewCandidate(candidate: LatestVersionMeta): MacRestartReadiness {
  let validated: boolean
  try {
    validated = updater.previewCandidateValidated(candidate, pushLog)
  } catch (error) {
    if (retryableSquirrelObservation(error)) return 'probe-unavailable'
    pushLog(
      `[update] preview recovery validation failed: ${JSON.stringify(redactDiagnosticError(error))}\n`
    )
    return 'invalid'
  }
  // Shared policy can change while it is read. Verify the native owner and revocation again.
  const validatedRevision = updater.previewPolicyRevision()
  const readiness = updater.macRestartReadiness(candidate)
  if (
    readiness === 'ready' &&
    (!validated || validatedRevision !== updater.previewPolicyRevision())
  )
    return 'ineligible'
  return readiness
}

/** Rechecking a delayed probe only restores readiness. Restart requires a fresh confirmation. */
async function checkMacRestartReadiness(
  candidate: LatestVersionMeta,
  status = updater.macRestartReadiness(candidate)
): Promise<void> {
  const snapshot = currentUpdateSnapshot()
  if (status === 'ready') {
    if (
      snapshot.errorFallback !== 'preparation_probe_unavailable' ||
      !snapshot.candidate ||
      !samePreviewArtifact(snapshot.candidate, candidate)
    )
      return
    status = recheckMacPreviewCandidate(candidate)
    if (status === 'ready') {
      updatePreparation.adopt(candidate)
      publishUpdateSnapshot({
        ...snapshot,
        phase: 'ready',
        percent: 100,
        error: undefined,
        errorOrigin: undefined,
        errorFallback: undefined,
      })
      return
    }
  }
  if (status === 'ineligible' && !macShutdownReady) {
    // A stale restart confirmation must not abort a different candidate already being prepared.
    const successor = updatePreparation.candidate
    if (
      snapshot.phase === 'ready' &&
      updatePreparation.running &&
      successor &&
      !samePreviewArtifact(successor, candidate)
    ) {
      publishUpdateSnapshot({
        phase: 'preparing',
        currentVersion: snapshot.currentVersion,
        candidate: successor,
      })
      return
    }
    await recoverUpdateConflict(candidate)
    return
  }
  const errorFallback = macRestartFailure(status, {
    committed: updater.macHandoffCommitted(),
    shutdown: macShutdownReady,
  })
  publishUpdateSnapshot({
    ...snapshot,
    phase: 'failed',
    candidate,
    percent: undefined,
    error: undefined,
    installStage: undefined,
    errorFallback,
    errorOrigin: macShutdownReady ? 'install' : 'preparation',
    readyOrigin: undefined,
    installation: undefined,
  })
  if (errorFallback === 'preparation_probe_unavailable') armBackgroundUpdateCheck()
}

async function finishMacUpdateHandoff(candidate: LatestVersionMeta): Promise<StartUpdateResult> {
  updateRestartRequested = true
  setUpdateInstallationInProgress(true)
  publishUpdateSnapshot({
    ...currentUpdateSnapshot(),
    phase: 'installing',
    installStage: 'handoff',
    installation: undefined,
    errorFallback: undefined,
  })
  try {
    await updater.quitMacUpdate(candidate, pushLog, () => {
      if (!macShutdownReady || backend !== null || desktopHandoff.isBusy())
        throw new Error('Workbench changed before Mac installation authorization')
    })
    return { ok: true, mode: 'auto' }
  } catch (error) {
    updateRestartRequested = false
    setUpdateInstallationInProgress(false)
    preferenceQuiescence.allowInteraction()
    const errorFallback = updater.macHandoffFailure(error, candidate)
    const retryable =
      errorFallback === 'install_disk_space' || errorFallback === 'activation_unavailable'
    pushLog(`[update] final installation authorization refused: ${String(error)}\n`)
    publishUpdateSnapshot({
      ...currentUpdateSnapshot(),
      phase: retryable ? 'ready' : 'failed',
      installStage: undefined,
      installation: undefined,
      errorOrigin: 'install',
      errorFallback,
    })
    return { ok: false, errorFallback }
  }
}

function deliverDesktopCallback(url: string): void {
  if (!aliveMainWindow() || !desktopWorkbenchReady()) {
    pendingProtocolUrl = url
    return
  }
  void desktopHandoff.handleCallback(url)
}

function registerIpcHandlers(developerToolsEnabled: boolean): void {
  if (ipcHandlersRegistered) return
  ipcHandlersRegistered = true
  ipcMain.handle(WORKBENCH_TOOL_CHANNEL.bind, (event, turn) =>
    event.senderFrame
      ? workbenchToolHost.bind(turn, {
          contents: event.sender,
          frame: event.senderFrame,
          generation: mainRendererNavigationEpoch,
        })
      : false
  )
  ipcMain.on(WORKBENCH_TOOL_CHANNEL.reply, (event, id, reply) => {
    if (event.senderFrame)
      workbenchToolHost.reply(id, reply, {
        contents: event.sender,
        frame: event.senderFrame,
        generation: mainRendererNavigationEpoch,
      })
  })
  const pluginRevisions = new Map<string, number>()
  const plugins = createPluginHost()
  const feedbackConfig = resolveProductConfig(pushLog)
  const feedbackSubmission = new FeedbackSubmissionService({
    baseUrl: feedbackConfig.feedbackBaseUrl,
    accountBaseUrl: resolveStartupAccountBase(pushLog),
    version: clientVersion(app.getVersion(), feedbackConfig.buildNumber),
    platform: process.platform,
    arch: process.arch,
    readToken: async () => {
      const window = aliveMainWindow()
      return window ? readAuthCookie(window) : ''
    },
    isCurrent: () => Boolean(aliveMainWindow()) && !appQuitting,
    sourceBaseline,
    hostDiagnostics: () => logBuffer.join(''),
    sandboxDiagnostics: () =>
      readFeedbackSandboxLog(join(desktopHome(), LOGS_DIRNAME, BACKEND_LOG_FILE)),
    updateDiagnostics: () =>
      readFeedbackUpdateLog(join(desktopHome(), LOGS_DIRNAME, updater.UPDATE_LOG_FILE)),
    fetch,
    collectBundle: async (request, token) => {
      await updater.syncMacUpdateDiagnostics(pushLog).catch(() => undefined)
      const hostDiagnostics = request.includeLogs
        ? redactedHostDiagnostics(logBuffer.join(''))
        : undefined
      return collectServeFeedbackBundle((signal) =>
        fetch(apiBase + FEEDBACK_BUNDLE_PATH, {
          method: 'POST',
          body: feedbackSubmissionForm(request, false, hostDiagnostics),
          redirect: 'error',
          signal,
          headers: token ? { authorization: `Bearer ${token}` } : {},
        })
      )
    },
  })
  ipcMain.handle(FEEDBACK_SUBMIT_CHANNEL, async (event, request: unknown) => {
    const window = aliveMainWindow()
    const frame = event.senderFrame
    if (!window || !frame || !isMainWindowSender(event.sender, frame))
      return { ok: false, code: 'invalid_sender' }
    let current = true
    const invalidate = () => {
      current = false
    }
    window.webContents.once('did-start-navigation', invalidate)
    try {
      const isCurrent = () => current && !appQuitting && isMainWindowSender(event.sender, frame)
      const submit = () => feedbackSubmission.submit(request, isCurrent)
      const result =
        feedbackSubmissionRequest(request) && request.interactionId && request.sessionId
          ? await submitConversationFeedback(
              request.sessionId,
              request.interactionId,
              async (path, body) => {
                const endpoint = new URL(apiBase)
                if (endpoint.protocol !== 'http:' || endpoint.hostname !== '127.0.0.1')
                  throw new Error('Conversation feedback requires the local desktop backend')
                return event.sender.session.fetch(`${apiBase}${path}`, {
                  method: 'POST',
                  redirect: 'error',
                  headers: {
                    [HOST_PROCESS_HEADER]: backendHostProcessKey(),
                    'content-type': 'application/json',
                  },
                  body: JSON.stringify(body),
                  signal: AbortSignal.timeout(FEEDBACK_LIMITS.collectionTimeoutMs),
                })
              },
              submit
            )
          : await submit()
      pushLog(
        `[feedback] transport=main status=${result.ok ? 'submitted' : result.code} ticket=${result.id ?? ''} diagnostics=${result.diagnostics ?? ''}\n`
      )
      return result
    } finally {
      if (!window.webContents.isDestroyed())
        window.webContents.removeListener('did-start-navigation', invalidate)
    }
  })
  registerBrowserIpc(ipcMain, {
    log: (line) => logWindowLifecycle(`${line}\n`),
    enabled: () => resolveProductConfig(pushLog).features.browser,
    advancedEnabled: () => resolveProductConfig(pushLog).features.browserAdvancedSettings,

    contents: () => mainWindow?.webContents ?? null,
    rendererOrigin: () => mainRendererOrigin,
    policy: () => browserPolicy,
    revokeDownloads: async () => {
      await drainRetiringBackendDownloads()
      await backend?.downloadTransport?.revoke()
    },
    host: () => browserHost,
    saveAutomationEnabled: async (enabled) => {
      await saveBrowserAutomationPreference(enabled)
    },
  })
  registerBrowserApprovalIpc(ipcMain, {
    enabled: (action) => {
      const features = resolveProductConfig(pushLog).features
      return (
        features.browser &&
        (features.browserAdvancedSettings ||
          (features.browserAgentNavigation && action === 'navigate'))
      )
    },

    contents: () => mainWindow?.webContents ?? null,
    rendererOrigin: () => mainRendererOrigin,
    rendererNavigationEpoch: () => mainRendererNavigationEpoch,
    backendBase: () => (backendManaged ? apiBase : null),
    browserTarget: (tabId) => browserHost?.agent.agentTarget(tabId) ?? null,
    browserNavigateTarget: (tabId) => {
      try {
        return browserHost?.agent.agentNavigationTarget(tabId) ?? null
      } catch {
        return null
      }
    },
    activeScope: (sessionId, turnId) =>
      backend?.agentTransport?.activeScope(sessionId, turnId) ?? null,
    readProof: (requestId, proofId) => {
      if (!browserGrants) throw new Error('browser_grant_unavailable')
      return browserGrants.readProof(requestId, proofId)
    },
    grantRead: (request) => {
      if (!browserGrants) throw new Error('browser_grant_unavailable')
      browserGrants.issueApproved({
        sessionId: request.sessionId,
        turnId: request.turnId,
        requestId: request.requestId,
        proofId: request.proofId,
        tabId: request.tabId,
        origin: request.origin,
        targetInstanceId: request.targetInstanceId,
        targetGeneration: request.targetGeneration,
        intent: request.intent,
        expiresAt: request.expiresAt,
      })
    },
    navigateProof: (requestId, proofId) => {
      if (!browserGrants) throw new Error('browser_grant_unavailable')
      return browserGrants.navigateProof(requestId, proofId)
    },
    grantNavigate: (request) => {
      if (
        !browserGrants ||
        request.action !== 'navigate' ||
        request.destinationUrl === undefined ||
        request.destinationOrigin === undefined ||
        request.sourceOrigin === undefined
      )
        throw new Error('browser_grant_unavailable')
      browserGrants.issueNavigateApproved({
        sessionId: request.sessionId,
        turnId: request.turnId,
        requestId: request.requestId,
        proofId: request.proofId,
        tabId: request.tabId,
        sourceInstanceId: request.targetInstanceId,
        sourceGeneration: request.targetGeneration,
        sourceOrigin: request.sourceOrigin,
        url: request.destinationUrl,
        destinationOrigin: request.destinationOrigin,
        intent: request.intent,
        expiresAt: request.expiresAt,
      })
    },
    actionProof: (requestId, proofId) => {
      if (!browserAgentController) throw new Error('browser_action_unavailable')
      return browserAgentController.actionProof(requestId, proofId)
    },
    grantAction: (request) => {
      if (!browserAgentController || !browserPolicy?.agentUseEnabled())
        throw new Error('browser_action_unavailable')
      browserAgentController.approveAction(request.requestId, request.proofId)
    },
    hostHeader: () => ({ [HOST_PROCESS_HEADER]: backendHostProcessKey() }),
    fetch: (url, init) => {
      const win = mainWindow
      if (!win || win.isDestroyed()) throw new Error('Browser approval window unavailable')
      return win.webContents.session.fetch(url, init)
    },
  })
  registerBrowserHistoryApprovalIpc(ipcMain, {
    enabled: () => {
      const features = resolveProductConfig(pushLog).features
      return features.browser && features.browserAdvancedSettings
    },

    contents: () => mainWindow?.webContents ?? null,
    rendererOrigin: () => mainRendererOrigin,
    rendererNavigationEpoch: () => mainRendererNavigationEpoch,
    backendBase: () => (backendManaged ? apiBase : null),
    activeScope: (sessionId, turnId) =>
      backend?.agentTransport?.activeScope(sessionId, turnId) ?? null,
    historyProof: (requestId, proofId) => {
      const authority = browserHost?.historyAgent
      if (!authority) throw new Error('browser_unavailable')
      return authority.proof(requestId, proofId)
    },
    grantHistory: (request, scope) => {
      const authority = browserHost?.historyAgent
      if (!authority) throw new Error('browser_unavailable')
      authority.grant({
        scope,
        requestId: request.requestId,
        proofId: request.proofId,
        queryDigest: request.queryDigest,
        historyRevision: request.historyRevision,
        expiresAt: request.expiresAt,
      })
    },
    hostHeader: () => ({ [HOST_PROCESS_HEADER]: backendHostProcessKey() }),
    fetch: (url, init) => {
      const win = mainWindow
      if (!win || win.isDestroyed()) throw new Error('Browser approval window unavailable')
      return win.webContents.session.fetch(url, init)
    },
  })
  ipcMain.handle(WINDOW_CLOSE_REQUEST_CHANNEL, (event) => {
    const win = aliveMainWindow()
    if (!win || !isMainWindowSender(event.sender)) return null
    return windowController.currentRequest(win)
  })
  ipcMain.handle(WINDOW_CLOSE_REPLY_CHANNEL, (event, reply: unknown) => {
    const win = aliveMainWindow()
    if (!win || !isMainWindowSender(event.sender)) return false
    return windowController.respond(win, reply)
  })
  ipcMain.handle(TRAY_CHANNEL.reply, (event, reply: unknown) => {
    const win = aliveMainWindow()
    if (!win || !isMainWindowSender(event.sender, event.senderFrame)) return false
    return windowController.respondTray(win, reply)
  })
  ipcMain.handle(LOGIN_WINDOW_CHANNEL, (event, visible: unknown) => {
    if (!isMainWindowSender(event.sender) || typeof visible !== 'boolean') return
    setLoginWindowVisible?.(visible)
  })
  ipcMain.handle(TASK_RECOVERY_CHANNEL.status, (event, sessionId: unknown) => {
    if (!isTaskRecoverySender(event) || (sessionId !== null && !isRecoverySessionId(sessionId)))
      return {
        status: TASK_RECOVERY_STATUS.home,
        skippedSessionId: null,
        needsManualAcknowledgement: false,
      }
    return taskRecovery().snapshot(sessionId)
  })
  ipcMain.handle(TASK_RECOVERY_CHANNEL.begin, (event, sessionId: unknown) => {
    if (!isTaskRecoverySender(event) || !isRecoverySessionId(sessionId)) return null
    return taskRecovery().begin(sessionId)
  })
  ipcMain.handle(TASK_RECOVERY_CHANNEL.finish, (event, token: unknown, outcome: unknown) => {
    if (!isTaskRecoverySender(event) || typeof token !== 'string') return false
    if (outcome !== TASK_RECOVERY_OUTCOME.restored && outcome !== TASK_RECOVERY_OUTCOME.skipped)
      return false
    return taskRecovery().finish(token, outcome)
  })
  ipcMain.handle(TASK_RECOVERY_CHANNEL.manualOpen, (event, sessionId: unknown) => {
    if (!isTaskRecoverySender(event) || !isRecoverySessionId(sessionId)) return false
    return taskRecovery().manualOpened(sessionId)
  })

  ipcMain.handle(UPDATE_HEALTH_CHANNEL, async (event) => {
    const { currentBackend, isCurrent } = workbenchObservation(event)
    if (!currentBackend || !isCurrent()) return false
    try {
      const confirmed = await workbenchHealth.confirm(
        currentBackend,
        isCurrent,
        async (stillCurrent) => {
          if (!stillCurrent()) throw new Error('Workbench changed during readiness confirmation')
          completeUpdateLaunch?.()
          completeUpdateLaunch = undefined
          if (updateStartupVerification === 'starting') {
            updateStartupVerification = 'verified'
            publishUpdateSnapshot(currentUpdateSnapshot())
          }
          pushLog('[update] workbench readiness confirmed by the main renderer\n')
        }
      )
      if (confirmed) {
        // Also runs after the updated application confirms readiness. Busy
        // domains remain untouched; startup provides the interrupted-pass retry.
        coordinationReclamation.run('ready')
        if (process.platform === 'darwin' && app.isPackaged) {
          const report = (error: unknown) =>
            pushLog(`[update] launch directory cleanup failed: ${String(error)}\n`)
          try {
            const removed = pruneUpdateLaunchDirectories(storageNative, coordinationRoot(), report)
            if (removed) pushLog(`[update] removed ${removed} idle launch directories\n`)
          } catch (error) {
            report(error)
            if (uncertainRelease(error)) throw error
          }
        }
        updater.startMacDeferredCleanup(pushLog)
        ensureFreshAuth()
        if (backgroundUpdateCheckDeferred) {
          backgroundUpdateCheckDeferred = false
          runBackgroundUpdateCheck()
        }
        if (pendingProtocolUrl) {
          const deferred = pendingProtocolUrl
          pendingProtocolUrl = null
          deliverDesktopCallback(deferred)
        }
      }
      return confirmed
    } catch (error) {
      pushLog(`[update] health confirmation unavailable: ${String(error)}\n`)
      if (uncertainRelease(error)) {
        // No readiness retry may resume IO after an indeterminate native close.
        // Drain only our own backend; held native capabilities live until exit.
        void finishApplicationShutdown().then(
          () => app.exit(1),
          () => app.exit(1)
        )
      }
      return false
    }
  })

  ipcMain.handle(STARTUP_RETRY_CHANNEL, async (event) => {
    if (
      !isMainWindowSender(event.sender, event.senderFrame) ||
      startupState.snapshot().phase !== STARTUP_PHASE.failed ||
      !startupState.snapshot().retryable ||
      !backendManaged ||
      appQuitting
    )
      return false
    if (backend) return false
    const pending = startManagedBackend(lastBackendPort)
    const generation = startupState.snapshot().generation
    const expectedBackend = backend
    const ready = await pending
    const win = aliveMainWindow()
    if (!ready || !win || !currentStartup(generation, expectedBackend, win)) return false
    try {
      await initializeWindowServices(
        win,
        process.env.ELECTRON_RENDERER_URL || rendererBase + ROOT_ROUTE,
        process.env.ELECTRON_RENDERER_URL,
        browserStorageWindowGeneration
      )
      if (!currentStartup(generation, expectedBackend, win)) return false
      startupState.complete(generation, apiBase)
      finalizeStartup('')
      return true
    } catch (error) {
      startupState.fail(generation, 'startupFailed', false)
      pushLog(`[shell] window service initialization failed: ${String(error)}\n`)
      return false
    }
  })
  ipcMain.on('scholarseed:boot', (e) => {
    const desktopConfig = updater.resolveDesktopConfig(pushLog)
    const productConfig = resolveProductConfig(pushLog)
    const preferences = loadRendererPreferences()
    if (isTaskRecoverySender(e)) {
      const recovery = taskRecovery()
      const sessionId = preferences.lastLocation?.sessionId ?? null
      if (recovery.skipsColdLanding(sessionId)) dismissLandingForTaskRecovery()
      recovery.prepare(sessionId, mainRendererNavigationEpoch)
    }
    e.returnValue = {
      apiBase,
      startup: startupState.snapshot(),
      remoteServeWorkspace,
      platform: process.platform,
      fullscreen: mainWindow?.isFullScreen() ?? false,
      systemVersion: formatSystemVersion(systemType(), process.getSystemVersion(), process.arch),
      shoot: isShoot,
      backlog: logBuffer.join(''),
      version: app.getVersion(),
      buildNumber: desktopConfig.buildNumber || STARTUP_BUILD_NUMBER,
      channel: desktopConfig.channel,
      developerToolsEnabled,
      browserEnabled: productConfig.features.browser,
      browserAgentNavigationEnabled: productConfig.features.browserAgentNavigation,
      browserAdvancedSettingsEnabled: productConfig.features.browserAdvancedSettings,
      feedbackRecorderEnabled: productConfig.features.feedbackRecorder,
      preferences,
    }
  })
  ipcMain.handle(FEEDBACK_DIAGNOSTICS_CHANNEL, async (event) => {
    if (!isMainWindowSender(event.sender, event.senderFrame)) return
    await updater.syncMacUpdateDiagnostics(pushLog)
  })
  ipcMain.handle(FEEDBACK_CAPTURE_CHANNEL, (event) => {
    const win = aliveMainWindow()
    if (!win || !isFeedbackCaptureSender(event.sender, event.senderFrame, win.webContents)) {
      return { ok: false, error: FEEDBACK_CAPTURE_ERROR.invalidSender }
    }
    const [width, height] = win.getContentSize()
    const layers = win.contentView.children
      .filter(
        (view): view is WebContentsView =>
          view instanceof WebContentsView && view.getVisible() && view.webContents !== event.sender
      )
      .map((view) => ({
        capturePage: () => view.webContents.capturePage(),
        bounds: view.getBounds(),
      }))
    return captureFeedbackScreenshot(event.sender, { viewport: { width, height }, layers })
  })
  ipcMain.handle(
    SUBSCRIPTION_CHANNEL,
    async (event, request: SubscriptionRequest): Promise<SubscriptionReply> => {
      if (!event.senderFrame || !isMainWindowSender(event.sender, event.senderFrame)) {
        throw new Error('Subscription login requires the main application window')
      }
      const endpoint = new URL(apiBase)
      const available =
        backendManaged && endpoint.protocol === 'http:' && endpoint.hostname === '127.0.0.1'
      if (request.action === 'available') return { available }
      if (!available) return { available: false, errorCode: 'local_service_required' }
      if (request.action !== 'login') throw new Error('Unsupported subscription action')
      requireDesktopWorkbench()
      const base = apiBase
      const loginSession = event.sender.session
      const path = subscriptionLoginPath(request.connectionId)
      const response = await loginSession.fetch(`${base}${path}`, {
        method: 'POST',
        redirect: 'error',
        headers: { [HOST_PROCESS_HEADER]: backendHostProcessKey() },
      })
      const payload = (await response.json()) as Record<string, unknown>
      if (!response.ok)
        return {
          available,
          errorCode: 'login_failed',
          error: payload.detail ? String(payload.detail) : undefined,
        }
      const cancel = async (): Promise<void> => {
        await loginSession.fetch(
          `${base}${path}/${encodeURIComponent(String(payload.transaction_id))}`,
          { method: 'DELETE', redirect: 'error' }
        )
      }
      if (event.sender.isDestroyed()) {
        await cancel()
        return { available, errorCode: 'window_closed' }
      }
      try {
        await shell.openExternal(subscriptionAuthorizationUrl(payload.authorization_url))
      } catch (error) {
        await cancel()
        return {
          available,
          errorCode: 'authorization_open_failed',
          error: error instanceof Error ? error.message : String(error),
        }
      }
      if (event.sender.isDestroyed()) {
        await cancel()
        return { available, errorCode: 'window_closed' }
      }
      return {
        available,
        login: {
          transaction_id: String(payload.transaction_id),
          state: String(payload.state),
          expires_at: Number(payload.expires_at),
          error: String(payload.error || ''),
        },
      }
    }
  )
  ipcMain.handle(
    SKILLS_CHANNEL,
    async (event, request: DeviceSkillRequest): Promise<DeviceSkillResponse> => {
      if (!isMainWindowSender(event.sender, event.senderFrame)) {
        throw new Error('Device skills require the main application window')
      }
      const endpoint = new URL(apiBase)
      if (endpoint.protocol !== 'http:' || endpoint.hostname !== '127.0.0.1') {
        throw new Error('Device skills require the local desktop backend')
      }
      if (request.operation === 'plugin-valid') {
        if (!plugins.valid(event.sender, request.lease)) return { status: 410, body: '{}' }
        const reference = plugins.reference(event.sender, request.lease)
        if (!reference) return { status: 200, body: '{}' }
        const status = await validatePluginBinding(event.sender.session, apiBase, reference, {
          [HOST_PROCESS_HEADER]: backendHostProcessKey(),
        })
        return {
          status: plugins.valid(event.sender, request.lease) ? status : 410,
          body: '{}',
        }
      }
      if (request.operation === 'plugin-release') {
        if (
          !Array.isArray(request.leases) ||
          request.leases.some((lease) => typeof lease !== 'string')
        )
          throw new Error('plugin_release_invalid')
        plugins.release(event.sender, request.leases)
        return { status: 200, body: '{}' }
      }
      const { path, init } = skillRequest(request)
      const pluginName = request.operation === 'plugin-preview-installed' ? request.name : null
      const revision = pluginName ? pluginRevisions.get(pluginName) : undefined
      const current = (): boolean => !pluginName || revision === pluginRevisions.get(pluginName)
      const headers = new Headers(init.headers)
      headers.set(HOST_PROCESS_HEADER, backendHostProcessKey())
      const response = await event.sender.session.fetch(`${apiBase}${path}`, {
        ...init,
        redirect: 'error',
        headers,
      })
      const body = await response.text()
      if (
        response.ok &&
        request.operation === 'plugin-delivery' &&
        request.action === 'directory'
      ) {
        const result = JSON.parse(body) as { directory: string }
        const error = await shell.openPath(result.directory)
        if (error) return { status: 422, body: JSON.stringify({ error }) }
      }
      if (response.ok && request.operation === 'plugin-call') {
        const result = JSON.parse(body) as { navigation?: unknown }
        if (result.navigation === 'skills' && !event.sender.isDestroyed())
          event.sender.send(PLUGIN_NAVIGATION_CHANNEL)
      }
      if (
        response.ok &&
        (request.operation === 'plugin-preview' ||
          request.operation === 'plugin-open' ||
          request.operation === 'plugin-preview-installed')
      ) {
        const mount = await plugins.open(
          event.sender,
          JSON.parse(body) as PluginSnapshot,
          request.operation !== 'plugin-open',
          current,
          request.operation === 'plugin-open' ? request.reference : undefined
        )
        return { status: response.status, body: JSON.stringify(mount) }
      }
      if (
        response.ok &&
        (request.operation === 'delete' || (request.operation === 'toggle' && !request.enabled))
      ) {
        pluginRevisions.set(request.name, (pluginRevisions.get(request.name) || 0) + 1)
      }
      return { status: response.status, body }
    }
  )
  ipcMain.handle(
    MCP_SETTINGS_CHANNEL,
    async (event, request: McpSettingsRequest): Promise<McpSettingsResponse> => {
      if (!isMainWindowSender(event.sender, event.senderFrame)) {
        throw new Error('MCP settings require the main application window')
      }
      const endpoint = new URL(apiBase)
      if (endpoint.protocol !== 'http:' || endpoint.hostname !== '127.0.0.1') {
        throw new Error('MCP settings require the local desktop backend')
      }
      const { path, init } = mcpSettingsRequest(request)
      const response = await event.sender.session.fetch(`${apiBase}${path}`, {
        ...init,
        redirect: 'error',
        headers: { [HOST_PROCESS_HEADER]: backendHostProcessKey() },
      })
      return { status: response.status, body: await response.text() }
    }
  )
  ipcMain.handle(
    TRANSLATION_CHANNEL,
    async (event, request: TranslationRequest): Promise<TranslationReply> => {
      if (!isMainWindowSender(event.sender, event.senderFrame))
        throw new Error('Translation requires the main application window')
      const endpoint = new URL(apiBase)
      if (endpoint.protocol !== 'http:' || endpoint.hostname !== '127.0.0.1')
        throw new Error('Translation requires the local desktop backend')
      const init = translationRequest(request)
      const headers = new Headers(init.headers)
      headers.set(HOST_PROCESS_HEADER, backendHostProcessKey())
      try {
        const response = await event.sender.session.fetch(`${apiBase}${TRANSLATION_PATH}`, {
          ...init,
          headers,
          redirect: 'error',
          signal: AbortSignal.timeout(TRANSLATION_TIMEOUT_MS),
        })
        return { status: response.status, body: await response.text() }
      } catch {
        return { status: 503, body: JSON.stringify({ detail: 'network' }) }
      }
    }
  )
  ipcMain.handle(PREFERENCE_SHUTDOWN_CHANNEL.request, (event) => {
    if (!event.senderFrame || !isMainWindowSender(event.sender, event.senderFrame))
      throw new Error('Invalid preference sender')
    return preferenceQuiescence.register()
  })
  ipcMain.handle(PREFERENCE_SHUTDOWN_CHANNEL.reply, (event, reply: unknown) => {
    if (!event.senderFrame || !isMainWindowSender(event.sender, event.senderFrame)) return false
    return preferenceQuiescence.accept(reply)
  })
  ipcMain.handle(
    PREFERENCES_SAVE_CHANNEL,
    async (event, preferences: unknown, metadata: unknown) => {
      if (!event.senderFrame || !isMainWindowSender(event.sender, event.senderFrame))
        throw new Error('Invalid preference sender')
      const submission = parsePreferenceSubmission(metadata)
      const diagnostics = new PreferenceDiagnostics(
        'main',
        logPreferenceDiagnostic,
        submission,
        submission ? preferenceQuiescence.acknowledged(submission.writerId) : 0
      )
      const result = await diagnostics.run('ipc-save', () =>
        preferenceQuiescence.save(submission, async () => {
          if (!event.senderFrame || !isMainWindowSender(event.sender, event.senderFrame))
            throw new Error('Invalid preference sender')
          if (remoteServeWorkspace) {
            if (appQuitting || startupState.snapshot().phase !== STARTUP_PHASE.ready) {
              throw new Error(DESKTOP_WORKBENCH_NOT_READY)
            }
            return commitRendererPreferences(preferences, diagnostics)
          }
          requireDesktopWorkbench()
          const before = loadRendererPreferences().autoDownloadUpdates
          const saved = await commitRendererPreferences(preferences, diagnostics)
          if (
            before !== saved.autoDownloadUpdates &&
            !previewPolicyChanging &&
            !updateInstallAbort &&
            !updateRestartRequested
          ) {
            if (!saved.autoDownloadUpdates) {
              const interrupted = updatePreparation.running
              if (interrupted) await updatePreparation.pause()
              if (
                previewPolicyChanging ||
                updatePreparation.running ||
                updateInstallAbort ||
                updateInstallationInProgress ||
                updateRestartRequested ||
                macMaintenanceUncertain
              )
                return saved
              const current = currentUpdateSnapshot()
              if (current.errorOrigin === 'install' || updateHandoffBlocked(current.errorFallback))
                return saved
              const recovery = recoverFailedWindowsPreparation(current)
              const retained =
                interrupted && current.phase !== 'failed' && preparationPolicy
                  ? retainedUpdateReady()
                  : null
              if (recovery) {
                await recovery
              } else if (retained) {
                updatePreparation.adopt(retained.meta)
                publishUpdateSnapshot({
                  phase: 'ready',
                  currentVersion: app.getVersion(),
                  candidate: retained.meta,
                  readyOrigin:
                    current.candidate && samePreviewArtifact(current.candidate, retained.meta)
                      ? current.readyOrigin
                      : undefined,
                })
              } else if (
                interrupted &&
                current.candidate &&
                ['downloading', 'verifying', 'preparing'].includes(current.phase)
              ) {
                publishUpdateSnapshot({
                  ...current,
                  phase: 'available',
                  installation: undefined,
                })
              }
            } else {
              runBackgroundUpdateCheck()
            }
            armBackgroundUpdateCheck()
          }
          return saved
        })
      )
      if (submission) diagnostics.acknowledge(submission.submittedRevision)
      diagnostics.completed('ipc-save')
      return submission
        ? { preferences: result, acknowledgedRevision: submission.submittedRevision }
        : result
    }
  )
  ipcMain.handle(PREFERENCES_RECONCILE_CHANNEL, async (event) => {
    const diagnostics = new PreferenceDiagnostics('main', logPreferenceDiagnostic)
    const result = await diagnostics.run('ipc-reconcile', async () => {
      if (!event.senderFrame || !isMainWindowSender(event.sender, event.senderFrame))
        throw new Error('Invalid preference sender')
      return reconcileRendererPreferences(diagnostics)
    })
    diagnostics.completed('ipc-reconcile')
    return result
  })
  ipcMain.handle('scholarseed:system-permissions', () => readSystemPermissions())
  ipcMain.handle('scholarseed:system-permission-open', (event, id: SystemPermissionTarget) => {
    if (!isMainWindowSender(event.sender, event.senderFrame)) return false
    return openSystemPermission(id)
  })
  ipcMain.handle(ATTENTION_READY_CHANNEL, (event) => {
    if (!isMainWindowSender(event.sender, event.senderFrame)) return false
    attentionRendererReady = true
    deliverAttentionActivation()
    return true
  })
  ipcMain.handle(NOTIFICATION_SYNC_CHANNEL, (event) => {
    if (!isMainWindowSender(event.sender, event.senderFrame))
      throw new Error('Invalid notification sender')
    desktopReminders?.synchronize()
  })
  ipcMain.handle('scholarseed:authorized-roots-sync', (_event, scope: unknown, roots: unknown) => {
    if (remoteServeWorkspace) return false
    // 档位校验走 authorization.ts 导出的集合：字面量在两处各写一遍时，新增
    // 档位会静默失效（类型通过、运行时被拒）。
    if (!isAuthorizationScope(scope)) return false
    if (!Array.isArray(roots) || !roots.every((root) => typeof root === 'string')) return false
    pathAuthorizer.replace(scope, roots)
    return true
  })
  ipcMain.handle('scholarseed:authorized-root-add', (_event, scope: unknown, root: unknown) => {
    if (remoteServeWorkspace) return false
    if (!isAuthorizationScope(scope)) return false
    if (typeof root !== 'string') return false
    return pathAuthorizer.add(scope, root)
  })
  ipcMain.handle('scholarseed:open-external', (_e, url: unknown) => {
    requireDesktopWorkbench()
    const externalUrl = externalWebUrl(url)
    return externalUrl ? shell.openExternal(externalUrl) : undefined
  })
  ipcMain.handle('scholarseed:open-path', async (_e, target: string) => {
    requireDesktopWorkbench()
    const canonical = pathAuthorizer.resolveAuthorized(String(target || ''))
    if (!canonical) return { ok: false, error: 'target is outside the authorized workspace roots' }
    const error = await shell.openPath(canonical)
    return error ? { ok: false, error } : { ok: true, path: canonical }
  })
  // 打开系统废纸篓 (proposal 47 §7 阶段四的恢复入口)。
  //
  // 为什么不做产品内的一键回迁: `shell.trashItem` 按设计不告诉调用方文件被放到了
  // 哪里, 想做「一键恢复」就必须换成我们自己的回收站目录 —— 那等于把保留策略、
  // 垃圾回收、磁盘占用一并接过来自己维护。系统废纸篓本身就有「放回原处」,
  // 产品这边给出原位置与入口即可。
  //
  // 目标路径由主进程算, 渲染层一个字符都不传: 因此这里不需要过 PathAuthorizer,
  // 也不存在「渲染层指使主进程打开任意目录」的口子。
  ipcMain.handle('scholarseed:open-trash', async () => {
    const target =
      process.platform === MACOS_PLATFORM
        ? join(homedir(), '.Trash')
        : join(homedir(), '.local', 'share', 'Trash', 'files')
    if (process.platform === WINDOWS_PLATFORM) {
      await shell.openExternal('shell:RecycleBinFolder')
      return { ok: true, path: 'shell:RecycleBinFolder' }
    }
    if (!existsSync(target)) return { ok: false, error: `trash folder not found: ${target}` }
    const error = await shell.openPath(target)
    return error ? { ok: false, error } : { ok: true, path: target }
  })

  ipcMain.handle('scholarseed:reveal-path', async (_e, target: string) => {
    const canonical = pathAuthorizer.resolveAuthorized(String(target || ''))
    if (!canonical) return { ok: false, error: 'target is outside the authorized workspace roots' }
    shell.showItemInFolder(canonical)
    return { ok: true, path: canonical }
  })

  // 「打开方式」: 问系统哪些应用能打开这个文件 (按真实路径, 走 NSWorkspace)。
  ipcMain.handle('scholarseed:apps-for-file', async (_e, target: string) => {
    const canonical = pathAuthorizer.resolveAuthorized(String(target || ''))
    if (!canonical) return []
    try {
      const candidates = await appsForFile(canonical)
      const apps = await Promise.all(
        candidates.map(async (application) => {
          if (application.icon) return application
          try {
            const icon = await app.getFileIcon(application.path, { size: 'small' })
            return { ...application, icon: icon.toDataURL() }
          } catch {
            return application
          }
        })
      )
      for (const application of apps) {
        try {
          allowedOpenWithApps.add(pathAuthorizerForApplication(application.path))
        } catch {
          // Ignore an application that disappeared between discovery and canonicalization.
        }
      }
      return apps
    } catch {
      return []
    }
  })
  // 用指定应用打开工作区内文件。
  ipcMain.handle('scholarseed:open-path-with', async (_e, target: string, appPath: string) => {
    requireDesktopWorkbench()
    const canonical = pathAuthorizer.resolveAuthorized(String(target || ''))
    if (!canonical) return { ok: false, error: 'target is outside the authorized workspace roots' }
    let canonicalApp = ''
    try {
      canonicalApp = pathAuthorizerForApplication(String(appPath || ''))
    } catch {
      return { ok: false, error: 'application is unavailable' }
    }
    if (!allowedOpenWithApps.has(canonicalApp))
      return { ok: false, error: 'application was not offered for this file' }
    return openPathWith(canonical, canonicalApp)
  })

  // native folder picker for "open / new workspace" (returns absolute path or null)
  ipcMain.handle('scholarseed:pick-dir', async () => {
    const win = aliveMainWindow()
    if (!win) return null
    const r = await dialog.showOpenDialog(win, {
      title: mainLocalization().getFixedT(null, 'native')('dialogs.workspace'),
      properties: ['openDirectory', 'createDirectory'],
    })
    return r.canceled || r.filePaths.length === 0 ? null : r.filePaths[0]
  })
  // 写系统剪贴板 (PRD「复制路径」)。
  //
  // 不用渲染层的 `navigator.clipboard.writeText`: 它要求 document 处于聚焦态,
  // 而桌面端用户很容易在点菜单/切窗口时失焦, 那时写入会直接被拒绝。
  // 主进程的 clipboard 不受聚焦限制, 是桌面端应该走的路径。
  ipcMain.handle(REMOTE_IMAGE_CHANNEL, (event, input: unknown) => {
    if (!event.senderFrame || !isMainWindowSender(event.sender, event.senderFrame)) {
      return { status: 'error', code: 'invalid_sender' } satisfies RemoteImageResult
    }
    return acquireRemoteImage(input)
  })
  ipcMain.handle('scholarseed:write-clipboard', async (_e, text: string) => {
    try {
      await clipboard.writeText(String(text ?? ''))
      return { ok: true }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  })
  ipcMain.handle(
    CLIPBOARD_WRITE_CONTENT_CHANNEL,
    async (event, payload: ClipboardContentPayload) => {
      if (!isMainWindowSender(event.sender, event.senderFrame)) {
        return { ok: false, error: FAILURE_CODES.clipboardForbidden }
      }
      const text = String(payload?.text ?? '')
      const html = String(payload?.html ?? '')
      const item = new ClipboardItem({
        'text/plain': new Blob([text], { type: 'text/plain' }),
        'text/html': new Blob([html], { type: 'text/html' }),
      })
      return writeClipboardContent(clipboard, item)
    }
  )
  ipcMain.handle(CLIPBOARD_PASTE_CHANNEL, (event) => {
    if (!isMainWindowSender(event.sender, event.senderFrame)) {
      return false
    }
    event.sender.paste()
    return true
  })
  ipcMain.handle(FEEDBACK_CLIPBOARD_IMAGE_CHANNEL, async (_e, bytes: Uint8Array) => {
    try {
      const image = nativeImage.createFromBuffer(Buffer.from(bytes))
      if (image.isEmpty()) return { ok: false, error: FEEDBACK_CLIPBOARD_IMAGE_ERROR.empty }
      const item = new ClipboardItem({
        [FEEDBACK_SCREENSHOT_MIME_TYPE]: new Blob([bytes], { type: FEEDBACK_SCREENSHOT_MIME_TYPE }),
      })
      return await writeFeedbackClipboardImage(clipboard, item)
    } catch {
      return { ok: false, error: FEEDBACK_CLIPBOARD_IMAGE_ERROR.failed }
    }
  })

  // 资料导入用的多选文件/文件夹选择器。资料库使用统一入口，
  // 项目设置和文献库仍可通过 target 限定为目录或文件。
  // 返回绝对路径数组; 用户取消返回空数组。
  ipcMain.handle(IMPORT_PICKER_CHANNEL, async (event, target: unknown, preview: unknown) => {
    const win = aliveMainWindow()
    if (
      !win ||
      !isMainWindowSender(event.sender, event.senderFrame) ||
      (preview !== undefined && preview !== IMPORT_PICKER_PREVIEW) ||
      !isImportPickerTarget(target) ||
      !supportsImportPickerTarget(process.platform, target)
    )
      return []
    const r = await dialog.showOpenDialog(win, {
      ...IMPORT_PICKER_DIALOGS[target].options,
      title: mainLocalization().getFixedT(null, 'native')(IMPORT_PICKER_DIALOGS[target].titleKey),
    })
    if (r.canceled || !isMainWindowSender(event.sender, event.senderFrame)) return []
    if (preview !== IMPORT_PICKER_PREVIEW) return r.filePaths
    const selected = await Promise.all(
      r.filePaths.map(async (path) => {
        try {
          return { path, imagePreview: await readSelectedImage(path) }
        } catch (error) {
          const imagePreview: OfficeImageResult = {
            status: 'error',
            ...(error instanceof OfficeImageError
              ? error.failure
              : { code: 'read_failed' as const }),
          }
          return { path, imagePreview }
        }
      })
    )
    return isMainWindowSender(event.sender, event.senderFrame) ? selected : []
  })

  // 令牌换路径 + 移入废纸篓（proposal 47 §6.6）。
  //
  // 渲染层只拿到一次性令牌，绝对路径从不经过它；兑换只有主进程能做（密钥随后端
  // 启动生成、只在主进程内），兑换回的路径再过一次 PathAuthorizer——两层都在。
  ipcMain.handle('scholarseed:trash-token', async (_e, token: unknown) => {
    requireDesktopWorkbench()
    const value = String(token || '')
    if (!value) return { ok: false, error: 'missing trash token' }
    const win = mainWindow
    if (!win || win.isDestroyed()) return { ok: false, error: 'window unavailable' }
    let absolute = ''
    try {
      // Redemption needs both the account cookie and the host-only capability.
      // Node fetch has no access to the authenticated Chromium session.
      const response = await win.webContents.session.fetch(
        `${apiBase}/api/content/trash-token/redeem`,
        {
          method: 'POST',
          credentials: 'include',
          redirect: 'error',
          headers: {
            'Content-Type': 'application/json',
            [HOST_PROCESS_HEADER]: backendHostProcessKey(),
          },
          body: JSON.stringify({ token: value }),
        }
      )
      const payload = (await response.json().catch(() => null)) as {
        absolute?: string
        detail?: string
      } | null
      if (!response.ok || !payload?.absolute) {
        return { ok: false, error: payload?.detail ?? `http_${response.status}` }
      }
      absolute = payload.absolute
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
    const canonical = pathAuthorizer.resolveAuthorized(absolute)
    if (!canonical) return { ok: false, error: 'target is outside the authorized roots' }
    try {
      await shell.trashItem(canonical)
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
    try {
      // Completion is part of the authenticated product request, so it must use the
      // same Chromium session as redemption. Node's global fetch has no account cookie.
      const completed = await waitForTrashCompletion(async () => {
        const response = await win.webContents.session.fetch(
          `${apiBase}/api/content/trash-token/complete`,
          {
            method: 'POST',
            credentials: 'include',
            redirect: 'error',
            headers: {
              'Content-Type': 'application/json',
              [HOST_PROCESS_HEADER]: backendHostProcessKey(),
            },
            body: JSON.stringify({ token: value }),
          }
        )
        if (response.ok) return { ok: true }
        const payload = (await response.json().catch(() => null)) as { detail?: string } | null
        const error = payload?.detail ?? `trash_receipt_http_${response.status}`
        return {
          ok: false,
          retryable: error === TRASH_NOT_COMPLETED_ERROR,
          error,
        }
      })
      if (!completed.ok) return { ok: false, path: canonical, error: completed.error }
      return { ok: true, path: canonical }
    } catch (e) {
      return {
        ok: true,
        path: canonical,
        error: e instanceof Error ? e.message : String(e),
      }
    }
  })

  ipcMain.handle('scholarseed:pick-executable', async () => {
    const win = aliveMainWindow()
    if (!win) return null
    const r = await dialog.showOpenDialog(win, {
      title: mainLocalization().getFixedT(null, 'native')('dialogs.codex'),
      properties: ['openFile'],
    })
    return r.canceled || r.filePaths.length === 0 ? null : r.filePaths[0]
  })

  ipcMain.handle('scholarseed:save-copy', async (event, payload: unknown) => {
    if (!isMainWindowSender(event.sender, event.senderFrame))
      return { ok: false, error: SAVE_COPY_SENDER_ERROR }
    requireDesktopWorkbench()
    const win = aliveMainWindow()
    if (!win) return { ok: false, error: 'window unavailable' }
    const pick = async (suggestedName: string): Promise<string | null> => {
      if (win.isDestroyed() || win.webContents.isDestroyed()) return null
      const selection = await dialog.showSaveDialog(win, {
        title: mainLocalization().getFixedT(null, 'native')('dialogs.saveCopy'),
        defaultPath: suggestedName,
      })
      return selection.canceled ? null : selection.filePath || null
    }
    if (payload && typeof payload === 'object' && 'sourcePath' in payload)
      return savePathCopy(payload, pick, (path) => pathAuthorizer.resolveAuthorized(path))
    return saveFileCopy(payload, pick, (path, bytes) => writeFile(path, bytes))
  })

  // 账号服务线的凭据转交: renderer 直连账号服务拿到双 token 后交给主进程 —— access 写
  // cookie, refresh 走 safeStorage 加密落盘 (续期循环用)。空 token = 登出。get 供 renderer
  // 重启后取回 bearer 去请求账号服务自己的受保护端点 (账号页) —— cookie 是 httpOnly,
  // 渲染层读不到。
  ipcMain.handle('veda:auth-token-set', async (_e, token: string, refreshToken?: string) => {
    const win = mainWindow
    if (!win || win.isDestroyed()) return { ok: false, error: 'window unavailable' }
    desktopHandoff.cancel()
    return adoptAuthTokens(win, String(token || ''), String(refreshToken || ''))
  })
  ipcMain.handle('veda:auth-token-get', async () => {
    const win = mainWindow
    if (!win || win.isDestroyed()) return ''
    try {
      return await readAuthCookie(win)
    } catch {
      return ''
    }
  })
  ipcMain.handle('veda:device-info', () => resolveDeviceInfo())

  // ── 桌面登录交接（官网浏览器登录 + 深链回跳）──
  ipcMain.handle('scholarseed:desktop-login-start', (_event, language: unknown) => {
    requireDesktopWorkbench()
    return desktopHandoff.start(language === 'en' ? 'en' : 'zh')
  })
  ipcMain.handle('scholarseed:desktop-login-cancel', () => {
    desktopHandoff.cancel()
    return { ok: true }
  })
  // 渲染层挂载时 claim 当前快照：深链早于渲染层到达时相位不丢。
  ipcMain.handle('scholarseed:desktop-auth-state', () => desktopHandoff.current())
  // 登录等待态要不要提示提权风险，由渲染层按这个只读事实决定（87498884）。
  ipcMain.handle('scholarseed:desktop-environment', () => ({
    elevated: processIntegrityLevel() === 'high',
  }))
  ipcMain.handle(
    'scholarseed:desktop-auth-adopted-ack',
    (event, id: unknown, confirmed: unknown) => {
      if (
        !event.senderFrame ||
        !isMainWindowSender(event.sender, event.senderFrame) ||
        typeof id !== 'number' ||
        !Number.isSafeInteger(id) ||
        typeof confirmed !== 'boolean'
      )
        return { ok: false }
      const ok = desktopHandoff.resetAfterAdopted(id, confirmed)
      if (ok && confirmed) landingResolved = true
      return { ok }
    }
  )

  // 首页关闭（跳过 / 登录采纳）由渲染层回报，本进程内不再重新认领。
  ipcMain.handle('scholarseed:landing-dismiss', () => {
    dismissLanding()
    return { ok: true }
  })
  // 首页认领：未 dismissed 前每次挂载都可认领；会话中登出不触发挂载，故不弹。
  ipcMain.handle('scholarseed:landing-claim', () => !headless && !landingResolved)

  // Version update: the main process owns one authoritative snapshot. Renderer
  // surfaces subscribe to the same state instead of reconstructing it locally.
  ipcMain.handle(PREVIEW_UPDATE_IPC.get, (event) => {
    requirePreviewSender(event)
    return updater.getPreviewUpdatePolicy(pushLog)
  })
  ipcMain.handle(PREVIEW_UPDATE_IPC.lines, async (event) => {
    requirePreviewSender(event)
    requirePreviewPolicyChange()
    return updater.listPreviewUpdateLines(pushLog)
  })
  ipcMain.handle(PREVIEW_UPDATE_IPC.scope, async (event, scope: unknown) => {
    requirePreviewSender(event)
    return changePreviewPolicy({ scope: previewScope(scope) })
  })
  ipcMain.handle(PREVIEW_UPDATE_IPC.select, async (event, id: unknown) => {
    requirePreviewSender(event)
    return changePreviewPolicy({ targetId: id })
  })
  ipcMain.handle(PREVIEW_UPDATE_IPC.cancel, async (event) => {
    requirePreviewSender(event)
    return changePreviewPolicy({ cancel: true })
  })
  ipcMain.handle('scholarseed:update-state-get', () => currentUpdateSnapshot())
  ipcMain.handle('scholarseed:update-diagnose', async () => updater.diagnoseUpdate(pushLog))
  // proposal 112：数据位置运行期只读概览；mac 首启一次性「高级」经 commit-data-home 写指针。
  ipcMain.handle('scholarseed:storage-config', () => {
    const storageStartup = desktopStorage()
    return {
      home: desktopHome(),
      runtimeStore: runtimeStoreRoot(),
      configured: storageStartup.configured,
      canChangeDataHome: process.platform !== 'win32',
      firstLaunchEligible: canCommitDataHome(storageNative),
    }
  })
  ipcMain.handle('scholarseed:commit-data-home', (_event, parent: unknown) => {
    requireDesktopWorkbench()
    return commitDataHome(typeof parent === 'string' ? parent : '', process.platform, storageNative)
  })
  ipcMain.handle('scholarseed:update-check', async () => {
    if (previewPolicyChanging || updateInstallAbort || updateRestartRequested)
      return currentUpdateSnapshot()
    if (!desktopWorkbenchReady()) {
      backgroundUpdateCheckDeferred = true
      return currentUpdateSnapshot()
    }
    if (updater.updateLaneUnsupported(pushLog) || !updater.archType()) {
      return publishUpdateSnapshot({
        phase: 'unsupported',
        currentVersion: app.getVersion(),
        reason: updater.archType() ? LOCAL_LANE_UPDATE_REASON : UNSUPPORTED_UPDATE_ARCH,
      })
    }
    let checking: UpdateSnapshot | undefined
    if (
      !currentUpdateSnapshot().candidate &&
      !updateHandoffBlocked(currentUpdateSnapshot().errorFallback)
    )
      checking = publishUpdateSnapshot({
        ...currentUpdateSnapshot(),
        phase: 'checking',
        error: undefined,
        errorFallback: undefined,
        errorOrigin: undefined,
        percent: undefined,
        installStage: undefined,
        installation: undefined,
      })
    const checkRevision = updateChecks.currentRevision
    let policyRevision: number | undefined
    try {
      if (updater.previewUpdatesEnabled(pushLog))
        policyRevision = updater.refreshPreviewPolicyRevision(pushLog)
      const result = await updateChecks.run()
      return publishUpdateCheckResult(result)
    } catch (error) {
      const current = currentUpdateSnapshot()
      if (
        previewPolicyChanging ||
        updateInstallAbort ||
        updateRestartRequested ||
        current.errorOrigin === 'install' ||
        updateHandoffBlocked(current.errorFallback)
      )
        return current
      const candidateChanged = error instanceof updater.ActivationCandidateChanged
      if (
        checkRevision !== updateChecks.currentRevision ||
        (policyRevision !== undefined && policyRevision !== updater.previewPolicyRevision()) ||
        (candidateChanged && error.evidence?.policyChanged)
      ) {
        if (checking && current === checking)
          return publishUpdateSnapshot({ phase: 'idle', currentVersion: app.getVersion() })
        return current
      }
      if (
        process.platform === WINDOWS_PLATFORM &&
        !windowsPrepared &&
        current.phase === 'failed' &&
        current.candidate &&
        ((candidateChanged &&
          current.errorOrigin === 'download' &&
          updatePreparation.isRetryableDownload(current.candidate)) ||
          updatePreparation.isInvalidPackage(current.candidate))
      )
        return publishUpdateSnapshot({ ...current, checkedAt: Date.now() })
      return publishUpdateSnapshot({
        ...current,
        phase: current.candidate ? current.phase : 'failed',
        currentVersion: app.getVersion(),
        checkedAt: Date.now(),
        error: candidateChanged ? undefined : String(error),
        errorFallback: candidateChanged ? 'activation_candidate_changed' : undefined,
        errorOrigin: 'check',
      })
    }
  })
  // Surface refresh and periodic checks share latest-candidate preparation.
  ipcMain.handle('scholarseed:update-refresh', (): void => {
    runBackgroundUpdateCheck()
  })
  // Start or continue preparation. The updater reuses staged data when it is still valid.
  ipcMain.handle(
    'scholarseed:update-start',
    async (_e, id: string, sha512?: unknown): Promise<StartUpdateResult> => {
      requireDesktopWorkbench()
      const snapshot = currentUpdateSnapshot()
      const source = snapshot.candidate
      const verifySource =
        !!source &&
        process.platform === MACOS_PLATFORM &&
        updater.macHandoffCommitted() &&
        updater.macSourceVerificationPending(source)
      const requestedCandidate =
        !verifySource && snapshot.latestCandidate?.id === id ? snapshot.latestCandidate : source
      if (
        (snapshot.phase === 'awaiting-user' || sha512 !== undefined) &&
        (typeof sha512 !== 'string' ||
          !sameUpdateArtifactIdentity(requestedCandidate, { id, sha512 }))
      )
        return { ok: false, errorFallback: 'activation_candidate_changed' }
      if (
        previewPolicyChanging ||
        updateHandoffBlocked(snapshot.errorFallback) ||
        !requestedCandidate ||
        requestedCandidate.id !== id ||
        !['available', 'awaiting-user', 'failed', 'ready'].includes(snapshot.phase) ||
        (snapshot.phase === 'ready' && requestedCandidate.id === snapshot.candidate?.id) ||
        (snapshot.phase === 'ready' &&
          process.platform === MACOS_PLATFORM &&
          !updater.canPrepareMacSuccessor()) ||
        updateInstallAbort ||
        updateInstallationInProgress ||
        updateRestartRequested
      ) {
        if (
          process.platform === MACOS_PLATFORM &&
          requestedCandidate &&
          requestedCandidate.id === id
        ) {
          const deferred =
            !previewPolicyChanging &&
            !macMaintenanceUncertain &&
            (updateRestartRequested ||
              updateInstallationInProgress ||
              snapshot.errorFallback === 'activation_pending' ||
              (snapshot.phase === 'ready' &&
                requestedCandidate !== source &&
                updater.macHandoffCommitted())) &&
            updatePreparation.deferManual(requestedCandidate)
          updater.recordRecoveryObservation(pushLog, {
            phase: 'recovery',
            event: 'start-deferred',
            result: deferred ? 'pending' : 'refused',
            updateId: requestedCandidate.id,
            previousBuild: source?.build_number,
            requestedBuild: requestedCandidate.build_number,
            stage: snapshot.phase,
            reason:
              snapshot.errorFallback ??
              (updateRestartRequested ? 'restart-requested' : 'candidate-not-active'),
          })
          if (deferred) return { ok: false, deferred: true }
        }
        return { ok: false, error: 'update candidate is no longer active' }
      }
      if (requestedCandidate === source) {
        const recovery = recoverFailedWindowsPreparation(snapshot)
        if (recovery) return recovery
      }
      const accepted = verifySource
        ? updatePreparation.resumeSource(requestedCandidate, 'manual')
        : updatePreparation.request(requestedCandidate)
      if (!accepted) return { ok: false }
      await updatePreparation.settled()
      const prepared = currentUpdateSnapshot()
      const result: StartUpdateResult = {
        ok:
          prepared.phase === 'ready' &&
          !!prepared.candidate &&
          samePreviewArtifact(prepared.candidate, requestedCandidate),
      }
      if (!result.ok && snapshot.phase === 'ready' && process.platform === MACOS_PLATFORM) {
        result.errorFallback = updatePreparation.isArchiveLimited(requestedCandidate)
          ? 'install_archive_limit'
          : (prepared.errorFallback ?? 'preparation_failed')
      }
      return result
    }
  )

  // 安装并重启：只在「已就绪」可发起。换掉正在运行的客户端必然中断用户手头的活，所以
  // 这一步等用户自己挑时间，不由下载完成自动触发。
  ipcMain.handle(
    'scholarseed:update-install',
    async (
      _event,
      confirmedId: string,
      followNativePromotion: boolean,
      confirmedSha512: string
    ): Promise<StartUpdateResult> => {
      requireDesktopWorkbench()
      const snapshot = currentUpdateSnapshot()
      if (
        previewPolicyChanging ||
        snapshot.phase !== 'ready' ||
        updateHandoffBlocked(snapshot.errorFallback) ||
        updateInstallAbort ||
        updateRestartRequested
      ) {
        return { ok: false, error: updater.NO_STAGED_UPDATE }
      }
      const candidate = snapshot.candidate
      if (!candidate) return { ok: false, error: updater.NO_STAGED_UPDATE }
      const expected = { id: candidate.id, sha512: candidate.sha512 }
      const confirmed = { id: confirmedId, sha512: confirmedSha512 }
      // Only an explicit latest-ready confirmation can follow a native promotion
      // between the renderer's final read and this synchronous restart claim.
      if (
        typeof confirmedId !== 'string' ||
        typeof confirmedSha512 !== 'string' ||
        (!sameUpdateArtifactIdentity(confirmed, expected) &&
          !(
            followNativePromotion === true &&
            process.platform === MACOS_PLATFORM &&
            sameUpdateArtifactIdentity(confirmed, snapshot.readyOrigin)
          ))
      )
        return { ok: false, error: updater.NO_STAGED_UPDATE }
      if (process.platform === WINDOWS_PLATFORM) {
        const receipt = windowsPrepared
        if (!receipt || !samePreviewArtifact(receipt.candidate, candidate))
          return { ok: false, error: updater.NO_STAGED_UPDATE }
        try {
          // A peer can withdraw this package while the user's confirmation is open.
          if (!updater.updateCandidateEligible(candidate, pushLog)) {
            await reconcileWindowsPreparation(null, () => windowsPrepared === receipt)
            return { ok: false, errorFallback: 'activation_candidate_changed' }
          }
        } catch (error) {
          pushLog(
            `[update] Windows installation eligibility unavailable: ${JSON.stringify(redactDiagnosticError(error))}\n`
          )
          return {
            ok: false,
            errorFallback:
              currentUpdateSnapshot().errorFallback === 'activation_recovery_required'
                ? 'activation_recovery_required'
                : 'activation_unavailable',
          }
        }
      }
      if (process.platform === MACOS_PLATFORM) {
        const status = macShutdownReady
          ? updater.macRestartReadiness(candidate)
          : recheckMacPreviewCandidate(candidate)
        if (status !== 'ready') {
          await checkMacRestartReadiness(candidate, status)
          return { ok: false, error: updater.NO_STAGED_UPDATE }
        }
      }
      if (process.platform === MACOS_PLATFORM && macShutdownReady && updater.macHandoffReady())
        return finishMacUpdateHandoff(candidate)
      let claimReadiness: MacRestartReadiness | undefined
      const liveReceipt =
        process.platform === MACOS_PLATFORM
          ? () => {
              claimReadiness = recheckMacPreviewCandidate(candidate)
              return claimReadiness === 'ready'
            }
          : undefined
      if (!updatePreparation.claim(candidate, liveReceipt)) {
        if (claimReadiness && claimReadiness !== 'ready')
          await checkMacRestartReadiness(candidate, claimReadiness)
        return { ok: false, error: updater.NO_STAGED_UPDATE }
      }
      if (process.platform === WINDOWS_PLATFORM) return installWindowsPreparedUpdate()
      const controller = new AbortController()
      updateInstallAbort = controller
      publishUpdateSnapshot({ ...currentUpdateSnapshot(), phase: 'installing' })
      let result: StartUpdateResult
      const maintenanceBackend = backend
      let maintenance: ReturnType<typeof backendUpdateControl> | null = null
      let maintenanceGeneration: string | null = null
      let maintenanceFailure: BackendMaintenanceRejected['reason']
      let preferencesRequested = false
      const resumeMaintenance = async (): Promise<void> => {
        if (!maintenance || !maintenanceGeneration) return
        try {
          await maintenance.resume(maintenanceGeneration)
          maintenanceGeneration = null
          macUpdateMaintenanceActive = false
        } catch (error) {
          macMaintenanceUncertain = true
          throw error
        }
      }
      try {
        if (process.platform === MACOS_PLATFORM)
          maintenance = backendUpdateControl(maintenanceBackend)
        const authorize = async (candidate: LatestVersionMeta): Promise<() => void> => {
          if (!sameUpdateArtifactIdentity(candidate, expected))
            throw new Error('prepared update identity changed')
          controller.signal.throwIfAborted()
          if (desktopHandoff.isBusy()) controller.abort()
          controller.signal.throwIfAborted()
          const guard = await retryUpdate(
            () => updater.authorizeActivation(candidate, pushLog, controller.signal),
            controller.signal
          )
          return () => {
            controller.signal.throwIfAborted()
            if (desktopHandoff.isBusy()) controller.abort()
            controller.signal.throwIfAborted()
            if (
              maintenance &&
              (backend !== maintenanceBackend ||
                !backend ||
                backend.stopping ||
                backend.proc?.exitCode !== null ||
                backend.proc?.signalCode !== null)
            )
              throw new Error('Backend changed during update maintenance')
            guard()
          }
        }
        macInstallCommit = updater.installStagedUpdate(
          publishUpdateProgress,
          pushLog,
          controller.signal,
          authorize,
          async (candidate) => {
            if (!updater.macHandoffReady()) throw new Error('Native update is not ready')
            controller.signal.throwIfAborted()
            if (backend !== maintenanceBackend || desktopHandoff.isBusy())
              throw new Error('Workbench changed before quiescence')
            if (maintenance && !maintenanceGeneration) {
              preferencesRequested = true
              await preferenceQuiescence.prepare(undefined, 'maintenance')
              controller.signal.throwIfAborted()
              macMaintenanceUncertain = true
              macUpdateMaintenanceActive = true
              clearBackendRestart()
              try {
                maintenanceGeneration = await maintenance.prepareUpdate()
                macMaintenanceUncertain = false
              } catch (error) {
                if (error instanceof BackendMaintenanceRejected) {
                  macMaintenanceUncertain = false
                  macUpdateMaintenanceActive = false
                  maintenanceFailure = error.reason
                  if (maintenanceFailure) {
                    updater.logUpdateEvent(pushLog, {
                      phase: 'macos-install',
                      event: 'prepare-update-rejected',
                      result: 'failed',
                      errorCode: maintenanceFailure,
                    })
                  }
                }
                throw error
              }
            }
            return persistUpdateLaunch(
              storageNative,
              coordinationRoot(),
              {
                uid: userInfo().uid,
                application: applicationBundle(app.getPath('exe')),
                bundleId: resolveProductConfig(pushLog).bundleId,
                build: resolveProductConfig(pushLog).buildNumber,
              },
              desktopStorage(),
              candidate.build_number,
              candidate.id
            )
          }
        )
        result = await macInstallCommit
      } catch (error) {
        result = controller.signal.aborted
          ? { ok: false, cancelled: true }
          : { ok: false, error: String(error) }
      } finally {
        macInstallCommit = null
        updateInstallAbort = null
      }
      // A pinned, downloaded request has not submitted installation, even if its helper is offline.
      // Only a positive proof permits a rejected owner to be replaced.
      const resumeStatus = () => {
        if (!updater.macHandoffCommitted()) return 'released'
        if (!updater.macHandoffReady()) return 'invalid'
        return result.errorFallback === 'activation_candidate_changed'
          ? updater.macRestartReadiness(candidate)
          : 'ready'
      }
      let resume = result.ok && result.mode === 'auto' ? undefined : resumeStatus()
      if (resume && resume !== 'invalid') {
        try {
          await resumeMaintenance()
        } catch (error) {
          result = { ok: false, error: String(error) }
        }
        resume = resumeStatus()
        if (resume !== 'invalid' && !macMaintenanceUncertain) {
          if (preferencesRequested) preferenceQuiescence.resume()
          updatePreparation.release()
        }
      }
      if (resume === 'invalid' || macMaintenanceUncertain) {
        setUpdateInstallationInProgress(false)
        publishUpdateSnapshot({
          ...currentUpdateSnapshot(),
          phase: 'failed',
          installation: undefined,
          installStage: undefined,
          errorFallback: 'activation_recovery_required',
          errorOrigin: 'install',
        })
        return { ok: false, errorFallback: 'activation_recovery_required' }
      }
      if (result.errorFallback === 'activation_candidate_changed') {
        setUpdateInstallationInProgress(false)
        if (resume === 'probe-unavailable') await checkMacRestartReadiness(candidate, resume)
        else await recoverUpdateConflict(resume === 'released' ? undefined : candidate)
        return result
      }
      if (result.errorFallback === 'activation_recovery_required') {
        setUpdateInstallationInProgress(false)
        publishUpdateSnapshot({
          phase: 'failed',
          currentVersion: app.getVersion(),
          errorFallback: result.errorFallback,
          errorOrigin: 'install',
        })
        return result
      }
      if (!result.ok && !result.cancelled && maintenanceFailure)
        result = { ok: false, errorFallback: maintenanceFailure }
      if (result.ok && result.mode === 'auto') {
        updateRestartRequested = true
        // Keep the durable handoff until a subsequent process observes the installed build.
        publishUpdateSnapshot({
          ...currentUpdateSnapshot(),
          phase: 'installing',
          percent: undefined,
          installStage: 'handoff',
        })
        if (process.platform === MACOS_PLATFORM) {
          try {
            // Finish product shutdown before committing the selected ShipIt request.
            await preferenceQuiescence.prepare()
            requireCleanBackendStop(await finishApplicationShutdown())
            macShutdownReady = true
            return await finishMacUpdateHandoff(candidate)
          } catch (error) {
            // Keep the saved receipt fenced while exposing the failure/recovery UI.
            updateRestartRequested = false
            setUpdateInstallationInProgress(false)
            preferenceQuiescence.allowInteraction()
            updater.logUpdateEvent(pushLog, {
              phase: 'macos-install',
              event: 'shutdown-failed',
              result: 'failed',
              updateId: currentUpdateSnapshot().candidate?.id,
            })
            publishUpdateSnapshot({
              ...currentUpdateSnapshot(),
              phase: 'failed',
              installation: undefined,
              installStage: undefined,
              errorFallback: 'activation_recovery_required',
              errorOrigin: 'install',
            })
            return {
              ok: false,
              error: String(error),
              errorFallback: 'activation_recovery_required',
            }
          }
        } else {
          appQuitting = true
          app.quit()
        }
      } else if (result.ok && result.mode === 'manual') {
        setUpdateInstallationInProgress(false)
        publishUpdateSnapshot({
          ...currentUpdateSnapshot(),
          phase: 'manual',
          installation: undefined,
          installStage: undefined,
        })
      } else {
        setUpdateInstallationInProgress(false)
        const readiness = updater.macRestartReadiness(candidate)
        const stillStaged = readiness === 'ready'
        if (
          updatePreparation.running &&
          updatePreparation.candidate?.id !== candidate.id &&
          !stillStaged
        ) {
          publishUpdateSnapshot(currentUpdateSnapshot())
          return result
        }
        if (
          !macShutdownReady &&
          (readiness === 'probe-unavailable' ||
            readiness === 'ineligible' ||
            (readiness === 'invalid' && updater.macHandoffCommitted()))
        ) {
          // Maintenance was released. Recheck the original proof before offering another action.
          await checkMacRestartReadiness(candidate, readiness)
          return result
        }
        publishUpdateSnapshot({
          ...currentUpdateSnapshot(),
          phase: stillStaged ? 'ready' : 'failed',
          percent: stillStaged ? 100 : undefined,
          installation: undefined,
          installStage: undefined,
          ...(result.cancelled
            ? { error: undefined, errorFallback: undefined, errorOrigin: undefined }
            : updateInstallFailure(result)),
          resumable: stillStaged ? undefined : false,
        })
      }
      return result
    }
  )

  // 取消进行中的安装准备（bug 87253073）：只 abort 信号，收尾交给 install handler 的失败分支
  // （回 ready/failed 可重试态）。这里不直接改快照，避免和进行中的安装各写一套状态。
  ipcMain.handle('scholarseed:update-cancel', async (): Promise<StartUpdateResult> => {
    const controller = updateInstallAbort
    if (
      !controller ||
      updater.macHandoffCommitted() ||
      currentUpdateSnapshot().installStage === 'restarting'
    ) {
      return { ok: false, error: NO_INSTALL_IN_PROGRESS }
    }
    pushLog('[update] install cancellation requested by user\n')
    controller.abort()
    return { ok: true }
  })

  // A completion receipt is session-scoped. Candidate acknowledgements use the
  // main snapshot's identity and are persisted independently.
  ipcMain.handle('scholarseed:update-announce-ack', (_event, kind: unknown): boolean => {
    if (!desktopWorkbenchReady()) return false
    if (kind === 'completion') {
      if (updateStartupVerification !== 'verified') return false
      updateStartupVerification = undefined
      publishUpdateSnapshot(currentUpdateSnapshot())
      return true
    }
    if (kind !== undefined) return false
    const key = updateCandidateKey(currentUpdateSnapshot().candidate)
    if (!key) return false
    updater.writeAnnouncedKey(key)
    updateAnnouncedKey = key
    publishUpdateSnapshot(currentUpdateSnapshot())
    return true
  })
}

async function createWindow(
  backendReady: Promise<boolean> = Promise.resolve(!backendManaged || Boolean(backend)),
  componentsReused: Promise<boolean> = Promise.resolve(false)
): Promise<void> {
  const generation = startupState.snapshot().generation
  retireBrowserVaultIpc()
  browserVault?.dispose()
  browserVault = null
  browserStorageWindowGeneration++
  const storageWindowGeneration = browserStorageWindowGeneration
  retireBrowserStorage()
  browserMenu?.dispose()
  browserMenu = null
  browserMenuTargetSubscription?.()
  browserMenuTargetSubscription = null
  browserOverlay?.dispose()
  browserOverlay = null
  browserTooltip?.dispose()
  browserTooltip = null
  browserGrants?.revokeAll()
  browserAgentController?.dispose()
  browserAgentController = null
  browserGrantPolicySubscription?.()
  browserGrantTargetSubscription?.()
  browserGrantScopeSubscription?.()
  browserGrantPolicySubscription = null
  browserGrantTargetSubscription = null
  browserGrantScopeSubscription = null
  browserPolicy?.close()
  browserPolicy = null
  const previousBrowserHost = browserHost
  browserHost = null
  await previousBrowserHost?.dispose()
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  const developerToolsEnabled = resolveDeveloperToolsEnabled(
    app.isPackaged ? undefined : devUrl,
    headless,
    process.env[SCHOLARSEED_DEVTOOLS_ENV]
  )
  registerIpcHandlers(developerToolsEnabled)
  const rendererUrl = devUrl || rendererBase + ROOT_ROUTE
  mainRendererOrigin = new URL(rendererUrl).origin
  mainWindow = new BrowserWindow(
    createWorkspaceWindowOptions({
      platform: process.platform,
      preload: join(__dirname, '../preload/index.js'),
      ...(process.platform === WINDOWS_PLATFORM ? { icon: applicationIcon(app) } : {}),
    })
  )
  mainWindow.webContents.on('did-start-navigation', (details) => {
    if (details.isMainFrame) mainRendererNavigationEpoch += 1
  })
  const browserWindow = mainWindow
  const startupWindow = new AbortController()
  let firstHandoffPending = true
  if (!headless) windowController.ensureTray(browserWindow)
  const windowCurrent = (): boolean =>
    !startupWindow.signal.aborted &&
    aliveMainWindow() === browserWindow &&
    startupState.snapshot().generation === generation
  const recoverRendererExit = installTaskRecoveryFallback(browserWindow, taskRecovery(), {
    canPresent: () => windowCurrent() && windowPresentationAllowed(),
    reopen: () => {
      dismissLandingForTaskRecovery()
      return browserWindow.loadURL(rendererUrl)
    },
    prompt: async (signal) => {
      const t = mainLocalization().getFixedT(null, 'native')
      const result = await dialog.showMessageBox(browserWindow, {
        type: 'warning',
        title: t('taskRecovery.title'),
        message: t('taskRecovery.message'),
        detail: t('taskRecovery.detail'),
        buttons: [t('taskRecovery.reopen'), t('taskRecovery.wait')],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
        signal,
      })
      return result.response === 0
    },
    log: logTaskRecovery,
  })
  const windowHiding = createWindowHiding(
    browserWindow,
    () => !appQuitting && !headless && !preferenceQuiescence.isPreparing(),
    () => pushLog('[shell] main window hidden; renderer session remains attached\n')
  )
  mainWindowHiding = windowHiding
  mainWindow.on('enter-full-screen', () => {
    sendToMainWindow(WINDOW_FULLSCREEN_CHANNEL, true)
  })
  mainWindow.on('leave-full-screen', () => {
    sendToMainWindow(WINDOW_FULLSCREEN_CHANNEL, false)
  })
  setLoginWindowVisible = createLoginWindowSizing(
    mainWindow,
    () => windowPresentationAllowed() && !startupScreen
  )
  if (process.platform === WINDOWS_PLATFORM) mainWindow.setMenuBarVisibility(false)

  // open target=_blank / external links in the system browser, not a new window
  const updateHost = createPortalHost(mainWindow, {
    surface: UPDATE_PORTAL,
    ipc: ipcMain,
    preload: join(__dirname, '../preload/portal.js'),
    createView: (options) => new WebContentsView(options),
  })
  const settingsHost = createPortalHost(mainWindow, {
    surface: SETTINGS_PORTAL,
    ipc: ipcMain,
    preload: join(__dirname, '../preload/portal.js'),
    createView: (options) => new WebContentsView(options),
  })
  const conversationHost = createPortalHost(mainWindow, {
    surface: CONVERSATION_PORTAL,
    ipc: ipcMain,
    preload: join(__dirname, '../preload/portal.js'),
    createView: (options) => new WebContentsView(options),
  })
  const foregroundHost = createPortalHost(mainWindow, {
    surface: FOREGROUND_PORTAL,
    ipc: ipcMain,
    preload: join(__dirname, '../preload/portal.js'),
    createView: (options) => new WebContentsView(options),
  })
  const resizeHost = createPortalGroup(mainWindow, {
    capacity: RESIZE_PORTAL_CAPACITY,
    surface: RESIZE_PORTAL,
    ipc: ipcMain,
    preload: join(__dirname, '../preload/portal.js'),
    createView: (options) => new WebContentsView(options),
  })
  mainWindow.once('closed', () => {
    updateHost.dispose()
    resizeHost.dispose()
    foregroundHost.dispose()
    conversationHost.dispose()
    settingsHost.dispose()
  })
  mainWindow.webContents.setWindowOpenHandler((details) => {
    const settings =
      updateHost.windowOpen(details) ??
      settingsHost.windowOpen(details) ??
      conversationHost.windowOpen(details) ??
      foregroundHost.windowOpen(details) ??
      resizeHost.windowOpen(details)
    if (settings) return settings
    shell.openExternal(details.url)
    return { action: 'deny' }
  })

  mainWindow.webContents.on('before-input-event', (event, input) => {
    handleFeedbackShortcut(event, input)
    if (blocksRendererReload(input)) event.preventDefault()
  })

  mainWindow.webContents.on('context-menu', (_event, params) => {
    if (
      !mainWindow ||
      !canCopySelection({ selectionText: params.selectionText, canCopy: params.editFlags.canCopy })
    )
      return
    Menu.buildFromTemplate([{ role: SELECTION_COPY_ROLE }]).popup({ window: mainWindow })
  })

  // Prevent the main window from navigating away to external login URLs;
  // instead open them in the system browser.
  installExternalNavigationGuard(mainWindow)
  installContentSecurityPolicy(mainWindow, mainWindowContentSecurityPolicy(launchAccountBase))
  const disposeNetworkDiagnostics = installNetworkDiagnostics(
    mainWindow.webContents,
    () => apiBase,
    (message) => logWindowLifecycle(`${message}\n`)
  )
  mainWindow.once('closed', disposeNetworkDiagnostics)

  const handoff = createStartupWindowHandoff(
    () =>
      !headless &&
      !appQuitting &&
      aliveMainWindow() === browserWindow &&
      startupState.snapshot().generation === generation,
    () => {
      void revealStartupWorkbench(browserWindow, windowCurrent)
        .then((visible) => {
          if (visible)
            logWindowLifecycle(
              `[startup] main window visible backendPhase=${startupState.snapshot().phase}\n`
            )
        })
        .catch((error) => {
          pushLog(`[startup] workbench handoff failed: ${String(error)}\n`)
        })
    }
  )
  void componentsReused.then((reused) => {
    if (reused) handoff.reused()
  })

  workbenchHealth.invalidate()
  mainWindow.webContents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) workbenchHealth.invalidate()
  })
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    workbenchHealth.invalidate()
    if (firstHandoffPending) {
      startupWindow.abort(
        new Error(
          `Main window renderer exited during startup: ${details.reason} (${details.exitCode})`
        )
      )
    } else {
      recoverRendererExit()
    }
    pushLog(
      `[shell] renderer process gone reason=${details.reason} exit-code=${details.exitCode}\n`
    )
  })
  mainWindow.webContents.on('console-message', (details) => {
    if (isRendererDiagnostic(details.message)) {
      logWindowLifecycle(`[renderer] level=${details.level} ${details.message}\n`)
      return
    }
    if (details.level !== 'warning' && details.level !== 'error') return
    pushLog(
      `[renderer] level=${details.level} ${details.message} (${details.sourceId}:${details.lineNumber})\n`
    )
  })

  // The macOS close button hides the product surface; it must not destroy the
  // renderer that owns the active session/SSE/HIL projection.  Cmd+Q still
  // reaches before-quit first and is allowed to destroy the window normally.
  mainWindow.on('close', (event) => {
    if (preferenceQuiescence.isPreparing()) {
      event.preventDefault()
      return
    }
    if (process.platform !== MACOS_PLATFORM || appQuitting || headless) return
    event.preventDefault()
    logWindowLifecycle(
      `[shell] main window close requested fullscreen=${browserWindow.isFullScreen()}\n`
    )
    windowHiding.hide()
  })
  mainWindow.on('close', (event) => {
    if (appQuitting || headless) return
    if (mainWindow) windowController.handleClose(mainWindow, event)
  })

  mainWindow.on('closed', () => {
    if (firstHandoffPending) startupWindow.abort(new Error('Main window closed during startup'))
    desktopReminders?.stop()
    desktopReminders = null
    attentionRendererReady = false
    workbenchHealth.invalidate()
    if (storageWindowGeneration === browserStorageWindowGeneration) {
      retireBrowserVaultIpc()
      browserVault?.dispose()
      browserVault = null
      retireBrowserStorage()
    }
    browserGrants?.revokeAll()
    browserAgentController?.dispose()
    browserAgentController = null
    logWindowLifecycle(`[shell] main window destroyed quitting=${appQuitting}\n`)
    mainWindow = null
    mainWindowHiding = null
    setLoginWindowVisible = null
  })
  mainWindow.webContents.on('did-start-navigation', (_event, _url, _inPlace, isMainFrame) => {
    if (isMainFrame) attentionRendererReady = false
  })
  try {
    await loadStartupWindow(
      browserWindow,
      startupWindow.signal,
      async (signal) => {
        if (devUrl) {
          const rendererSession = browserWindow.webContents.session
          await prepareRendererLoad(devUrl, () => rendererSession.clearCache())
        }
        signal.throwIfAborted()
        await browserWindow.loadURL(rendererUrl)
      },
      handoff.painted
    )
    if (devUrl && developerToolsEnabled) {
      browserVaultIpc?.lock()
      browserWindow.webContents.openDevTools({ mode: MAIN_DEVTOOLS_DOCK_MODE })
    }

    if (!(await waitForStartupWindow(startupWindow.signal, () => backendReady))) {
      handoff.settled()
      return
    }
    const expectedBackend = backend
    if (!currentStartup(generation, expectedBackend, browserWindow)) return
    await waitForStartupWindow(startupWindow.signal, () =>
      initializeWindowServices(browserWindow, rendererUrl, devUrl, storageWindowGeneration)
    )
    if (currentStartup(generation, expectedBackend, browserWindow)) {
      startupState.complete(generation, apiBase)
      handoff.settled()
    }
  } catch (error) {
    startupWindow.abort(error)
    if (!browserWindow.isDestroyed()) {
      const contents = browserWindow.webContents
      if (!contents.isDestroyed() && !contents.isCrashed()) contents.stop()
      // Keep the window owned until quit so Windows can display the startup failure.
      browserWindow.hide()
    }
    if (!appQuitting) throw error
  } finally {
    firstHandoffPending = false
  }
}

function currentStartup(
  generation: number,
  expectedBackend: BackendHandle | null,
  win: BrowserWindow
): boolean {
  return (
    !appQuitting &&
    aliveMainWindow() === win &&
    startupState.snapshot().generation === generation &&
    backend === expectedBackend &&
    (!backendManaged ||
      (expectedBackend !== null &&
        !expectedBackend.stopping &&
        expectedBackend.proc !== null &&
        expectedBackend.proc.exitCode === null))
  )
}

async function initializeWindowServices(
  browserWindow: BrowserWindow,
  rendererUrl: string,
  devUrl: string | undefined,
  storageWindowGeneration: number
): Promise<void> {
  if (appQuitting || aliveMainWindow() !== browserWindow) return
  if (windowServices === browserWindow) return restoreScheduleCredentials(browserWindow)
  const {
    browser: browserEnabled,
    browserAdvancedSettings,
    browserAgentNavigation,
  } = resolveProductConfig(pushLog).features
  browserPolicy =
    browserEnabled && (browserAdvancedSettings || browserAgentNavigation)
      ? createBrowserPolicy(desktopHome(), storageNative, coordinationRoot())
      : null
  const windowPolicy = browserPolicy
  if (windowPolicy) browserWindow.once('closed', () => windowPolicy.close())
  if (
    browserEnabled &&
    browserAdvancedSettings &&
    storageWindowGeneration === browserStorageWindowGeneration
  ) {
    const vaultDebug = createVaultDebugPolicy({
      trustedStartup: process.type === 'browser' && app.isReady(),
      argv: process.argv,
      execArgv: process.execArgv,
      nodeOptions: process.env.NODE_OPTIONS,
      commandLine: app.commandLine,
      inspectorUrl,
      contents: () => [
        browserWindow.webContents,
        ...protectedOwners().flatMap((owner) => [...owner.protectedContents()]),
      ],
    })
    const vault = new VaultOwner({
      current: () =>
        secretCustodyReady() &&
        storageWindowGeneration === browserStorageWindowGeneration &&
        mainWindow === browserWindow &&
        !appQuitting &&
        !browserWindow.isDestroyed() &&
        browserWindow.isFocused() &&
        browserWindow.isVisible() &&
        !browserWindow.isMinimized(),
      debug: vaultDebug,
      revokeFailure: protectedCleanupDiagnostic,
      publish: (status) => publishVaultStatus(browserWindow, status),
    })
    browserVault = vault
    browserVaultIpc = createVaultIpc(browserWindow, {
      ipc: ipcMain,
      vault,
      status: () => projectVaultStatus(vault.status()),
      current: () =>
        mainWindow === browserWindow &&
        storageWindowGeneration === browserStorageWindowGeneration &&
        !appQuitting,
      debug: vaultDebug,
      directory: join(__dirname, '../protected', VAULT_COMPILED_GENERATION),
      generation: VAULT_COMPILED_GENERATION,
      manifestDigest: VAULT_COMPILED_MANIFEST_DIGEST,
      watch: __VAULT_PROTECTED_WATCH_UNSUPPORTED__,
      rendererUrl,
      preferences: () => {
        const preferences = loadRendererPreferences()
        return { language: preferences.language, theme: preferences.theme }
      },
      beforeOpen: () => {
        browserMenu?.dismiss('target')
        browserOverlay?.dismiss()
        browserTooltip?.dismiss()
      },
      createSession: () =>
        session.fromPartition(`${PROTECTED_ASSETS.partition}${randomUUID()}`, { cache: false }),
      createView: (webPreferences) => new WebContentsView({ webPreferences }),
    })
    const protectedOwner = browserVaultIpc
    protectedOwner.onCleanupReport((report) =>
      consumeProtectedCleanupReport(protectedOwner, report)
    )
    browserStorage = createStorageConsumer({
      enabled: browserEnabled,
      current: () =>
        storageWindowGeneration === browserStorageWindowGeneration &&
        mainWindow === browserWindow &&
        !browserWindow.isDestroyed() &&
        !appQuitting,
      ensureBackend: ensureBackendForWindow,
      backend: () => backend,
      createHelper: (projection) => new FixedStorageHelper(projection),
      publish: (available) => {
        pushLog(`[browser-storage] ${available ? 'ready' : 'desktop_bridge_unavailable'}\n`)
        void vault.bindStore(available ? (browserStorage?.bind('vault') ?? null) : null)
      },
    })
    browserStorageOwners.add(browserStorage)
    void browserStorage.activate()
  }
  const windowOverlay = browserEnabled
    ? createBrowserOverlay(browserWindow, {
        log: (line) => logWindowLifecycle(`${line}\n`),
        ipc: ipcMain,
        directory: applicationRenderer(app),
        preload: join(__dirname, '../preload/overlay.js'),
        createSession: () =>
          session.fromPartition(`${BROWSER_OVERLAY_PARTITION_PREFIX}${randomUUID()}`, {
            cache: false,
          }),
        createView: (webPreferences) => new WebContentsView({ webPreferences }),
      })
    : null
  browserOverlay = windowOverlay
  browserTooltip = browserEnabled
    ? createBrowserOverlay(browserWindow, {
        channels: TOOLTIP_OVERLAY_CHANNEL,
        log: (line) => logWindowLifecycle(`${line}\n`),
        tooltip: true,
        ipc: ipcMain,
        directory: applicationRenderer(app),
        preload: join(__dirname, '../preload/overlay.js'),
        createSession: () =>
          session.fromPartition(`${BROWSER_OVERLAY_PARTITION_PREFIX}${randomUUID()}`, {
            cache: false,
          }),
        createView: (webPreferences) => new WebContentsView({ webPreferences }),
      })
    : null
  let overlayActiveTabId: string | null = null
  let nextBrowserHost: ActiveBrowserHost | null = null
  let automationStatus: ReturnType<ActiveBrowserHost['snapshot']>['automation'] = {
    enabled: false,
    port: null,
  }
  const nextRegistry = browserEnabled
    ? createBrowserRegistry(browserWindow, {
        onDownload: (notice) => {
          if (!browserWindow.isDestroyed() && !browserWindow.webContents.isDestroyed())
            browserWindow.webContents.send(BROWSER_DOWNLOAD_NOTICE_CHANNEL, notice)
        },
        onFind: (target) => {
          if (!browserWindow.webContents.isDestroyed())
            browserWindow.webContents.send(BROWSER_FIND_CHANNEL, target)
        },
        onPageFocus: () => {
          windowOverlay?.dismiss()
          browserMenu?.dismiss('target')
          browserMenu?.prepare()
        },
        onVisibilityChanged: () => {
          raiseNativeLayers(browserWindow)
        },
        onLayout: () => {
          browserMenu?.refreshPresentation()
          browserMenu?.prepare()
        },
        apiBase,
        python: backend?.python ?? null,
        historyAgentUseRevision: () => browserPolicy?.agentUseRevision() ?? null,
        publish: (snapshot) => {
          if (snapshot.activeTabId !== overlayActiveTabId) {
            windowOverlay?.dismiss()
            browserMenu?.dismiss('target')
          }
          overlayActiveTabId = snapshot.activeTabId
          void nextBrowserHost?.automation
            .syncTargets()
            .catch(() => pushLog('[browser-cdp] target synchronization failed\n'))
          if (!browserWindow.isDestroyed() && !browserWindow.webContents.isDestroyed()) {
            browserWindow.webContents.send(BROWSER_SNAPSHOT_CHANNEL, {
              ...snapshot,
              automation: automationStatus,
            })
          }
        },
        log: (message) => pushLog(`${message}\n`),
      })
    : null
  const menuActions = new MenuActionRegistry()
  if (nextRegistry) {
    for (const actionId of [MENU_ACTION.find, MENU_ACTION.print, MENU_ACTION.browserCopy])
      menuActions.register(actionId, {
        surface: 'browser-menu',
        close: 'before',
        validateValue: (value) => value.kind === 'none',
        validateTarget: (target) => {
          if (target.kind !== 'browser') return false
          try {
            return sameMenuTarget(nextRegistry.menuTarget(target.tabId), target)
          } catch {
            return false
          }
        },
        execute: (event) => browserWindow.webContents.send(MENU_CHANNEL.event, event),
      })
    menuActions.register(MENU_ACTION.zoom, {
      surface: 'browser-menu',
      close: 'keep-open',
      validateValue: (value) =>
        value.kind === 'number' && PAGE_ZOOM_FACTORS.some((factor) => factor === value.value),
      validateTarget: (target) => {
        if (target.kind !== 'browser') return false
        try {
          return sameMenuTarget(nextRegistry.menuTarget(target.tabId), target)
        } catch {
          return false
        }
      },
      execute: async (event, target) => {
        if (target.kind !== 'browser' || event.value.kind !== 'number')
          throw new Error(MENU_ERROR.invalid)
        const reply = await nextRegistry.page({
          kind: 'zoom',
          target: {
            tabId: target.tabId,
            instanceId: target.instanceId,
            navigationId: target.navigationId,
          },
          factor: event.value.value,
        })
        if (!reply.ok) throw new Error(reply.error)
      },
    })
    menuActions.register(MENU_ACTION.devtools, {
      surface: 'browser-menu',
      close: 'before',
      validateValue: (value) => value.kind === 'boolean',
      validateTarget: (target) => {
        if (target.kind !== 'browser') return false
        try {
          return sameMenuTarget(nextRegistry.menuTarget(target.tabId), target)
        } catch {
          return false
        }
      },
      execute: async (event, target) => {
        if (
          target.kind !== 'browser' ||
          event.value.kind !== 'boolean' ||
          !sameMenuTarget(nextRegistry.menuTarget(target.tabId), target)
        )
          throw new Error(MENU_ERROR.invalid)
        const reply = await nextRegistry.page({
          kind: 'devtools',
          target: {
            tabId: target.tabId,
            instanceId: target.instanceId,
            navigationId: target.navigationId,
          },
          open: event.value.value,
        })
        if (!reply.ok) throw new Error(reply.error)
      },
    })
    for (const actionId of [
      MENU_ACTION.browserSettings,
      MENU_ACTION.browserHistory,
      MENU_ACTION.browserData,
    ])
      menuActions.register(actionId, {
        surface: 'browser-menu',
        close: 'before',
        validateValue: (value) => value.kind === 'none',
        execute: (event) => browserWindow.webContents.send(MENU_CHANNEL.event, event),
      })
  }
  for (const actionId of MENU_ACCOUNT_ACTIONS.filter(
    (action) => action !== MENU_ACTION.language && action !== MENU_ACTION.appearance
  ))
    menuActions.register(actionId, {
      surface: 'account-menu',
      close: actionId === MENU_ACTION.logout ? 'keep-open' : 'before',
      validateValue: (value) => value.kind === 'none',
      execute: (event) => browserWindow.webContents.send(MENU_CHANNEL.event, event),
    })
  menuActions.register(MENU_ACTION.language, {
    surface: 'account-menu',
    close: 'keep-open',
    validateValue: isAccountMenuLanguageValue,
    execute: (event) => browserWindow.webContents.send(MENU_CHANNEL.event, event),
  })
  menuActions.register(MENU_ACTION.appearance, {
    surface: 'account-menu',
    close: 'keep-open',
    validateValue: isAccountMenuAppearanceValue,
    execute: (event) => browserWindow.webContents.send(MENU_CHANNEL.event, event),
  })
  const menuPartition = `${BROWSER_MENU_PARTITION_PREFIX}${randomUUID()}`
  browserMenu = createMenuOwner(browserWindow, {
    log: logWindowLifecycle,
    rendererUrl,
    ipc: ipcMain,
    registry: menuActions,
    directory: applicationRenderer(app),
    preload: join(__dirname, '../preload/menu.js'),
    createSession: () => session.fromPartition(menuPartition, { cache: false }),
    createView: (webPreferences) => new WebContentsView({ webPreferences }),
    onBeforeInput: handleFeedbackShortcut,
    nativeVisible: () => nextRegistry?.nativeVisible() === true,
    find: nextRegistry
      ? {
          query: (target, query, publish) => nextRegistry.find(target, query, publish),
          stop: (target) => nextRegistry.stopFind(target),
          focus: (target) => nextRegistry.focusPage(target),
        }
      : undefined,
    target: (request) => {
      if (request.surface === 'account-menu')
        return { kind: 'account', identityRevision: request.identityRevision }
      if (!nextRegistry) return null
      if (request.surface === 'browser-find') {
        const target = nextRegistry.menuTarget(request.target.tabId)
        return sameMenuTarget(target, { kind: 'browser', ...request.target }) ? target : null
      }
      if (request.tabId !== null) return nextRegistry.menuTarget(request.tabId)
      return nextRegistry.snapshot().activeTabId === null ? { kind: 'browser-empty' } : null
    },
  })
  browserMenuTargetSubscription =
    nextRegistry?.onAgentTargetInvalidated(() => browserMenu?.dismiss('target')) ?? null
  if (browserEnabled) browserMenu.prepare()
  if (nextRegistry) {
    const nextBroker = browserAdvancedSettings
      ? createCdpBroker(nextRegistry, {
          publish: (automation) => {
            automationStatus = automation
            if (!browserWindow.isDestroyed() && !browserWindow.webContents.isDestroyed()) {
              browserWindow.webContents.send(
                BROWSER_SNAPSHOT_CHANNEL,
                nextBrowserHost?.snapshot() ?? { ...nextRegistry.snapshot(), automation }
              )
            }
          },
          log: (message) => pushLog(`${message}\n`),
        })
      : null
    nextBrowserHost = createLegacyBrowserHost(nextRegistry, nextBroker, () => automationStatus)
    browserHost = nextBrowserHost
    const grantRegistry = nextBrowserHost.agent
    const grantPolicy = browserPolicy
    const agentTargetEnabled = (tabId: string): boolean =>
      browserAdvancedSettings || nextRegistry.isSearchTarget(tabId)
    const grantOwners: Parameters<typeof createBrowserReadGrants>[0] = {
      scope: (sessionId, turnId) => backend?.agentTransport?.activeScope(sessionId, turnId) ?? null,
      target: (tabId) => {
        if (!agentTargetEnabled(tabId)) return null
        try {
          const target = grantRegistry.agentTarget(tabId)
          return {
            instanceId: target.instanceId,
            generation: target.generation,
            origin: target.origin,
          }
        } catch {
          return null
        }
      },
      navigateTarget: (tabId) => {
        if (
          !agentTargetEnabled(tabId) &&
          !(browserAgentNavigation && nextRegistry.isAgentTarget(tabId))
        )
          return null
        try {
          const target = grantRegistry.agentNavigationTarget(tabId)
          return target.origin === null && target.url !== 'about:blank'
            ? null
            : {
                instanceId: target.instanceId,
                generation: target.generation,
                origin: target.origin,
              }
        } catch {
          return null
        }
      },
      policy: (origin, tabId) =>
        nextRegistry.isSearchTarget(tabId)
          ? inspectProductSearchOrigin(origin)
          : (grantPolicy?.inspect(origin, 'read') ?? { revision: 0, decision: 'block' }),
      navigatePolicy: (origin, tabId) =>
        nextRegistry.isSearchTarget(tabId)
          ? inspectProductSearchOrigin(origin)
          : (grantPolicy?.inspect(origin, 'interact') ?? { revision: 0, decision: 'block' }),
    }
    if (browserGrants) browserGrants.rebind(grantOwners)
    else browserGrants = createBrowserReadGrants(grantOwners)
    browserAgentController = createAgentBrowserController(grantRegistry, {
      validateAuthority: (authority) => browserGrants?.validateAuthority(authority) ?? false,
      actionFence: browserActionFence,
      validateActionPolicy: (authority, origin) => {
        try {
          // One immediate disk read decides switch, grant revision and rule together.
          return grantPolicy?.fence(origin, 'interact', authority.grantRevision) ?? false
        } catch {
          return false
        }
      },
    })
    const grantController = browserAgentController
    browserGrantPolicySubscription =
      grantPolicy?.onChange((agentUseEnabled) => {
        if (!agentUseEnabled)
          void backend?.downloadTransport
            ?.revoke()
            .catch(() => pushLog('[download-browser] revocation cleanup failed\n'))
        browserGrants?.revokeAll()
        browserHost?.historyAgent.revokeAll()
        revokeAgentBrowserLeases()
      }) ?? null
    browserGrantTargetSubscription = grantRegistry.onAgentTargetInvalidated(
      (tabId, kind, reason) => {
        browserGrants?.revokeTab(tabId, kind === 'target' && reason === 'navigation')
        if (kind === 'external') {
          if (reason === 'navigation') grantController.invalidateTarget(tabId)
          else queueMicrotask(() => grantController.revoke(tabId))
        }
      }
    )
    bindBrowserGrantScope()
    const windowAutomation = nextBrowserHost.automation
    browserWindow.once('closed', () => {
      void windowAutomation.stop().catch(() => pushLog('[browser-cdp] shutdown failed\n'))
    })
    if (nextBroker && loadRendererPreferences().browserAutomationEnabled) {
      void windowAutomation
        .start()
        .catch((error) => pushLog(`[browser-cdp] startup failed: ${String(error)}\n`))
    }
  }
  if (appQuitting || aliveMainWindow() !== browserWindow) return
  windowServices = browserWindow
  desktopReminders?.stop()
  desktopReminders = new DesktopReminders({
    window: aliveMainWindow,
    base: () => apiBase,
    windows: windowsNotifications,
    activate: activateAttention,
    log: pushLog,
  })
  void desktopReminders.start()
  registerRefreshTimer()
  await restoreScheduleCredentials(browserWindow)
}

async function runStartupHarness(): Promise<void> {
  if (isShoot && mainWindow) {
    const shootWindow = mainWindow
    await finishHeadlessCheck(
      () => runShoot(shootWindow, pushLog),
      stopManagedBackend,
      (code) => {
        if (code === 0) app.quit()
        else app.exit(code)
      }
    )
  } else if (isModeCheck && mainWindow) {
    await runModeCheck(mainWindow, pushLog)
  } else if (sayMessage && mainWindow) {
    await runLiveTurn(mainWindow, sayMessage, pushLog)
  } else if (driveDir && mainWindow) {
    await runDrive(mainWindow, driveDir, apiBase, pushLog)
  } else if (isWorkbenchCheck && mainWindow) {
    const workbenchWindow = mainWindow
    await finishHeadlessCheck(
      () => runWorkbenchCheck(workbenchWindow, pushLog),
      stopManagedBackend,
      (code) => app.exit(code)
    )
  } else if (packageCheckResult && mainWindow) {
    const packageCheckWindow = mainWindow
    await finishHeadlessCheck(
      async () => {
        return (await runPackageCheck(packageCheckWindow, apiBase, packageCheckResult)) ? 0 : 1
      },
      stopManagedBackend,
      (code) => {
        if (code === 0) app.quit()
        else app.exit(code)
      }
    )
  }
}

const STARTUP_UPDATE_CHECK_DELAY_MS = 4000
// 运行期周期复查间隔：长时间不重启的会话也能发现新发布的构建。
const PERIODIC_UPDATE_CHECK_INTERVAL_MS = 30 * 60 * 1000
const ACTIVE_UPDATE_CHECK_INTERVAL_MS = 60_000
const UPDATE_CHECK_JITTER = 0.1
let backgroundUpdateTimer: ReturnType<typeof setTimeout> | null = null
let backgroundUpdateTimerStarted = false
let backgroundUpdateTimerStopped = false
let nextPeriodicUpdateCheckAt = 0
let updateCheckRetryAt = 0

function armBackgroundUpdateCheck(): void {
  if (backgroundUpdateTimer) clearTimeout(backgroundUpdateTimer)
  backgroundUpdateTimer = null
  if (!backgroundUpdateTimerStarted || backgroundUpdateTimerStopped) return
  const snapshot = currentUpdateSnapshot()
  if (snapshot.errorFallback === 'preparation_repair_required') return
  const now = Date.now()
  if (snapshot.candidate)
    nextPeriodicUpdateCheckAt = Math.min(
      nextPeriodicUpdateCheckAt,
      now + ACTIVE_UPDATE_CHECK_INTERVAL_MS
    )
  if (
    updateInstallAbort ||
    updateInstallationInProgress ||
    updateRestartRequested ||
    macMaintenanceUncertain
  )
    return
  let recoveringPreparation =
    !macShutdownReady &&
    (snapshot.errorFallback === 'preparation_probe_unavailable' ||
      (snapshot.errorOrigin === 'preparation' && snapshot.errorFallback === 'activation_pending') ||
      updater.macPreparationRecoveryPending())
  let source: LatestVersionMeta | undefined
  if (updater.macHandoffCommitted() && !recoveringPreparation) {
    const successor = updater.canPrepareMacSuccessor()
    const resumable =
      successor === false && !macShutdownReady ? backgroundMacSource(snapshot) : false
    if (successor === false && resumable === false) return
    if (resumable) source = snapshot.candidate
    if (successor === undefined || resumable === undefined) {
      if (macShutdownReady || updateHandoffBlocked(snapshot.errorFallback)) return
      // Only schedule another observation. Preparation and installation still require positive proof.
      recoveringPreparation = true
      if (updateCheckRetryAt <= now) updateCheckRetryAt = now + ACTIVE_UPDATE_CHECK_INTERVAL_MS
    }
  }
  const decision =
    preparationPolicy && !recoveringPreparation
      ? updatePreparation.decision(loadRendererPreferences().autoDownloadUpdates, source)
      : undefined
  const at = nextUpdateCheckAt({
    now,
    periodicAt: nextPeriodicUpdateCheckAt,
    preparationAt: snapshot.errorOrigin === 'install' ? undefined : decision?.at,
    retryAt: updateCheckRetryAt,
  })
  backgroundUpdateTimer = setTimeout(
    () => {
      backgroundUpdateTimer = null
      runBackgroundUpdateCheck()
    },
    Math.max(0, at - Date.now())
  )
  backgroundUpdateTimer.unref()
}

// 背景更新检查：启动后与运行期周期复查共用同一条路径，每次都直接打服务器查最新。
// local lane 短路；结果的投影一律交 publishUpdateCheckResult，与手动「检查更新」同一份判定。
// in-flight 判定放在结果回来之后，因为用户可能正好在这几秒里点了下载，覆盖掉就等于把
// 进行中的更新退回原点。
function runBackgroundUpdateCheck(): void {
  if (
    backgroundUpdateTimerStopped ||
    previewPolicyChanging ||
    updateInstallAbort ||
    updateRestartRequested
  )
    return
  const active = currentUpdateSnapshot().candidate !== undefined
  nextPeriodicUpdateCheckAt =
    Date.now() +
    (active
      ? ACTIVE_UPDATE_CHECK_INTERVAL_MS * (1 + Math.random() * UPDATE_CHECK_JITTER)
      : PERIODIC_UPDATE_CHECK_INTERVAL_MS)
  if (!desktopWorkbenchReady()) {
    backgroundUpdateCheckDeferred = true
    updateCheckRetryAt = Date.now() + ACTIVE_UPDATE_CHECK_INTERVAL_MS
    armBackgroundUpdateCheck()
    return
  }
  if (updater.updateLaneUnsupported(pushLog) || !updater.archType()) return
  updateCheckRetryAt = Date.now() + ACTIVE_UPDATE_CHECK_INTERVAL_MS
  const checkRevision = updateChecks.currentRevision
  void updateChecks
    .run()
    .then(async (result) => {
      if (!updateChecks.isCurrent(result)) return
      if (
        !completeUpdateLaunch &&
        !macShutdownReady &&
        !updatePreparation.running &&
        updater.macPreparationRecoveryPending()
      ) {
        const before = currentUpdateSnapshot()
        const recovered =
          before.errorFallback === 'preparation_repair_required'
            ? null
            : await updater.recoverMacPreparation(
                pushLog,
                true,
                result.latest?.build_number,
                () => {
                  if (updateChecks.isCurrent(result) && currentUpdateSnapshot() === before)
                    publishUpdateSnapshot({
                      ...before,
                      phase: 'failed',
                      errorOrigin: 'preparation',
                      errorFallback: 'preparation_repair_required',
                    })
                }
              )
        if (!updateChecks.isCurrent(result)) return
        if (recovered) {
          macStartupDecision = recovered
          if (
            !preparationPolicy &&
            result.has_update &&
            updater.isCurrentPreviewResult(result, pushLog) &&
            result.latest?.id === updatePreparation.candidate?.id &&
            loadRendererPreferences().autoDownloadUpdates
          )
            updatePreparation.retry('background')
        }
      }
      publishUpdateCheckResult(result)
      const decision = preparationPolicy
        ? updatePreparation.decision(loadRendererPreferences().autoDownloadUpdates)
        : undefined
      if (decision?.at === undefined || decision.at > Date.now()) updateCheckRetryAt = 0
    })
    .catch((error) => {
      if (checkRevision !== updateChecks.currentRevision) return
      updateCheckRetryAt = Date.now() + ACTIVE_UPDATE_CHECK_INTERVAL_MS
      pushLog(`[update] background check unavailable: ${String(error)}\n`)
    })
    .finally(armBackgroundUpdateCheck)
}

// A few seconds after the window is up, silently ask the server if a newer
// published build exists; push a non-blocking notice to the renderer if so.
// Then re-check on a fixed interval so long-running sessions still pick up new builds.
function scheduleStartupUpdateCheck(): void {
  backgroundUpdateTimerStarted = true
  nextPeriodicUpdateCheckAt = Date.now() + STARTUP_UPDATE_CHECK_DELAY_MS
  armBackgroundUpdateCheck()
  powerMonitor.on('resume', runBackgroundUpdateCheck)
}

function finalizeStartup(attachUrl: string): void {
  if (startupFinalized || appQuitting || startupState.snapshot().phase !== STARTUP_PHASE.ready)
    return
  // The installer shipped by older macOS builds waits for this exact file.
  // Backend health and window creation match that installer's confirmation
  // contract; the current Squirrel workbench confirmation remains separate.
  if (process.platform === 'darwin' && app.isPackaged) {
    const token = pendingLegacyMacUpdateToken(process.argv)
    if (token) {
      if (!backendManaged || !backend || attachUrl)
        throw new Error('Legacy macOS update has no managed healthy backend')
      confirmLegacyMacUpdate(desktopHome(), token, app.getVersion())
      pushLog('[update] legacy macOS installer health confirmed\n')
    }
  }
  publishUpdateSnapshot(currentUpdateSnapshot())
  if (pendingProtocolUrl) {
    const deferred = pendingProtocolUrl
    pendingProtocolUrl = null
    deliverDesktopCallback(deferred)
  }
  if (!headless && !backgroundUpdateTimerStarted) scheduleStartupUpdateCheck()
  startupFinalized = true
}

async function bootstrap(): Promise<void> {
  await applyMainLanguage(loadRendererPreferences().language)
  // Resolve durable installation state before any backend can begin product writes.
  currentUpdateSnapshot()
  await updater.syncMacUpdateDiagnostics(pushLog)
  try {
    await updater.completeMacStartupAdmission(pushLog, macStartupDecision, pendingUpdateLaunch)
  } catch (error) {
    startupAdmissionResolved = false
    throw error
  }
  if (macStartupDecision?.admission === 'failed' && pendingUpdateLaunch)
    completeUpdateLaunch = pendingUpdateLaunch.complete
  if (
    macStartupDecision?.admission === 'allow' &&
    pendingUpdateLaunch &&
    pendingUpdateLaunch.context.targetBuild === resolveProductConfig(pushLog).buildNumber
  ) {
    updateStartupVerification = 'starting'
    publishUpdateSnapshot(currentUpdateSnapshot())
  }
  if (updater.macHandoffCommitted()) {
    const status = await updater.macStartupStatus(pushLog)
    const t = mainLocalization().getFixedT(null, 'account')
    if (status === 'failed') {
      reportStartupFailure(startupFailureTitle(), t('update.installationFailed'))
    } else {
      app.exit(0)
    }
    return
  }
  app.on('activate', () => {
    if (!windowPresentationAllowed() || startupFailureReports > 0) return
    if (startupScreen) {
      startupScreen.reveal()
      return
    }
    if (aliveMainWindow()) {
      revealMainWindow('renderer session preserved')
      return
    }
    void (async () => {
      if (!(await ensureBackendForWindow())) {
        reportStartupFailure(
          mainLocalization().getFixedT(null, 'foundation')('startup.backendUnavailable'),
          backendFailureMessage(
            mainLocalization().getFixedT(null, 'foundation'),
            backend?.error ?? lastBackendFailure,
            'recovering'
          )
        )
        return
      }
      if (windowPresentationAllowed() && startupFailureReports === 0 && !startupScreen)
        await createWindow()
    })().catch((e) =>
      reportStartupFailure(
        mainLocalization().getFixedT(null, 'foundation')('startup.interfaceFailed'),
        String(e)
      )
    )
  })

  launchAccountBase = resolveStartupAccountBase(pushLog)
  const devUrl = process.env.ELECTRON_RENDERER_URL
  if (devUrl) rendererBase = devUrl
  else {
    assetServer = await serveAssets(applicationRenderer(app))
    if (appQuitting) {
      await assetServer.close()
      return
    }
    rendererBase = assetServer.url
  }
  if (appQuitting) return
  const attachUrl = attachedServeUrl
  backendManaged = !attachUrl
  openStartupScreen()
  let resolveComponentsReused!: (reused: boolean) => void
  const componentsReused = new Promise<boolean>((resolve) => {
    resolveComponentsReused = resolve
  })
  const backendReady = attachUrl
    ? (async () => {
        const generation = startupState.begin()
        try {
          if (
            !(await waitForHealth(
              attachUrl,
              resolveStartupBudgetMs(false, false),
              pushLog,
              'attach'
            ))
          )
            throw new Error('backend health timeout')
          if (appQuitting) return false
          apiBase = attachUrl
          const accountBase = await accountBaseUrlFromServe()
          if (accountBase !== launchAccountBase) throw new Error('attached account policy mismatch')
          return true
        } catch (error) {
          startupState.fail(generation, 'startupFailed', false)
          pushLog(`[shell] external serve unavailable: ${String(error)}\n`)
          return false
        }
      })()
    : startPreparedBackend(() => resolveComponentsReused(true))
  void backendReady.then(
    () => resolveComponentsReused(false),
    () => resolveComponentsReused(false)
  )
  try {
    await createWindow(backendReady, componentsReused)
    if (appQuitting) return
    if (!(await backendReady)) {
      if (headless) {
        await finishApplicationShutdown()
        app.exit(1)
      }
      return
    }
    await runStartupHarness()
    finalizeStartup(attachUrl)
  } catch (e) {
    reportStartupFailure(
      mainLocalization().getFixedT(null, 'foundation')('startup.interfaceFailed'),
      String(e)
    )
    return
  }
}

// ---------------------------------------------------------------------------
// scholarseed:// Custom URL Scheme — complete the hosted-account desktop handoff.
// ---------------------------------------------------------------------------

const SCHOLARSEED_PROTOCOL = 'scholarseed'

function repairRuntime(): TerminalRestorationRuntime {
  if (!nativeRepair) throw new Error('ERR_UPDATE_REPAIR_PLATFORM')
  return {
    platform: process.platform,
    uid: userInfo().uid,
    load: () => ({
      native: storageNative as RecoveryNative,
      open: (configuration) => nativeRepair.open(configuration),
    }),
    begin: (native, coordinator, roots) => beginDomains(native, coordinator, roots, true),
    ensureLaunchDirectory: ensureRepairLaunchDirectory,
    verifyApplication,
  }
}

function repairBaseScope() {
  const config = resolveProductConfig(pushLog)
  return {
    repairApplication: applicationBundle(app.getPath('exe')),
    coordinator: coordinationRoot(),
    applicationSupport: app.getPath('appData'),
    cache: systemCacheDir(),
    bundleId: config.bundleId,
    expectedTeam: config.expectedTeamId,
  }
}

function relaunchRepairedUpdate(result: Awaited<ReturnType<typeof repairInstalledUpdate>>): void {
  process.env[SCHOLARSEED_HOME_ENV] = result.startup.home
  process.env[SCHOLARSEED_DEFAULT_WORKSPACE_ENV] = result.startup.workspace
  app.relaunch({
    execPath: result.executable,
    args: [...result.arguments, ...updateDebugPortArguments(result.startup.debugPort)],
  })
  app.exit(0)
}

function pendingImageRepair():
  | {
      target: string
      mode: ReturnType<typeof updateRepairMode>
      requestId?: string
      selectedRequestId?: string
      selection?: ReturnType<typeof updateRepairSelection>
    }
  | { error: unknown }
  | null {
  const application = applicationBundle(app.getPath('exe'))
  const target = installationFromImage(application)
  if (!target) return null
  const coordinator = coordinationRoot()
  const { expectedTeam } = repairBaseScope()
  // Discovery selects the target. Repair independently verifies it and the native transaction.
  try {
    const intent = pendingOrphanRecovery(
      { application: target, coordinator, expectedTeam, toolDirectory: application },
      userInfo().uid
    )
    if (intent?.recovery) return { target, mode: intent.recovery, requestId: intent.requestId }
    if (existsSync(updateLaunchContextPath(coordinator, target))) return { target, mode: 'orphan' }
    const { home, userData, workspace } = selectStorage(
      resolveProductConfig(pushLog).credentialProfile.sessionNamespace,
      storageNative
    )
    const selectedRequestId = failedImageRequest(home, userInfo().uid)
    return selectedRequestId
      ? { target, mode: 'orphan', selection: { home, userData, workspace }, selectedRequestId }
      : null
  } catch (error) {
    return { error }
  }
}

async function performUpdateRepair(
  target: string,
  recovery: ReturnType<typeof updateRepairMode>,
  selection: ReturnType<typeof updateRepairSelection>,
  resumeRequestId?: string,
  automatic?: true,
  selectedRequestId?: string
): Promise<void> {
  const reports: Promise<void>[] = []
  await reportMacRepair('begin', Boolean(selection))
  try {
    const result = await repairInstalledUpdate(
      {
        ...repairBaseScope(),
        application: target,
        selection,
        recovery,
        resumeRequestId,
        selectedRequestId,
        automatic,
      },
      repairRuntime(),
      (step) => {
        reports.push(reportMacRepair(step, Boolean(selection)).catch(() => {}))
      }
    )
    await Promise.all(reports)
    await reportMacRepair('completed', Boolean(selection), result)
    relaunchRepairedUpdate(result)
  } catch (error) {
    await Promise.all(reports)
    await reportMacRepair('failed', Boolean(selection), undefined, error)
    throw error
  }
}

async function startDesktop(): Promise<void> {
  const repairMode = updateRepairMode(process.argv)
  const repairTarget = updateRepairTarget(process.argv, process.platform, app.isPackaged)
  if (repairTarget)
    return performUpdateRepair(repairTarget, repairMode, updateRepairSelection(process.argv))
  if (process.platform === 'darwin' && app.isPackaged && !headless) {
    const image = pendingImageRepair()
    if (image) {
      try {
        if ('error' in image) throw image.error
        if (image.mode === 'retire' && !(await confirmImageRetirement(image.target))) {
          app.exit(0)
          return
        }
        if (image.selection && !(await confirmImageSelection(image.target, image.selection))) {
          app.exit(0)
          return
        }
        await performUpdateRepair(
          image.target,
          image.mode,
          image.selection,
          image.requestId,
          image.mode === 'orphan' ? true : undefined,
          image.selectedRequestId
        )
      } catch (error) {
        const config = resolveProductConfig(pushLog)
        try {
          await reportImageRepairFailure(
            error,
            config.feedbackBaseUrl,
            clientVersion(app.getVersion(), config.buildNumber)
          )
        } finally {
          app.exit(1)
        }
      }
      return
    }
  }
  if (process.platform === 'darwin' || process.platform === 'win32') {
    const coordinator = coordinationRoot()
    try {
      removeLegacyCoordination(coordinator)
    } catch (error) {
      pushLog(`[shell] legacy coordination cleanup deferred until next startup: ${String(error)}\n`)
    }
  }
  let updateLaunchContext: ReturnType<typeof observeUpdateLaunch> = null
  if (process.platform === 'darwin' && app.isPackaged) {
    // The old installer may rename the live candidate during rollback. Its
    // absolute resource paths then point at the restored old App, so leave
    // the process family as soon as the resources directory identity changes.
    const stopWatchingResources = watchResourceDirectory(process.resourcesPath, () => {
      pushLog('[update] application resources directory changed; stopping candidate\n')
      mainWindow?.hide()
      void finishApplicationShutdown().then(
        () => app.exit(1),
        (error) => {
          pushLog(`[update] candidate shutdown failed: ${String(error)}\n`)
          app.exit(1)
        }
      )
    })
    app.once('quit', stopWatchingResources)
    const config = resolveProductConfig(pushLog)
    const identity = {
      uid: userInfo().uid,
      application: applicationBundle(app.getPath('exe')),
      bundleId: config.bundleId,
      build: config.buildNumber,
    }
    let observed: ReturnType<typeof observeUpdateLaunch>
    try {
      observed = observeUpdateLaunch(storageNative, coordinationRoot(), identity)
    } catch (error) {
      throw new MacStartupAdmissionError('unconfirmed', error)
    }
    updateLaunchContext = observed
    pendingUpdateLaunch = observed
    let supersededAdmission: 'superseded' | undefined
    if (observed) {
      const decision = await updater.macStartupAdmission(
        observed.context.home,
        pushLog,
        observed.context
      )
      const { admission } = decision
      if (admission === 'superseded') supersededAdmission = admission
      if (admission === 'exit') {
        throw new MacStartupAdmissionError(decision.status ?? 'unconfirmed', decision.cause)
      }
    }
    const restored = observed
      ? restoreUpdateLaunch(
          storageNative,
          coordinationRoot(),
          {
            uid: userInfo().uid,
            application: applicationBundle(app.getPath('exe')),
            bundleId: config.bundleId,
            build: config.buildNumber,
          },
          {
            home: process.env[SCHOLARSEED_HOME_ENV],
            userData: explicitUpdateProfile(process.argv),
            workspace: process.env[SCHOLARSEED_DEFAULT_WORKSPACE_ENV],
          },
          observed,
          supersededAdmission
        )
      : null
    if (restored) {
      restoreUpdateDebugPort(app.commandLine, restored.context)
      app.setPath('userData', restored.context.userData)
      process.env[SCHOLARSEED_HOME_ENV] = restored.context.home
      process.env[SCHOLARSEED_DEFAULT_WORKSPACE_ENV] = restored.context.workspace
      completeUpdateLaunch = restored.complete
    }
  }
  // proposal 112：home 注入必须是主进程第一条副作用，早于任何 desktopHome() 消费者
  // （logWindowLifecycle/resolveDeviceInfo/isFirstRun/resolveBackendPaths）。Windows 上
  // HKCU\Environment\SCHOLARSEED_HOME 已环境化进 process.env，参与这次启动的一次选择；
  // mac/dev 走 userData 指针，必须在此解析并钉进 env，否则后续消费者读到默认 home。
  const credentialProfile = resolveProductConfig(pushLog).credentialProfile
  const storageSelection = selectStorage(credentialProfile.sessionNamespace, storageNative)
  if (updateLaunchContext && storageSelection.home !== updateLaunchContext.context.home)
    throw new Error('Mac update storage selection changed before admission')
  macStartupDecision = await updater.macStartupAdmission(
    storageSelection.home,
    pushLog,
    updateLaunchContext?.context
  )
  if (macStartupDecision.admission === 'exit') {
    throw new MacStartupAdmissionError(
      macStartupDecision.status ?? 'unconfirmed',
      macStartupDecision.cause
    )
  }
  startupAdmissionResolved = true
  coordinationReclamation.run('startup')
  publishStorage(storageSelection)
  configureCredentialProvider(credentialProfile, storageSelection.sessionData)
  logWindowLifecycle(
    `[startup] application version=${clientVersion(app.getVersion(), resolveProductConfig(pushLog).buildNumber)}\n`
  )

  function handleProtocolUrl(url: string): void {
    if (windowsNotifications?.activate(url)) return
    const attentionId = notificationAttentionId(url)
    if (attentionId) {
      activateAttention(attentionId)
      return
    }
    // Defer a valid account callback until the main window is available.
    if (parseCallbackUrl(url)) {
      deliverDesktopCallback(url)
      return
    }
  }

  const initialNotificationUrl = findNotificationUrl(process.argv)
  if (initialNotificationUrl)
    pendingAttentionId = notificationAttentionId(initialNotificationUrl) ?? null
  const initialProtocolUrl = findCallbackUrl(process.argv)
  const initialCallbackTiming = findCallbackTiming(process.argv, initialProtocolUrl)
  if (initialProtocolUrl)
    logWindowLifecycle(callbackTimingLine(initialProtocolUrl, 'argv', initialCallbackTiming))
  if (initialProtocolUrl) pendingProtocolUrl = initialProtocolUrl

  function callbackStateOf(url: string): string {
    return handoffFingerprint(parseCallbackUrl(url)?.state ?? '')
  }

  function handoffInboxDeps(): HandoffInboxDependencies {
    return {
      home: () => storageSelection.home,
      log: logWindowLifecycle,
      publish: writePrivateRecord,
    }
  }

  const notificationInboxDeps: HandoffInboxDependencies = {
    publish: writePrivateRecord,
    home: () => storageSelection.userData,
    log: logWindowLifecycle,
  }

  /** 主实例定时消费收件箱：二次实例停进来的回调在这里回到正常深链路径。 */
  function startHandoffInboxDrain(): void {
    const timer = setInterval(() => {
      drainInbox(handoffInboxDeps(), (url, timing) => {
        logWindowLifecycle(callbackTimingLine(url, 'inbox', timing))
        handleProtocolUrl(url)
      })
      if (windowsNotifications)
        drainInbox(notificationInboxDeps, (url) => {
          handleProtocolUrl(url)
        })
    }, INBOX_DRAIN_INTERVAL_MS)
    timer.unref()
  }

  // 注册为 scholarseed:// 协议的默认处理程序 (需要在 ready 之前请求单例锁)
  // Interactive development uses isolated userData profiles, not a lock bypass.
  // OS callbacks lack the Vite environment and must reach the existing profile's
  // process before attempting a standalone renderer/backend bootstrap.
  const singleInstanceLockRequired = requiresSingleInstanceLock(headless)
  const gotTheLock = !singleInstanceLockRequired || app.requestSingleInstanceLock()
  if (!gotTheLock) {
    // 87498884：取锁失败不等于这次登录可以静默作废。Windows 提权主实例 + UIPI 会让
    // second-instance 永不触发，argv 里的回调此前随 app.quit() 一起消失且零痕迹。
    // 退出前把回调停进 home 级收件箱，由持锁主实例取回；停不进去也要留下账。
    if (initialNotificationUrl && windowsNotifications) {
      const parked = parkCallbackUrl(notificationInboxDeps, initialNotificationUrl)
      logWindowLifecycle(`[notification] activation ${parked} for current profile\n`)
    }
    if (initialProtocolUrl) {
      const parked = parkCallbackUrl(handoffInboxDeps(), initialProtocolUrl, initialCallbackTiming)
      logWindowLifecycle(
        `[shell] single-instance lock held by another instance; callback ` +
          `${parked === 'parked' ? 'parked in handoff inbox' : 'NOT parked, inbox unavailable'}` +
          ` (state=${callbackStateOf(initialProtocolUrl)})\n`
      )
    } else if (!initialNotificationUrl) {
      logWindowLifecycle(
        '[shell] single-instance lock held by another instance; no callback in argv\n'
      )
    }
    app.quit()
    return
  } else {
    // Windows/Linux: 第二实例携带 URL Scheme 参数
    if (singleInstanceLockRequired) {
      app.on('second-instance', (_event, argv) => {
        const notificationUrl = findNotificationUrl(argv)
        if (notificationUrl) {
          handleProtocolUrl(notificationUrl)
          return
        }
        const url = findCallbackUrl(argv)
        if (url) {
          logWindowLifecycle(
            callbackTimingLine(url, 'second_instance', findCallbackTiming(argv, url))
          )
          handleProtocolUrl(url)
        } else {
          revealMainWindow('second instance')
        }
      })
    }

    // macOS: 应用已运行时收到 URL Scheme 调用
    app.on('open-url', (event, url) => {
      event.preventDefault()
      if (parseCallbackUrl(url)) logWindowLifecycle(callbackTimingLine(url, 'open_url', null))
      handleProtocolUrl(url)
    })

    if (storageSelection.legacyHome) {
      const transferred = await migrateLegacyHome(
        storageNative,
        coordinationRoot(),
        storageSelection.legacyHome,
        storageSelection.home
      )
      if (transferred)
        pushLog(
          `[shell] legacy transfer committed files=${transferred.files} resumed=${transferred.resumed}; legacy source retired=${transferred.retired}\n`
        )
    }
    const storageStartup = desktopStorage()

    app
      .whenReady()
      .then(() => {
        if (toastNative && app.isPackaged) {
          try {
            const result = cleanupNotificationShortcut(
              toastNative.programs(),
              applicationExecutable(app),
              {
                readShortcutLink: (path) => ({
                  ...shell.readShortcutLink(path),
                  appUserModelId: toastNative.shortcutId(path),
                }),
              }
            )
            pushLog(`[notification] legacy shortcut ${result}`)
          } catch (error) {
            pushLog(`[notification] legacy shortcut cleanup failed: ${String(error)}`)
          }
        }
        installApplicationMenu(Boolean(process.env['ELECTRON_RENDERER_URL']) && !headless)
        let protocolRegistered: boolean
        let protocolDefault: boolean
        if (process.defaultApp || process.platform === WINDOWS_PLATFORM) {
          // 开发模式需要传递脚本路径
          const executable = applicationExecutable(app)
          const arguments_ = protocolClientArguments(
            process.platform,
            Boolean(process.defaultApp),
            app.getAppPath(),
            storageStartup.userData
          )
          protocolRegistered = app.setAsDefaultProtocolClient(
            NOTIFICATION_PROTOCOL,
            executable,
            arguments_
          )
          protocolDefault =
            process.platform === WINDOWS_PLATFORM && app.isPackaged
              ? app.isDefaultProtocolClient(NOTIFICATION_PROTOCOL, executable, arguments_)
              : app.isDefaultProtocolClient(NOTIFICATION_PROTOCOL)
        } else {
          protocolRegistered = app.setAsDefaultProtocolClient(NOTIFICATION_PROTOCOL)
          protocolDefault = app.isDefaultProtocolClient(NOTIFICATION_PROTOCOL)
        }
        logWindowLifecycle(
          `[shell] protocol ${NOTIFICATION_PROTOCOL} registration=${protocolRegistered} default=${protocolDefault} executable=${applicationExecutable(app)}\n`
        )
        logWindowLifecycle(`[shell] process integrity=${processIntegrityLevel()}\n`)
        return bootstrap().then(() => {
          if (!appQuitting) startHandoffInboxDrain()
          void connectSetupExit().catch((error) =>
            pushLog(`[setup] endpoint unavailable: ${String(error)}\n`)
          )
          void connectDevelopmentControl().catch(() =>
            pushLog('[dev] private development control unavailable\n')
          )
        })
      })
      .catch((e) => {
        if (!startupAdmissionResolved)
          return recoverStartupAdmission(e, headless, pushLog, pendingUpdateLaunch !== null)
        reportStartupFailure(startupFailureTitle(), String(e))
      })
  }

  app.on('window-all-closed', () => {
    logWindowLifecycle(`[shell] all windows closed quitting=${appQuitting}\n`)
    // On macOS the process stays resident after the last window closes.  Keeping
    // its owned backend alive lets a later Dock activation reopen the same app
    // instead of pointing a fresh window at the dead old localhost port.
    if (process.platform !== MACOS_PLATFORM) app.quit()
  })

  let backendQuitPending = false
  let logsQuitPending = false
  let logsQuitFinished = false
  const PREPARATION_QUIT_TIMEOUT_MS = 15_000
  // Electron can emit a late error after its update has been superseded.
  // Keep its error event handled; only the active installation can revoke readiness.
  autoUpdater.on('error', (error) => {
    pushLog(`[update] Electron updater error: ${redactDiagnosticError(error)}\n`)
  })
  updater.onActiveMacUpdateFailure(() => {
    if (!updater.macHandoffCommitted()) return
    const installationRequested =
      updateRestartRequested || macShutdownReady || updater.macInstallationRequested()
    setUpdateInstallationInProgress(false)
    publishUpdateSnapshot({
      ...currentUpdateSnapshot(),
      phase: 'failed',
      installation: undefined,
      installStage: undefined,
      errorFallback: installationRequested ? 'activation_recovery_required' : 'preparation_failed',
      errorOrigin: installationRequested ? 'install' : 'preparation',
    })
    if (updateRestartRequested)
      reportStartupFailure(
        startupFailureTitle(),
        mainLocalization().getFixedT(null, 'account')('update.activationRecoveryRequired')
      )
    else queueMicrotask(armBackgroundUpdateCheck)
  })
  autoUpdater.on('before-quit-for-update', () => {
    // No asynchronous work can be delayed by this non-cancellable notification.
    appQuitting = true
    browserVaultIpc?.lock()
    browserVault?.lock()
  })
  app.on('before-quit', (event) => {
    runtimePreparation?.abort()
    const committing =
      !updateRestartRequested && !updater.macHandoffCommitted() ? macInstallCommit : null
    if (committing) updateInstallAbort?.abort()
    browserVaultIpc?.lock()
    browserVault?.lock()
    const blockedMs =
      updateInstallBlockingSince === null ? 0 : Date.now() - updateInstallBlockingSince
    logWindowLifecycle(
      `[shell] before quit installing=${updateInstallationInProgress} restarting=${updateRestartRequested} blockedMs=${blockedMs}\n`
    )
    if (
      updateInstallationInProgress &&
      !updateRestartRequested &&
      !committing &&
      blockedMs < UPDATE_INSTALL_QUIT_BLOCK_CAP_MS
    ) {
      event.preventDefault()
      mainWindow?.hide()
      pushLog('[update] close requested during staged installation; continuing in background\n')
      return
    }
    if (updateInstallationInProgress && !updateRestartRequested && !committing) {
      pushLog('[update] quit block cap reached; allowing quit despite staged installation\n')
    }
    if (!backendQuitFinished) {
      event.preventDefault()
      appQuitting = true
      if (!backendQuitPending) {
        backendQuitPending = true
        const updatesWereStopped = backgroundUpdateTimerStopped
        void Promise.resolve(committing)
          .then(
            () => undefined,
            (error) => pushLog(`[update] activation stopped during quit: ${String(error)}\n`)
          )
          .then(() => preferenceQuiescence.prepare())
          .then(async () => {
            if (!updateRestartRequested && updatePreparation.running) {
              backgroundUpdateTimerStopped = true
              if (backgroundUpdateTimer) clearTimeout(backgroundUpdateTimer)
              backgroundUpdateTimer = null
              let timer: ReturnType<typeof setTimeout> | undefined
              const deadline = new Promise<void>((resolve) => {
                timer = setTimeout(resolve, PREPARATION_QUIT_TIMEOUT_MS)
              })
              try {
                await Promise.race([updatePreparation.stop(), deadline])
              } finally {
                clearTimeout(timer)
              }
            }
            return finishApplicationShutdown()
          })
          .then(
            () => {
              backendQuitFinished = true
              setImmediate(() => app.quit())
            },
            (error: unknown) => {
              backendQuitPending = false
              appQuitting = false
              if (windowsUpdateMaintenanceActive || macUpdateMaintenanceActive) {
                preferenceQuiescence.allowInteraction()
                publishUpdateSnapshot({
                  ...currentUpdateSnapshot(),
                  phase: 'failed',
                  installation: undefined,
                  installStage: undefined,
                  errorFallback: 'activation_recovery_required',
                  errorOrigin: 'install',
                })
              } else {
                preferenceQuiescence.resume()
              }
              backgroundUpdateTimerStopped = updatesWereStopped
              armBackgroundUpdateCheck()
              if (!startupScreen) revealMainWindow('shutdown preparation failed')
              logWindowLifecycle(
                `[shell] shutdown preparation failed; quit withheld: ${String(error)}\n`
              )
              reportStartupFailure(
                mainLocalization().getFixedT(null, 'foundation')('preferences.quitFailed'),
                mainLocalization().getFixedT(null, 'foundation')('preferences.quitRecovery')
              )
            }
          )
      }
    }
  })

  app.on('will-quit', (event) => {
    developmentControl?.close()
    backgroundUpdateTimerStopped = true
    if (backgroundUpdateTimer) clearTimeout(backgroundUpdateTimer)
    backgroundUpdateTimer = null
    if (logsQuitFinished) return
    event.preventDefault()
    if (logsQuitPending) return
    logsQuitPending = true
    logWindowLifecycle('[shell] will quit; draining log writes\n')
    void Promise.all([
      windowDiagnostics?.end() ?? windowLifecycleLog?.end(),
      updater.closeUpdateLog(),
    ])
      .then(() => closeDesktopPersistence())
      .then(() => {
        logsQuitFinished = true
        // Let Electron finish processing the cancelled will-quit event first.
        // An already settled log drain can otherwise re-enter quit too early.
        setImmediate(() => app.quit())
      })
      .catch((error) => {
        console.error('[shell] persistence drain failed; exit remains blocked', error)
      })
  })
}

const componentCheckIndex = process.argv.indexOf(COMPONENT_CHECK_ARGUMENT)
if (componentCheckIndex >= 0) {
  void runComponentCheck(process.argv[componentCheckIndex + 1] ?? '').then(
    (ok) => app.exit(ok ? 0 : 1),
    (error) => {
      console.error(String(error))
      app.exit(2)
    }
  )
} else
  void startDesktop().catch((error) => {
    if (!startupAdmissionResolved) {
      void recoverStartupAdmission(error, headless, pushLog, pendingUpdateLaunch !== null)
      return
    }
    reportStartupFailure(
      startupFailureTitle(),
      error instanceof StorageConfigError ? storageFailureMessage(error.path) : String(error)
    )
  })

app.on('ready', (_event, launchInfo) => {
  if (process.platform === MACOS_PLATFORM) {
    const attentionId = notificationLaunchAttentionId(launchInfo)
    if (attentionId) pendingAttentionId = attentionId
  }
  const revoke = () => {
    browserVaultIpc?.lock()
    browserVault?.lock()
  }
  powerMonitor.on('resume', async () => {
    if (!backend?.proc || backend.stopping || appQuitting) return
    try {
      await backendUpdateControl(backend).systemResumed()
    } catch (error) {
      pushLog(`[shell] backend system resume unavailable: ${String(error)}\n`)
    }
  })
  powerMonitor.on('lock-screen', revoke)
  powerMonitor.on('suspend', revoke)
  powerMonitor.on('user-did-resign-active', revoke)
})

app.on('will-quit', () => {
  if (desktopHandoff.isBusy()) desktopHandoff.cancel()
  desktopReminders?.stop()
  windowsNotifications?.dispose(true)
})
