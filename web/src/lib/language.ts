import { useSyncExternalStore } from "react"
import { getLanguage, getLanguagePreference, subscribeLanguage } from "@magnitudedev/client-common"

export const useLanguage = () => useSyncExternalStore(subscribeLanguage, getLanguage, getLanguage)
export const useLanguagePreference = () => useSyncExternalStore(subscribeLanguage, getLanguagePreference, getLanguagePreference)
