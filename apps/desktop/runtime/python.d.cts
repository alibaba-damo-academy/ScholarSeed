export const SKILL_PYTHON_COMMAND: string
export const BRIDGE_COMMAND: string
export const BRIDGE_MODULE: string
export function pythonExecutablePath(python: string, platform?: string): string
export function skillPythonLauncherPath(directory: string, platform?: string): string
export function bridgeLauncherPath(directory: string, platform?: string): string
export function writeSkillPythonLauncher(directory: string, python: string, platform?: string): string
export function writeBridgeLauncher(directory: string, python: string, platform?: string): string

export const WINDOWS_PYTHON_BOOTSTRAP: string
