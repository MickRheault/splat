import { test as base, expect, type Page, type Route } from '@playwright/test'

export interface MockUsage {
  passType: 'trip' | 'yearly' | 'dev_unlimited' | null
  freeScansUsed: number
  freeScansLimit: number
  freeScansRemaining: number
  expirationDate?: string | null
}

export interface MockOcrBillPayload {
  restaurant?: string
  date?: string
  currencySymbol?: string
  currency?: string
  category?: string
  items?: Array<{ name: string; price: number; quantity?: number }>
  adjustments?: Array<{ name: string; value: number; included?: boolean }>
  tip?: number
  total?: number | null
  error?: string
}

export interface RecordedOcrRequest {
  deviceId: string
  image: string
}

export interface RecordedReportBugRequest {
  deviceId: string
  trigger: string
  appVersion: string
  platform: string
  website?: string
  note?: string
  ocrError?: string
  billDiagnostics?: Record<string, unknown>
  image?: string
  [key: string]: unknown
}

export type OcrHandler = (
  body: RecordedOcrRequest,
  route: Route,
) => Promise<void> | void

export type ReportBugHandler = (
  body: RecordedReportBugRequest,
  route: Route,
) => Promise<void> | void

export interface SplatMockApi {
  usage: MockUsage
  ocrRequests: RecordedOcrRequest[]
  reportBugRequests: RecordedReportBugRequest[]
  syncPurchaseRequests: Array<Record<string, unknown>>
  setUsage: (usage: Partial<MockUsage>) => void
  setOcrSuccess: (bill: MockOcrBillPayload) => void
  setOcrError: (status: number, body: Record<string, unknown>) => void
  setOcrHandler: (handler: OcrHandler) => void
  setReportBugHandler: (handler: ReportBugHandler) => void
}

// Valid 1x1 PNG that decodes in both Chromium and WebKit canvas pipelines.
const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=='

export function createTestReceiptPngBuffer(): Buffer {
  return Buffer.from(TINY_PNG_BASE64, 'base64')
}

export function makeGeminiOcrResponse(bill: MockOcrBillPayload) {
  return {
    candidates: [
      {
        content: {
          parts: [{ text: JSON.stringify(bill) }],
        },
      },
    ],
  }
}

export async function uploadBillImage(page: Page, filename = 'bill.png') {
  const fileInput = page.getByTestId('gallery-file-input')
  await fileInput.setInputFiles({
    name: filename,
    mimeType: 'image/png',
    buffer: createTestReceiptPngBuffer(),
  })
}

const ALLOWED_LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost'])
const STUBBED_STATIC_CDN_HOSTS = new Set([
  'cdn.tailwindcss.com',
  'fonts.googleapis.com',
  'fonts.gstatic.com',
])

export const test = base.extend<{ mockApi: SplatMockApi }>({
  mockApi: async ({ page }, use) => {
    const unexpectedRequests: string[] = []
    const pageErrors: string[] = []

    page.on('pageerror', (err) => {
      pageErrors.push(err.message || String(err))
    })

    // Unlock the web app before Vue mounts without clobbering persisted localStorage across reloads.
    await page.addInitScript(() => {
      if (window.localStorage.getItem('splat_web_unlocked') !== 'true') {
        window.localStorage.setItem('splat_web_unlocked', 'true')
      }
    })

    let usage: MockUsage = {
      passType: null,
      freeScansUsed: 0,
      freeScansLimit: 12,
      freeScansRemaining: 12,
      expirationDate: null,
    }

    const ocrRequests: RecordedOcrRequest[] = []
    const reportBugRequests: RecordedReportBugRequest[] = []
    const syncPurchaseRequests: Array<Record<string, unknown>> = []

    let ocrHandler: OcrHandler = async (_body, route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(
          makeGeminiOcrResponse({
            restaurant: 'Default Test Cafe',
            date: '2026-05-01',
            currencySymbol: '$',
            category: 'food_drink',
            items: [{ name: 'Coffee', price: 5, quantity: 1 }],
            adjustments: [],
            tip: 0,
            total: 5,
          }),
        ),
      })
    }

    let reportBugHandler: ReportBugHandler = async (_body, route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true }),
      })
    }

    const api: SplatMockApi = {
      get usage() {
        return usage
      },
      set usage(next: MockUsage) {
        usage = next
      },
      ocrRequests,
      reportBugRequests,
      syncPurchaseRequests,
      setUsage(partial) {
        usage = { ...usage, ...partial }
      },
      setOcrSuccess(bill) {
        ocrHandler = async (_body, route) => {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify(makeGeminiOcrResponse(bill)),
          })
        }
      },
      setOcrError(status, body) {
        ocrHandler = async (_body, route) => {
          await route.fulfill({
            status,
            contentType: 'application/json',
            body: JSON.stringify(body),
          })
        }
      },
      setOcrHandler(handler) {
        ocrHandler = handler
      },
      setReportBugHandler(handler) {
        reportBugHandler = handler
      },
    }

    await page.route('**/*', async (route) => {
      const request = route.request()
      const urlString = request.url()

      // Allow browser-internal data/blob URLs (e.g. FileReader & canvas data URLs).
      if (urlString.startsWith('data:') || urlString.startsWith('blob:')) {
        await route.continue()
        return
      }

      let url: URL
      try {
        url = new URL(urlString)
      } catch {
        unexpectedRequests.push(urlString)
        await route.abort('blockedbyclient')
        return
      }

      // Stub known third-party static styling CDNs locally so tests remain 100% offline/hermetic.
      if (STUBBED_STATIC_CDN_HOSTS.has(url.hostname)) {
        const isScript = url.hostname === 'cdn.tailwindcss.com'
        await route.fulfill({
          status: 200,
          contentType: isScript ? 'application/javascript' : 'text/css',
          body: '',
        })
        return
      }

      // Fail & abort any unexpected external host (e.g. live Gemini, Vercel production API, RevenueCat).
      if (!ALLOWED_LOCAL_HOSTS.has(url.hostname)) {
        unexpectedRequests.push(`${request.method()} ${urlString}`)
        await route.abort('blockedbyclient')
        return
      }

      // Deterministic mocks for same-origin /api/* endpoints.
      if (url.pathname === '/api/usage') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(usage),
        })
        return
      }

      if (url.pathname === '/api/ocr') {
        const body = (request.postDataJSON() ?? {}) as RecordedOcrRequest
        ocrRequests.push(body)
        await ocrHandler(body, route)
        return
      }

      if (url.pathname === '/api/report-bug') {
        const body = (request.postDataJSON() ?? {}) as RecordedReportBugRequest
        reportBugRequests.push(body)
        await reportBugHandler(body, route)
        return
      }

      if (url.pathname === '/api/sync-purchase') {
        const body = (request.postDataJSON() ?? {}) as Record<string, unknown>
        syncPurchaseRequests.push(body)
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(usage),
        })
        return
      }

      if (url.pathname.startsWith('/api/')) {
        unexpectedRequests.push(`${request.method()} ${urlString}`)
        await route.abort('blockedbyclient')
        return
      }

      // Serve built static bundle assets from vite preview.
      await route.continue()
    })

    await use(api)

    expect(
      unexpectedRequests,
      `Unexpected external or unmocked API requests: ${unexpectedRequests.join(', ')}`,
    ).toEqual([])
    expect(
      pageErrors,
      `Uncaught runtime page errors: ${pageErrors.join(' | ')}`,
    ).toEqual([])
  },
})

export { expect }
