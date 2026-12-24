import { app } from "./app"
import { chat } from "./chat"
import { common } from "./common"
import { components } from "./components"
import { desktop } from "./desktop"
import { models } from "./models"
import { panel } from "./panel"
import { shared } from "./shared"

export const korean = { ...common, ...app, ...components, ...models, ...chat, ...panel, ...shared, ...desktop }
/** The catalog by the part of the app each file covers. */
export const koreanParts = { common, app, components, models, chat, panel, shared, desktop }
export { serviceKorean } from "./service"
