import { lmsPageInfo, type LmsSiteMatcher } from '../src/shared/urls.js'
import { LmsError, type LmsProfile } from '../src/main/lms/types.js'

export const TEST_COURSE_ORIGIN = 'https://course.example.test'
export const TEST_COURSE_PAGE =
  `${TEST_COURSE_ORIGIN}/my-courses/sessions/12345678-1234-1234-1234-123456789abc/video`

const TEST_MATCHER: LmsSiteMatcher = {
  id: 'test-course',
  origins: [TEST_COURSE_ORIGIN]
}

/**
 * Account-store test fixture. It has the same shape as a user-defined course
 * profile but never performs network requests.
 */
export function createTestCourseProfile(): LmsProfile {
  return {
    id: 'test-course',
    name: 'Test course',
    origins: [TEST_COURSE_ORIGIN],
    fixedOrigin: true,
    fields: [
      { key: 'username', type: 'text', autocomplete: 'username', labelKey: 'accounts.username' },
      { key: 'password', type: 'password', autocomplete: 'current-password', labelKey: 'accounts.password' }
    ],

    match(raw: string) {
      const info = lmsPageInfo(raw, [TEST_MATCHER])
      if (!info || info.profileHint !== 'test-course' || !info.resourceId) return null
      return {
        origin: TEST_COURSE_ORIGIN,
        resourceId: info.resourceId,
        pageUrl: raw
      }
    },

    async login(): Promise<never> {
      throw new LmsError('network', 'The test course profile has no network implementation.')
    },

    async probe(): Promise<never> {
      throw new LmsError('network', 'The test course profile has no network implementation.')
    },

    async resolveStream(): Promise<never> {
      throw new LmsError('network', 'The test course profile has no network implementation.')
    },

    invalidateToken(): void {
      /* no token cache in the fixture */
    }
  }
}