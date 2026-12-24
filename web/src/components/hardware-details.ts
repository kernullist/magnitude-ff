import { Option, Schema } from "effect"
import type { LocalInferenceHardware } from "@magnitudedev/sdk"
import { deriveHardwareRoles, formatLocalInferenceBackend, formatMemorySize, t } from "@magnitudedev/client-common"
import { hardwarePresentation, normalizeGpuName, normalizeHardwareName } from "./hardware-photos"
import facts from "../../../assets/hardware/facts.json"

const HardwareFact = Schema.Struct({ label: Schema.NonEmptyString, value: Schema.NonEmptyString })
const CatalogEntry = Schema.Struct({
  names: Schema.NonEmptyArray(Schema.NonEmptyString), target: Schema.Literal("Processor", "Accelerator", "Device"),
  facts: Schema.NonEmptyArray(HardwareFact), source: Schema.NonEmptyString,
  additionalSources: Schema.optionalWith(Schema.Array(Schema.NonEmptyString), { as: "Option", exact: true }),
  variants: Schema.optionalWith(Schema.Array(Schema.Struct({
    physicalCpuCores: Schema.Int.pipe(Schema.positive()), facts: Schema.NonEmptyArray(HardwareFact),
  })), { as: "Option", exact: true }),
  memoryVariants: Schema.optionalWith(Schema.Array(Schema.Struct({
    memoryGiB: Schema.Int.pipe(Schema.positive()), facts: Schema.NonEmptyArray(HardwareFact),
  })), { as: "Option", exact: true }),
})
export const hardwareFactsCatalog = Schema.decodeUnknownSync(Schema.Array(CatalogEntry))(facts)
/** Remove OS brand-string decoration while retaining the complete processor SKU. */
export const normalizeProcessorName = (name: string) => normalizeHardwareName(name)
  .replace(/\((?:r|tm)\)|[®™]/g, "")
  .replace(/^\d+(?:st|nd|rd|th) gen\s+/, "")
  .replace(/\s+@\s+\d+(?:\.\d+)?\s*ghz$/, "")
  .replace(/\s+(?:with|w\/) radeon .*$/, "")
  .replace(/\s+\d+-core processor$/, "")
  .replace(/\s+processor$/, "")
  .replace(/\s+/g, " ").trim()
const isCpuCoreOptions = Schema.is(Schema.Literal("CPU core options (spec)"))
const isCpuCores = Schema.is(Schema.Literal("CPU core options (spec)", "CPU cores / processor (spec)"))
const findHardwareFacts = (target: typeof CatalogEntry.Type.target, name: string) => {
  const normalize = target === "Accelerator" ? normalizeGpuName : target === "Processor" ? normalizeProcessorName : normalizeHardwareName
  return hardwareFactsCatalog.find(entry => entry.target === target && entry.names.some(candidate => normalize(candidate) === normalize(name)))
}
const publishedFacts = (target: typeof CatalogEntry.Type.target, name: string, chipCores: Option.Option<number> = Option.none(), dedicatedMemoryBytes: Option.Option<number> = Option.none()) => {
  const entry = findHardwareFacts(target, name)
  if (!entry) return []
  const variant = Option.flatMap(chipCores, cores => Option.flatMap(entry.variants, variants =>
    Option.fromNullable(variants.find(variant => variant.physicalCpuCores === cores))))
  const common = entry.facts.filter(fact => Option.isNone(chipCores) || !isCpuCoreOptions(fact.label))
  // Physical device totals can exclude small driver reservations. Require a unique
  // capacity within 1%; never use free memory, allocator budgets, or shared RAM.
  const memoryVariants = Option.match(dedicatedMemoryBytes, {
    onNone: () => [],
    onSome: bytes => Option.getOrElse(entry.memoryVariants, () => []).filter(variant =>
      Math.abs(bytes - variant.memoryGiB * 1024 ** 3) <= variant.memoryGiB * 1024 ** 3 * 0.01),
  })
  return [...common, ...Option.match(variant, { onNone: () => [], onSome: value => value.facts }),
    ...(memoryVariants.length === 1 ? memoryVariants[0]!.facts : [])]
}

const isGpuCores = Schema.is(Schema.Literal("GPU cores (spec)"))
const isBandwidth = Schema.is(Schema.Literal("Memory bandwidth (spec)"))
const isNeuralEngine = Schema.is(Schema.Literal("Neural Engine cores (spec)"))
/** Published counts a GPU's card leaves out. */
const isHiddenAcceleratorFact = Schema.is(Schema.Literal("CUDA cores (spec)", "GPU compute units (spec)", "Xe cores (spec)", "Stream processors (spec)", "GPU architecture (spec)"))
/** A published fact as it is shown: its value, then its label, still marked "(spec)" in every language. */
const factText = ({ label, value }: typeof HardwareFact.Type): string => {
  const upTo = /^Up to (.+)$/.exec(value)?.[1]
  const shownLabel = isBandwidth(label) ? t("Memory bandwidth (spec)") : isGpuCores(label) ? t("GPU cores (spec)") : label
  return `${upTo === undefined ? value : t("Up to {value}", { value: upTo })} ${shownLabel}`
}

