import { useState } from "react"
import { Cause, Option } from "effect"
import { Result, useAtomSet, useAtomValue } from "@effect-atom/atom-react"
import { FolderPlusIcon } from "@phosphor-icons/react"
import { shownModelLocationPaths, unreadableModelLocationMessage, useAgentClient, t } from "@magnitudedev/client-common"
import type { AutomaticModelLocationKind, ModelLocation, ModelLocationKind } from "@magnitudedev/sdk"
import { Button } from "./ui/button"
import { Switch } from "./ui/switch"
import { ErrorNotice, type NoticeContent } from "./error-notice"
import { SettingsRow } from "./settings-row"
import { SkeletonLine } from "./page-skeletons"
import { FolderPicker, choosePath, useNativeOpenPath } from "./folder-picker"
import { modelLocationErrorNotice } from "./candidate-errors"

const locationName = (kind: ModelLocationKind): string =>
  ({ HuggingFaceCache: t("Hugging Face cache"), LmStudio: "LM Studio", LlamaCpp: "llama.cpp", Ollama: "Ollama", Folder: t("Folder") })[kind]

const folderName = (path: string) => path.split(/[\\/]/).filter(part => part.length > 0).at(-1) ?? path

const folderCount = (count: number) => count === 1 ? t("1 folder") : t("{count} folders", { count })

/** "Hugging Face cache, LM Studio · 1 folder": the automatic locations found and on, then how many folders are added. */
export const modelLocationsSummary = (locations: readonly ModelLocation[]): string => {
  const automatic = locations.flatMap(location => location.kind !== "Folder" && location.state === "Found" && location.enabled ? [locationName(location.kind)] : [])
  const folders = locations.filter(location => location.kind === "Folder").length
  const parts = [...(automatic.length > 0 ? [automatic.join(", ")] : []), ...(folders > 0 ? [folderCount(folders)] : [])]
  return parts.length > 0 ? parts.join(" · ") : t("Magnitude isn’t looking anywhere else for models")
}

const pathText = "block truncate text-xs text-slate-500"
const sectionHeading = "font-heading text-sm font-semibold"
const listClass = "divide-y divide-slate-200 rounded-lg border border-slate-200 dark:divide-slate-750 dark:border-slate-750"
const rowClass = "flex items-center gap-3 px-3 py-2"

/** The directories a location row lists, each marked when Magnitude can't read it or it isn't there. */
const locationPaths = (location: ModelLocation) => shownModelLocationPaths(location).map(({ path, state }) =>
  <span key={path} className={pathText} title={path}>{state === "Found" ? path : `${state === "Unreadable" ? t("Can’t read") : t("Not found")} · ${path}`}</span>)

const unreadableHint = (location: ModelLocation) =>
  location.paths.some(({ state }) => state === "Unreadable")
  && <span className="mt-0.5 block text-xs text-orange-700 dark:text-orange-300">{unreadableModelLocationMessage(location.kind)}</span>

const folderPath = (folder: ModelLocation) => folder.paths[0].path

/**
 * Manage…: the automatic locations here with an on/off switch for each, listing every directory
 * found and any Magnitude can't read with what to do about it, the ones not found tucked away, then
 * your folders.
 */
export function ModelLocationsManager({ locations, busy, notice, onToggle, onRemove, onAdd }: {
  locations: readonly ModelLocation[]
  busy: boolean
  notice: NoticeContent | undefined
  onToggle: (kind: AutomaticModelLocationKind, enabled: boolean) => void
  onRemove: (path: string) => void
  onAdd: () => void
}) {
  const automatic = locations.flatMap(location => location.kind === "Folder" ? [] : [{ ...location, kind: location.kind }])
  const found = automatic.filter(location => location.state !== "NotFound")
  const missing = automatic.filter(location => location.state === "NotFound")
  const folders = locations.filter(location => location.kind === "Folder")
  return <div className="space-y-4">
    {notice && <ErrorNotice {...notice} />}
    <section aria-label={t("Found on this computer")} className="space-y-2">
      <h3 className={sectionHeading}>{t("Found on this computer")}</h3>
      {found.length === 0
        ? <p className="text-xs text-slate-500">{t("No other apps’ model folders were found.")}</p>
        : <ul className={listClass}>
          {found.map(location => {
            const name = locationName(location.kind)
            return <li key={location.kind} className={rowClass}>
              <span className="min-w-0 flex-1"><span className="block text-sm font-medium">{name}</span>{locationPaths(location)}{unreadableHint(location)}</span>
              <Switch aria-label={t("Look for models in {name}", { name })} checked={location.enabled} disabled={busy} onCheckedChange={checked => onToggle(location.kind, checked)} />
            </li>
          })}
        </ul>}
      {missing.length > 0 && <details className="text-xs text-slate-500">
        <summary className="cursor-pointer select-none">{t("Not found on this computer ({count})", { count: missing.length })}</summary>
        <ul className="mt-1.5 space-y-1 pl-4">
          {missing.map(location => <li key={location.kind} className="min-w-0"><span>{locationName(location.kind)}</span>
            {location.paths.map(({ path }) => <span key={path} className="block truncate" title={path}>{path}</span>)}</li>)}
        </ul>
      </details>}
    </section>
    <section aria-label={t("Your folders")} className="space-y-2">
      <div className="flex items-center justify-between gap-3">
        <h3 className={sectionHeading}>{t("Your folders")}</h3>
        <Button size="sm" variant="outline" disabled={busy} onClick={onAdd}><FolderPlusIcon />{t("Add folder…")}</Button>
      </div>
      <p className="text-xs text-slate-500">{folders.length === 0
        ? t("Add a folder of GGUF files no other app manages, such as an external drive. Files added to it later appear automatically.")
        : t("Magnitude watches these folders, so files added or deleted later appear or disappear.")}</p>
      {folders.length > 0 && <ul className={listClass}>
        {folders.map(folder => <li key={folderPath(folder)} className={rowClass}>
          <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{folderName(folderPath(folder))}</span>{locationPaths(folder)}{unreadableHint(folder)}</span>
          <Button size="sm" variant="ghost" disabled={busy} aria-label={t("Remove {name}", { name: folderPath(folder) })} onClick={() => onRemove(folderPath(folder))}>{t("Remove")}</Button>
        </li>)}
      </ul>}
    </section>
  </div>
}

