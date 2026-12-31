import type { LmsAuthProfile, LmsCustomSite } from '../../shared/types.js'
import type { LmsSiteMatcher } from '../../shared/urls.js'
import { createClassinoProfile } from './classino.js'
import { createCustomSiteProfile } from './customSite.js'
import type { LmsProfile } from './types.js'

/** Shared main-process profile instance keeps in-memory login tokens coherent. */
const classino = createClassinoProfile()
const builtIns: LmsProfile[] = [classino]
let customProfiles: LmsProfile[] = []

/** Rebuild user-defined profiles after the custom site store changes. */
export function refreshLmsCustomSites(sites: LmsCustomSite[]): void {
  customProfiles = sites.map((site) => createCustomSiteProfile(site))
}

export function lmsProfiles(): LmsProfile[] {
  return [...builtIns, ...customProfiles]
}

/** Compact matchers passed to the shared URL recognition helpers. */
export function lmsCustomMatchers(): LmsSiteMatcher[] {
  return customProfiles.map((profile) => ({
    id: profile.id,
    origins: [...profile.origins],
    pagePattern: profile.pagePattern
  }))
}

export function lmsAuthProfiles(): LmsAuthProfile[] {
  return lmsProfiles().map((profile) => ({
    id: profile.id,
    name: profile.name,
    origins: [...profile.origins],
    fixedOrigin: profile.fixedOrigin,
    fields: profile.fields.map((field) => ({
      ...field,
      ...(field.optional ? { optional: true } : {})
    })),
    ...(profile.pagePattern ? { pagePattern: profile.pagePattern } : {}),
    ...(profile.isCustom ? { isCustom: true } : {}),
    ...(profile.hideOrigin ? { hideOrigin: true } : {})
  }))
}

export function findLmsProfile(id: string | undefined): LmsProfile | undefined {
  if (!id) return undefined
  return lmsProfiles().find((profile) => profile.id === id)
}

export function findLmsProfileForUrl(
  raw: string
): { profile: LmsProfile; match: NonNullable<ReturnType<LmsProfile['match']>> } | null {
  for (const profile of lmsProfiles()) {
    const match = profile.match(raw)
    if (match) return { profile, match }
  }
  return null
}
