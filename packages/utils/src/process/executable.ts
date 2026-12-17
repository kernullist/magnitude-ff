import { accessSync, constants, statSync } from "node:fs"
import { delimiter, extname, resolve } from "node:path"

const DEFAULT_PATHEXT = ".COM;.EXE;.BAT;.CMD"

/**
 * Whether `candidate` is an existing file runnable on `platform` without invoking it.
 */
export const isExecutableFile = (
  candidate: string,
  platform: string = process.platform,
): boolean => {
  try {
    accessSync(candidate, platform === "win32" ? constants.F_OK : constants.X_OK)
    return statSync(candidate).isFile()
  } catch {
    return false
  }
}

/**
 * Resolve an installed executable without invoking a shell or starting it.
 * Windows only launches files with a PATHEXT extension, so an extensionless sibling
 * such as npm's POSIX shim is never a Windows installation.
 */
export const findExecutable = (
  name: string,
  searchPath: string,
  platform: string = process.platform,
  pathext: string | undefined = process.env.PATHEXT,
): string | undefined => {
  const windows = platform === "win32"
  const suffixes = windows
    ? [...(extname(name) === "" ? [] : [""]), ...(pathext ?? DEFAULT_PATHEXT).split(";").filter(Boolean)]
    : [""]
  for (const directory of searchPath.split(windows ? ";" : delimiter).filter(Boolean)) {
    for (const suffix of suffixes) {
      const candidate = resolve(directory, `${name}${suffix}`)
      if (isExecutableFile(candidate, platform)) return candidate
    }
  }
  return undefined
}

/**
 * Resolve `name` against an environment's own `PATH` and `PATHEXT`, which Windows names
 * without regard to case (`Path` is the usual spelling there).
 */
export const findExecutableInEnvironment = (
  name: string,
  environment: Readonly<Record<string, string | undefined>>,
  platform: string = process.platform,
): string | undefined => {
  const variable = (key: string) => platform === "win32"
    ? Object.entries(environment).find(([candidate]) => candidate.toUpperCase() === key)?.[1]
    : environment[key]
  return findExecutable(name, variable("PATH") ?? "", platform, variable("PATHEXT"))
}
