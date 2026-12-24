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