/** A view of existing observations and exact published specifications; no probing or benchmarking. */
export const hardwareDetails = (hardware: LocalInferenceHardware) => {
  const roles = deriveHardwareRoles(hardware)
  const dedicated = roles.devices.filter(device => Option.isSome(device.dedicatedMemoryBytes))
  const presentation = hardwarePresentation(hardware.identity, dedicated.map(({ accelerator }) => accelerator.name), hardware.processor)
  const unified = roles.unifiedMemory
  const processorFacts = Option.match(hardware.processor, { onNone: () => [], onSome: name => publishedFacts("Processor", name, Option.some(hardware.chipCores)) })
  const memory = { label: unified ? t("Unified memory") : t("System RAM"), value: formatMemorySize(hardware.totalSystemMemoryBytes) }
  const cores = [
    { label: t("CPU cores"), value: String(hardware.chipCores) },
    { label: t("logical CPUs"), value: String(hardware.logicalCpus) },
  ]
  const published = [
    ...processorFacts.filter(fact => !isCpuCores(fact.label)),
    ...Option.match(presentation.deviceId, { onNone: () => [], onSome: id => publishedFacts("Device", id) }),
  ]
  const summary = [memory, ...cores, ...published]
  const accelerators = roles.devices.map(({ accelerator, role, dedicatedMemoryBytes, placesOnHost }) => {
    const dedicatedBytes = Option.filter(dedicatedMemoryBytes, bytes => bytes > 0)
    return {
      id: accelerator.acceleratorId, name: accelerator.name, hostOnly: Option.isNone(dedicatedMemoryBytes), dedicatedMemoryBytes: dedicatedBytes, sharesSystemRam: placesOnHost,
      detail: Option.match(dedicatedBytes, {
        onSome: bytes => placesOnHost ? t("{memory} VRAM + shared system RAM", { memory: formatMemorySize(bytes) }) : `${formatMemorySize(bytes)} VRAM`,
        onNone: () => !placesOnHost ? t("Local acceleration") : unified && role._tag === "InUse" ? t("Shares unified memory") : t("Shares system RAM"),
      }),
      role: role._tag === "InUse" ? [t("{backend} acceleration", { backend: formatLocalInferenceBackend(role.backend) }), t("In use")] : [t("Available")],
      facts: publishedFacts("Accelerator", accelerator.name, Option.none(), dedicatedBytes),
    }
  })
  const processorName = Option.getOrElse(hardware.processor, () => "")
  const integratedChip = /^(Apple M[1-9]\d*\b|NVIDIA GB10$)/i.test(processorName)
  const visibleAccelerators = accelerators.filter(accelerator => !integratedChip || !accelerator.hostOnly ||
    normalizeHardwareName(accelerator.name) !== normalizeHardwareName(processorName))
  const processorDetails = [...cores.map(({ label, value }) => `${value} ${label}`), ...published.filter(fact => !isBandwidth(fact.label) && !isNeuralEngine(fact.label)).map(factText)]
  const groups = [
    { part: "Processor" as const, label: integratedChip ? t("Chip") : "CPU", name: processorName || t("Unknown processor"), truncateName: !findHardwareFacts("Processor", processorName), details: processorDetails },
    { part: "Memory" as const, label: t("Memory"), name: memory.value, truncateName: false, details: [memory.label, ...published.filter(fact => isBandwidth(fact.label)).map(factText)] },
    ...visibleAccelerators.map((accelerator, index) => ({
      part: "Accelerator" as const, label: visibleAccelerators.length > 1 ? t("GPU {number}", { number: index + 1 }) : "GPU", name: accelerator.name, sharesSystemRam: accelerator.sharesSystemRam, dedicatedMemoryBytes: accelerator.dedicatedMemoryBytes, truncateName: !findHardwareFacts("Accelerator", accelerator.name),
      details: [accelerator.detail, ...accelerator.role,
        ...accelerator.facts.filter(fact => !isHiddenAcceleratorFact(fact.label)).map(factText)],
    })),
  ]
  return { ...presentation, summary, accelerators, groups, cpuInference: roles.devices.every(({ role }) => role._tag === "Available") }
}
