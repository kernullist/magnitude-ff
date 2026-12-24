import type { MenuItemConstructorOptions } from "electron"
import { t } from "@magnitudedev/client-common/i18n"
import type { Page } from "./desktop-rpc"

export const buildApplicationMenu = (platform: NodeJS.Platform, actions: {
  readonly open: (page: Page) => void
  readonly quit: () => void
  readonly commandLine?: { readonly install: () => void; readonly remove: () => void }
}): MenuItemConstructorOptions[] => {
  const quit = { label: t("Quit Magnitude"), accelerator: "CmdOrCtrl+Q", click: actions.quit }
  return [
    platform === "darwin"
      ? { label: "Magnitude", submenu: [
        { label: t("About Magnitude"), role: "about" }, { type: "separator" },
        { label: t("Settings…"), accelerator: "CmdOrCtrl+,", click: () => actions.open("settings") },
        ...(actions.commandLine ? [{ label: t("Command-line Tool"), submenu: [
          { label: t("Install magnitude Command…"), click: actions.commandLine.install },
          { label: t("Remove magnitude Command…"), click: actions.commandLine.remove },
        ] }] : []),
        { type: "separator" }, quit,
      ] }
      : { label: t("File"), submenu: [quit] },
    { label: t("Edit"), submenu: [{ label: t("Undo"), role: "undo" }, { label: t("Redo"), role: "redo" }, { type: "separator" }, { label: t("Cut"), role: "cut" }, { label: t("Copy"), role: "copy" }, { label: t("Paste"), role: "paste" }, { label: t("Select All"), role: "selectAll" }] },
    { label: t("View"), submenu: [
      { label: t("Models"), click: () => actions.open("models") },
      { label: t("Chat"), click: () => actions.open("chat") },
      { label: t("Connections"), click: () => actions.open("connections") },
      { label: t("Usage"), click: () => actions.open("usage") },
      { label: t("Settings"), click: () => actions.open("settings") },
    ] },
    { label: t("Window"), submenu: [{ label: t("Minimize"), role: "minimize" }, { label: platform === "darwin" ? t("Close Window") : t("Close"), role: "close" }] },
  ]
}

export interface ContextMenuInput {
  readonly isEditable: boolean
  readonly selectionText: string
  readonly linkURL: string
  readonly misspelledWord: string
  readonly dictionarySuggestions: ReadonlyArray<string>
  readonly editFlags: {
    readonly canUndo: boolean
    readonly canRedo: boolean
    readonly canCut: boolean
    readonly canCopy: boolean
    readonly canPaste: boolean
    readonly canSelectAll: boolean
  }
  readonly hasClipboardImage?: boolean
}

export const buildContextMenu = (params: ContextMenuInput, actions: {
  readonly replaceMisspelling: (word: string) => void
  readonly addToDictionary: (word: string) => void
  readonly copyText: (text: string) => void
}): MenuItemConstructorOptions[] => {
  const items: MenuItemConstructorOptions[] = []
  if (params.isEditable) {
    if (params.misspelledWord) {
      for (const suggestion of params.dictionarySuggestions) {
        items.push({ label: suggestion, click: () => actions.replaceMisspelling(suggestion) })
      }
      if (params.dictionarySuggestions.length > 0) items.push({ type: "separator" })
      items.push({ label: t("Add to Dictionary"), click: () => actions.addToDictionary(params.misspelledWord) })
      items.push({ type: "separator" })
    }
    items.push(
      { role: "undo", enabled: params.editFlags.canUndo },
      { role: "redo", enabled: params.editFlags.canRedo },
      { type: "separator" },
      { role: "cut", enabled: params.editFlags.canCut },
      { role: "copy", enabled: params.editFlags.canCopy },
      { role: "paste", enabled: params.editFlags.canPaste || Boolean(params.hasClipboardImage) },
      { type: "separator" },
      { role: "selectAll", enabled: params.editFlags.canSelectAll },
    )
    return items
  }
  if (params.selectionText.length > 0 && params.editFlags.canCopy) {
    items.push({ role: "copy" })
  }
  if (/^(https?:\/\/|mailto:)/i.test(params.linkURL)) {
    items.push({ label: t("Copy Link"), click: () => actions.copyText(params.linkURL) })
  }
  return items
}
