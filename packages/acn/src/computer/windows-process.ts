import { Option } from "effect"

const QUERY_LIMITED_INFORMATION = 0x1000
const LONGEST_PATH = 32_768

const load = () => {
  // Loaded only where it is used: `bun:ffi` opens the library when asked to.
  const { dlopen, FFIType, ptr } = require("bun:ffi") as typeof import("bun:ffi")
  const { symbols } = dlopen("kernel32.dll", {
    OpenProcess: { args: [FFIType.u32, FFIType.i32, FFIType.u32], returns: FFIType.ptr },
    QueryFullProcessImageNameW: { args: [FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
    CloseHandle: { args: [FFIType.ptr], returns: FFIType.i32 },
  })
  return { symbols, ptr }
}
let library: ReturnType<typeof load> | undefined

/** The path of a running process's program; none when it has ended or may not be asked. */
export const processExecutable = (pid: number): Option.Option<string> => {
  try {
    library ??= load()
  } catch {
    // Without a name no program is shown, so failing to learn it shows nothing.
    return Option.none()
  }
  const { symbols, ptr } = library
  const handle = symbols.OpenProcess(QUERY_LIMITED_INFORMATION, 0, pid)
  if (handle === null) return Option.none()
  try {
    const path = new Uint16Array(LONGEST_PATH)
    const length = new Uint32Array([LONGEST_PATH])
    return symbols.QueryFullProcessImageNameW(handle, 0, ptr(path), ptr(length)) === 0
      ? Option.none()
      : Option.some(Buffer.from(path.buffer, 0, length[0]! * 2).toString("utf16le"))
  } finally {
    symbols.CloseHandle(handle)
  }
}