/** Settings → Storage: one row summarizing where Magnitude looks, with Manage… opening the details as a view of Settings. */
export function ModelLocationsRow({ onManage }: { onManage: () => void }) {
  const client = useAgentClient()
  const locations = useAtomValue(client.Models.ListModelLocations({})).result
  return <SettingsRow label={t("Model locations")}
    hint={Result.isSuccess(locations) ? modelLocationsSummary(locations.value.locations)
      : Result.isFailure(locations) ? undefined
      : <SkeletonLine className="h-4 text-xs" width="220px" />}
    alert={Result.isFailure(locations) ? <ErrorNotice title={t("Couldn’t read model locations")} description={t("Magnitude keeps looking in the locations it already uses.")} /> : undefined}
    control={<Button size="sm" variant="outline" disabled={!Result.isSuccess(locations)} onClick={onManage}>{t("Manage…")}</Button>} />
}

/** Model locations as a view of Settings: where Magnitude looks for GGUF files, which it reads and never changes. */
export function ModelLocationsView() {
  const client = useAgentClient()
  const locations = useAtomValue(client.Models.ListModelLocations({})).result
  const setEnabled = useAtomSet(client.Models.SetModelLocationEnabled)
  const addFolder = useAtomSet(client.Models.AddModelFolder)
  const removeFolder = useAtomSet(client.Models.RemoveModelFolder)
  const toggling = useAtomValue(client.Models.SetModelLocationEnabled)
  const adding = useAtomValue(client.Models.AddModelFolder)
  const removing = useAtomValue(client.Models.RemoveModelFolder)
  const [choosing, setChoosing] = useState(false)
  const native = useNativeOpenPath()
  const chooseFolder = choosePath(native, { title: t("Add a folder of models"), defaultPath: Option.none() }, path => addFolder({ path }), () => setChoosing(true))
  const busy = toggling.waiting || adding.waiting || removing.waiting
  const notice: NoticeContent | undefined = busy ? undefined
    : Result.isFailure(adding) ? Option.match(Cause.failureOption(adding.cause), { onNone: () => ({ title: t("The folder wasn’t added") }), onSome: modelLocationErrorNotice })
    : Result.isFailure(removing) ? Option.match(Cause.failureOption(removing.cause), { onNone: () => ({ title: t("The folder wasn’t removed") }), onSome: modelLocationErrorNotice })
    : Result.isFailure(toggling) ? { title: t("The location wasn’t changed"), description: t("Try again.") }
    : undefined
  return <>
    <p className="mb-5 text-[13px] text-slate-600 dark:text-slate-400">{t("Where Magnitude looks for GGUF files. It reads them and never changes them.")}</p>
    {Result.isFailure(locations) ? <ErrorNotice title={t("Couldn’t read model locations")} description={t("Magnitude keeps looking in the locations it already uses.")} />
      : Result.isSuccess(locations) ? <ModelLocationsManager locations={locations.value.locations} busy={busy} notice={notice}
        onToggle={(kind, enabled) => setEnabled({ kind, enabled })} onRemove={path => removeFolder({ path })} onAdd={chooseFolder} />
      : <SkeletonLine className="h-4 text-xs" width="220px" />}
    <FolderPicker open={choosing} onOpenChange={setChoosing} initialPath={Option.none()} title={t("Add a folder of models")}
      description={t("Folders on the computer running Magnitude. Magnitude reads GGUF files there and never changes them.")} confirmLabel={t("Add this folder")}
      onChoose={path => addFolder({ path })} />
  </>
}
