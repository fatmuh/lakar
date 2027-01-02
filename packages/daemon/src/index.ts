export const PACKAGE = '@lakar/daemon';
export {
  loadConfig,
  parseFlatToml,
  defaultConfigPath,
  defaultPexelsKeyFile,
  HOST,
  DEFAULT_PORT,
  RENDER_PAGES_DEFAULT,
  RENDER_PAGES_MAX,
  RENDER_PAGES_MIN,
  EXPORT_DEADLINE_DEFAULT_MS,
  BROWSER_CHANNELS,
  WORKSPACE_TOKEN_MIN,
  isLoopbackHost,
  assertBindAllowed,
  type BrowserChannel,
  type DaemonConfig,
} from './config.js';
export { HEALTHZ_PATH, DESKTOP_ONLY_ROUTES, bearerToken, tokenMatches, connectHost, registerWorkspaceAuth, registerCloudGate } from './cloud.js';
export { buildServer, STATUS_SESSIONS_MAX, type Daemon, type BuildOptions } from './server.js';
export { RenderPool, BrowserLaunchError, type Lease, type PoolOptions } from './pool.js';
export { INSPECT_MAX_BYTES, inspectFit, locateNode } from './inspect.js';
export {
  ChromiumRenderer,
  RENDER_MODULE_PATH,
  RENDER_DIST_DIR,
  DAEMON_BROWSER_ARGS,
  RENDER_PAGE_BOOTSTRAP_JS,
  RENDER_PAGE_CSP,
  RENDER_PAGE_HTML,
  renderRequestAllowed,
  readMediabunnyBundle,
  MEDIABUNNY_BUNDLE_PATH,
  BROWSER_NOT_FOUND,
  LINUX_SYSTEM_CHROMIUM,
  browserCandidates,
  launchSystemBrowser,
  type BrowserCandidate,
} from './chromium.js';
export { FontRegistry, FONT_PACKAGES, type FontFamilyEntry } from './fonts.js';
export { assetType, fontType, rasterType, readAsset, writeFontAsset, writeAsset, readAssetMeta, imageSize, type AssetMeta } from './assets.js';
export { PhotoService, type PhotoServiceOptions, type PhotoStatus, type SearchResponse } from './photos/service.js';
export { SafeNet, NetError, isBlockedIp, DEFAULT_ALLOWLIST, type HostAllowlist, type SafeNetOptions } from './photos/net.js';
export { DocStore } from './store.js';
export { ASSET_UPLOAD_MAX, BOARD_PRESETS, SLUG_MAX, registerFileRoutes, slugify, withSuffix, type FileRoutesOptions } from './files.js';
export { FOLDER_ID_PATTERN, FOLDER_NAME_MAX, FOLDERS_FILE, FolderStore, folderName, memberOf, newFolderId, type Folder } from './folders.js';
export { EXPORT_OUT_OF_TIME_HEADER, EXPORT_UNFINISHED_HEADER, contentDisposition, encodeUnfinishedRows, exportFileName, registerExportRoutes, safeFileName, type ExportRoutesOptions, type UnfinishedExportRow } from './export.js';
export { FocusStore, registerFocusRoutes, type FocusRoutesOptions } from './focus.js';
export { VIEWER_DIST_DIR, registerViewerRoutes, type ViewerDocSummary, type ViewerHistoryEntry } from './viewer.js';
export {
  ACTIVITY_HEARTBEAT_MS,
  ACTIVITY_RING_MAX,
  ActivityBus,
  ORIGIN_HEADER,
  TOOL_ROUTES,
  registerActivityHooks,
  type ActivityCall,
  type ActivityEvent,
  type AuthEvent,
  type BusEvent,
  type CloudAuthState,
  type ChangeEvent,
  type ChangeKind,
  type DocChange,
  type DocOpenRequest,
  type OpenTabEvent,
  type ActivitySession,
  type CallStatus,
  type CallSummary,
  type CallMutation,
} from './events.js';
export { DEFAULT_MCP_ENTRY, registerConnectionRoutes, resolveMcpEntry, resolveMcpNode, type ConnectionsInfo, type McpServerConfig } from './connections.js';
export { SESSION_FILE, SessionStore, cloudAuth, cloudBase, DEFAULT_CLOUD_URL, cloudProviders, cloudUserOf, CLOUD_AUTH_TIMEOUT_MS, type CloudSession, type CloudUser } from './session.js';
export { ONBOARDING_FILE, OnboardingStore, type EffectiveSignin, type OnboardingSignin, type OnboardingState, type OnboardingVia } from './onboarding.js';
export { registerAuthRoutes, type AuthRoutesOptions } from './auth.js';
export {
  registerHarnessRoutes,
  stripJsonComments,
  HARNESS_IDS,
  type HarnessDeps,
  type HarnessFormat,
  type HarnessInfo,
  type HarnessResult,
  type HarnessResultState,
  type HarnessRevealResult,
  type HarnessRevertResult,
  type HarnessRoutesOptions,
  type HarnessState,
} from './harnesses.js';
export { startDaemon, type RunningDaemon, type StartOptions } from './start.js';
export { VIDEO_DEFAULT_DURATION_SECONDS, VIDEO_DEFAULT_FPS, VIDEO_DURATION_MAX_SECONDS, VIDEO_DURATION_MIN_SECONDS, VIDEO_FORMATS, VIDEO_FPS_MAX, VIDEO_FPS_MIN, VideoFormatSchema, VideoTimingShape, videoBitrate, videoLeaseTimeoutMs, videoSettings } from './video.js';
export { FileTransport, type FileTransportOptions } from './file-transport.js';
export { DocTransport, applySeeded, type CommitBuild, type CommitPayload, type DocCommitOutcome, type DocTransportBackend, type DocTransportOptions } from './doc-transport.js';
export { RoomClient, maskToken, sanitizePeerName, type RoomClientHooks, type RoomClientOptions, type RoomFatal, type RoomPeer, type ServerMessage } from './room-client.js';
export { RoomAssets, assetRefs, type RoomAssetsOptions, type Unshared } from './room-assets.js';
export { RoomRegistry, roomCall, type RoomEntry, type RoomJoinResult, type RoomRegistryOptions, type RoomSummary } from './rooms.js';
export { IconCatalog } from '@lakar/icons';
