// Shared browser constants. No framework or DOM access in this module.
const NS = 'sideask'
const SHORTCUT_ID = 'sideask.toggle'
const STORAGE_KEY = 'dsh.sideask.preferences.v1'
const REGISTRY_KEY = 'dsh.sideask.history.v1'
// The Host half registers this existing directory as the 摘问 Workspace.
// Workspace membership is cwd-based in DSH, so new side Sessions must run
// here to be grouped beside ordinary project Sessions.
const WORKSPACE_DIR = 'dsh-sideask-workspace'
const WORKSPACE_WAIT_MS = 1600
const PAGE_MESSAGES = 500
const MAX_ERROR_TEXT = 320
// The header close button and closing shortcut play a bounded, non-interactive
// shrink cue (280ms) before hiding. The sidebar launcher remains immediate.
const CLOSE_ANIMATION_MS = 280
const CLOSE_CUE_MS = 320
// Service dependencies that must be available before the plugin can register.
const CLIENT_INJECT = ['slots', 'locale', 'sessions', 'shortcuts', 'remote', 'remote.session', 'remote.models', 'workspaces']
module.exports = { NS, SHORTCUT_ID, STORAGE_KEY, REGISTRY_KEY, WORKSPACE_DIR, WORKSPACE_WAIT_MS, PAGE_MESSAGES, MAX_ERROR_TEXT, CLOSE_ANIMATION_MS, CLOSE_CUE_MS, CLIENT_INJECT }
