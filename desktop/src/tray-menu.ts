import type { OwnedServiceState } from "@magnitudedev/sdk/desktop-host"
import type { ApplicationPage, ModelTrayPresentation } from "@magnitudedev/client-common"
import { t } from "@magnitudedev/client-common/i18n"

/** The id of the model line when it shows an active model: the item a native row replaces. */
export const MODEL_STATUS_ITEM = "model-status"

interface TrayActions {
  readonly open: (page?: ApplicationPage) => void
  readonly stopModel: () => void
  readonly quit: () => void
  readonly restartUpdate: () => void
}
export const buildTrayMenu = (state: {
  readonly service: OwnedServiceState["_tag"] | "Unknown"
  readonly model: typeof ModelTrayPresentation.Type
  readonly updateReady: boolean
}, actions: TrayActions) => [
  { label: state.service === "Ready" ? t("Service running") : state.service === "Failed" || state.service === "CleanupFailed" ? t("Service needs attention") : (state.service === "Stopping" || state.service === "Stopped") ? t("Stopping Magnitude…") : t("Service starting…"), enabled: false },
  state.service === "Ready"
    ? { ...(state.model.status._tag === "Some" ? { id: MODEL_STATUS_ITEM } : {}), label: state.model.label, enabled: false }
    : { label: t("Model status unavailable"), enabled: false },
  { type: "separator" as const },
  { label: t("Open Magnitude"), click: () => actions.open() },
  { label: t("Models"), click: () => actions.open("models") },
  { label: t("Settings"), click: () => actions.open("settings") },
  ...(state.service === "Ready" && state.model.canStop ? [{ label: t("Stop Model"), click: actions.stopModel }] : []),
  { type: "separator" as const },
  ...(state.updateReady ? [{ label: t("Restart to Update"), click: actions.restartUpdate }] : []),
  { label: t("Quit Magnitude"), click: actions.quit },
]
