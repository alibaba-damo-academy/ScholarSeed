import { lstatSync, readlinkSync, realpathSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

const APPLICATIONS_DIRECTORY = '/Applications'
const TRANSLOCATION_DIRECTORY = 'AppTranslocation'

/** Finder can launch the image's signed app in place or from an App Translocation mount.
 * This locates the installed copy. The repair owner independently authenticates both apps.
 */
export function installationFromImage(
  application: string,
  applicationsDirectory = APPLICATIONS_DIRECTORY,
  deviceOf = (directory: string): number => lstatSync(directory).dev
): string | null {
  const parent = dirname(application)
  if (parent === applicationsDirectory) return null
  try {
    const translocated =
      basename(parent) === 'd' &&
      basename(dirname(dirname(parent))) === TRANSLOCATION_DIRECTORY &&
      /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(basename(dirname(parent)))
    if (!translocated) {
      const shortcut = join(parent, basename(applicationsDirectory))
      if (readlinkSync(shortcut) !== applicationsDirectory) return null
    }
    // A copied Applications shortcut on the same volume is ordinary app startup.
    const outsideMount = translocated ? dirname(dirname(parent)) : dirname(parent)
    if (deviceOf(parent) === deviceOf(outsideMount)) return null
    const installed = join(applicationsDirectory, basename(application))
    if (!lstatSync(installed).isDirectory() || realpathSync.native(installed) !== installed)
      return null
    return installed
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EINVAL') return null
    throw error
  }
}
