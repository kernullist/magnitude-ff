import { useState } from "react"
import { ArrowUpRightIcon, CaretDownIcon } from "@phosphor-icons/react"
import { CopyCommand } from "./copy-command"
import { exampleRequest } from "./example-request"
import { t } from "@magnitudedev/client-common"
import { rich } from "../lib/rich"

/** The inference API for other apps; from another device it describes the key that device must send. */
export function OtherApps({ origin, model, platform, remote = false, networkAccess = false, onOpenSettings }: {
  origin: string
  model: string | undefined
  platform: string
  remote?: boolean
  networkAccess?: boolean
  onOpenSettings: () => void
}) {
  const [protocol, setProtocol] = useState<"OpenAI" | "Anthropic">("OpenAI")
  const [example, toggle] = useState(false)
  const urls = { OpenAI: origin + "/inference/v1", Anthropic: origin + "/inference/anthropic" }
  const docs = "https://docs.magnitude.dev/integrations/other-agents"
  return (
    <section className="workspace-api" aria-label={t("Manual setup")}>
      <div className="workspace-sectionhead">
        <h2>{t("Manual setup")}</h2>
        <a href={docs} target="_blank" rel="noreferrer">
          {t("Learn more")} <ArrowUpRightIcon size={13} />
        </a>
      </div>
      <div className="workspace-api-body">
        <div className="workspace-protocols">
          {(["OpenAI", "Anthropic"] as const).map((p) => (
            <button key={p} aria-pressed={p === protocol} onClick={() => setProtocol(p)}>
              {t("{name} compatible", { name: p })}
            </button>
          ))}
        </div>

        <div className="workspace-endpoints">
          <div className="workspace-endpoint">
            <h3>{t("Base URL")}</h3>
            <CopyCommand key={protocol} label={t("Copy {name} base URL", { name: protocol })} command={urls[protocol]} />
          </div>
        </div>
        <div className="workspace-api-help">
          <span>
            {rich(remote ? "Send the Network access key · Copy the key from Network access in {settings}" : networkAccess ? "Any API key works · Other devices use the address and API key under Network access in {settings}" : "Any API key works · {settings}",
              { settings: <button onClick={onOpenSettings}>{remote || networkAccess ? t("Settings") : t("Network access in Settings")}</button> })}
          </span>
          {protocol === "OpenAI" && (
            <button aria-expanded={example} onClick={() => toggle(!example)}>
              {t("Example request")}
              <CaretDownIcon size={13} />
            </button>
          )}
        </div>
        {example && protocol === "OpenAI" && (
          <CopyCommand
            multiline
            command={exampleRequest(urls.OpenAI, model ?? "MODEL_ID", platform, remote)}
            label={t("Copy example request")}
          />
        )}
      </div>
    </section>
  )
}
