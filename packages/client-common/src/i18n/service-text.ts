import { getLanguage } from "./language"
import { serviceKorean, serviceKoreanPatterns } from "./korean/service"

/**
 * A text the service wrote, in the language shown. The service writes English whoever reads it, so what it is
 * known to say is matched here; anything else is shown as it came.
 */
export const serviceText = (text: string): string => {
  if (getLanguage() !== "ko") return text
  const known = serviceKorean[text]
  if (known !== undefined) return known
  for (const [pattern, translated] of serviceKoreanPatterns) {
    const match = pattern.exec(text)
    if (match !== null) return typeof translated === "string" ? text.replace(pattern, translated) : translated(match, serviceText)
  }
  return text
}
