import { describe, expect, test, beforeEach, afterEach, vi, type MockInstance } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import PrimeVue from 'primevue/config'

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: () => false,
    getPlatform: () => 'web',
  },
  registerPlugin: () => ({}),
}))

vi.mock('@capacitor/preferences', () => ({
  Preferences: {
    get: vi.fn().mockResolvedValue({ value: null }),
    set: vi.fn().mockResolvedValue(undefined),
    remove: vi.fn().mockResolvedValue(undefined),
  },
}))

vi.mock('@capacitor/camera', () => ({
  Camera: { getPhoto: vi.fn() },
  CameraResultType: { Base64: 'base64' },
  CameraSource: { Camera: 'CAMERA', Photos: 'PHOTOS' },
}))

vi.mock('@capacitor/share', () => ({
  Share: { share: vi.fn() },
}))

vi.mock('@capacitor/clipboard', () => ({
  Clipboard: { write: vi.fn() },
}))

vi.mock('@capgo/capacitor-updater', () => ({
  CapacitorUpdater: {
    getDeviceId: vi.fn().mockResolvedValue({ deviceId: 'test-device-ui' }),
    notifyAppReady: vi.fn().mockResolvedValue(undefined),
    current: vi.fn().mockResolvedValue({ bundle: { id: 'builtin', version: '0.0.0' }, native: '0.0.0' }),
    download: vi.fn(),
    next: vi.fn(),
  },
}))

vi.mock('@capacitor/splash-screen', () => ({
  SplashScreen: { hide: vi.fn().mockResolvedValue(undefined) },
}))

vi.mock('@capacitor/app', () => ({
  App: {
    addListener: vi.fn(),
    exitApp: vi.fn(),
  },
}))

vi.mock('@revenuecat/purchases-capacitor', () => ({
  Purchases: {
    getCustomerInfo: vi.fn().mockResolvedValue({ entitlements: { active: {} }, allPurchasedProductIdentifiers: [] }),
    configure: vi.fn().mockResolvedValue({}),
    setLogLevel: vi.fn().mockResolvedValue({}),
  },
  LOG_LEVEL: { DEBUG: 0 },
}))

import App from './App.vue'
import { store } from './store'

const SAMPLE_DATA_IMAGE = 'data:image/jpeg;base64,/9j/4AAQSkZJRg=='

function findButtonByText(wrapper: VueWrapper, text: string) {
  return wrapper.findAll('button').find(btn => btn.text().trim() === text)
}

function findButtonsMatching(wrapper: VueWrapper, pattern: RegExp) {
  return wrapper.findAll('button').filter(btn => pattern.test(btn.text().trim()))
}

async function mountUnlockedApp(): Promise<VueWrapper> {
  localStorage.setItem('splat_web_unlocked', 'true')
  const wrapper = mount(App, {
    global: {
      plugins: [PrimeVue],
      stubs: {
        Teleport: true,
      },
    },
  })
  await flushPromises()
  await nextTick()
  return wrapper
}

describe('Scan Issue Reporting UI Entry Points & Modal', () => {
  let wrapper: VueWrapper | null = null
  let fetchSpy: MockInstance<typeof globalThis.fetch>

  beforeEach(() => {
    localStorage.clear()
    store.reset()

    if (typeof window.matchMedia !== 'function') {
      Object.defineProperty(window, 'matchMedia', {
        writable: true,
        value: vi.fn().mockImplementation((query: string) => ({
          matches: false,
          media: query,
          onchange: null,
          addListener: vi.fn(),
          removeListener: vi.fn(),
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
          dispatchEvent: vi.fn(),
        })),
      })
    }

    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.includes('/api/usage')) {
        return new Response(JSON.stringify({
          freeScansUsed: 0,
          freeScansLimit: 12,
          freeScansRemaining: 12,
          passType: null,
        }), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    })
  })

  afterEach(() => {
    if (wrapper) {
      wrapper.unmount()
      wrapper = null
    }
    fetchSpy.mockRestore()
    store.reset()
  })

  describe('Entry Point 1: Capture screen OCR Error banner', () => {
    test('shows Report Issue button for timeout and false-negative invalid receipt errors', async () => {
      wrapper = await mountUnlockedApp()
      store.step = 'capture'
      store.ocrError = 'Request timed out after 45 seconds.'
      await nextTick()

      const banner = wrapper.find('.error-banner')
      expect(banner.exists()).toBe(true)
      const timeoutReportBtn = banner.findAll('button').find(b => b.text().trim() === 'Report Issue')
      expect(timeoutReportBtn).toBeDefined()

      store.ocrError = 'This image does not appear to be a valid receipt.'
      await nextTick()

      const invalidReceiptReportBtn = wrapper
        .find('.error-banner')
        .findAll('button')
        .find(b => b.text().trim() === 'Report Issue')
      expect(invalidReceiptReportBtn).toBeDefined()
    })

    test('hides Report Issue button for quota/paywall and per-minute rate-limit errors', async () => {
      wrapper = await mountUnlockedApp()
      store.step = 'capture'

      store.ocrError = 'Scan limit reached. Upgrade to continue!'
      await nextTick()
      expect(wrapper.find('.error-banner').exists()).toBe(true)
      expect(
        wrapper.find('.error-banner').findAll('button').find(b => /report/i.test(b.text()))
      ).toBeUndefined()

      store.ocrError = 'Rate limit reached (max 4 scans per minute). Please wait a moment.'
      await nextTick()
      expect(wrapper.find('.error-banner').exists()).toBe(true)
      expect(
        wrapper.find('.error-banner').findAll('button').find(b => /report/i.test(b.text()))
      ).toBeUndefined()
    })
  })

  describe('Entry Point 2: Edit screen Bill Total Mismatch banner', () => {
    test('shows Report Issue button when computed totalBill differs from expectedTotal and hides when matched', async () => {
      wrapper = await mountUnlockedApp()
      store.step = 'edit'
      store.addItem('Pad Thai', 15.0, 1)
      store.expectedTotal = 20.0
      await nextTick()

      const sticker = wrapper.find('.receipt-totals-sticker')
      expect(sticker.exists()).toBe(true)
      const reportBtn = sticker.findAll('button').find(b => b.text().trim() === 'Report Issue')
      expect(reportBtn).toBeDefined()

      // When total matches expectedTotal, mismatch banner and button disappear
      store.expectedTotal = 15.0
      await nextTick()
      expect(
        wrapper.find('.receipt-totals-sticker').findAll('button').find(b => /report/i.test(b.text()))
      ).toBeUndefined()
    })
  })

  describe('Strict scoping: no report button in menu, header, or navigation bar', () => {
    test('does not render any Report Issue button in header, navigation bar, or unrelated steps', async () => {
      wrapper = await mountUnlockedApp()

      // Capture screen with no OCR error -> zero report buttons anywhere
      store.step = 'capture'
      store.ocrError = null
      await nextTick()
      expect(findButtonsMatching(wrapper, /report/i)).toHaveLength(0)

      // Edit screen with matching totals -> zero report buttons anywhere (including nav/header)
      store.step = 'edit'
      store.addItem('Coffee', 5.0, 1)
      store.expectedTotal = 5.0
      await nextTick()
      expect(findButtonsMatching(wrapper, /report/i)).toHaveLength(0)
      expect(wrapper.find('header.app-header').text()).not.toMatch(/report/i)
      expect(wrapper.find('nav.app-nav').text()).not.toMatch(/report/i)

      // Participants step -> zero report buttons
      store.step = 'participants'
      await nextTick()
      expect(findButtonsMatching(wrapper, /report/i)).toHaveLength(0)

      // Share step -> zero report buttons
      store.addParticipant('Alice')
      store.step = 'share'
      await nextTick()
      expect(findButtonsMatching(wrapper, /report/i)).toHaveLength(0)
    })
  })

  describe('Scan Issue Report Modal behavior', () => {
    test('opens with photo checkbox unchecked by default, privacy notice, char counter, and submits with empty note', async () => {
      wrapper = await mountUnlockedApp()
      store.step = 'edit'
      store.addItem('Ramen', 18.0, 1)
      store.expectedTotal = 22.0
      store.receiptImage = SAMPLE_DATA_IMAGE
      await nextTick()

      const submitSpy = vi.spyOn(store, 'submitScanIssueReport').mockImplementation(async () => {
        store.scanIssueReported = true
        return { ok: true }
      })

      // Open modal from Edit mismatch banner
      const openBtn = findButtonByText(wrapper, 'Report Issue')
      expect(openBtn).toBeDefined()
      await openBtn!.trigger('click')
      await nextTick()

      // Privacy reassurance text mentioning Participant names and Allocations
      expect(wrapper.text()).toMatch(/participant names/i)
      expect(wrapper.text()).toMatch(/allocations/i)

      // Optional textarea with maxlength 500 and live 0/500 counter
      const textarea = wrapper.find('textarea')
      expect(textarea.exists()).toBe(true)
      expect(textarea.attributes('maxlength')).toBe('500')
      expect(wrapper.text()).toContain('0/500')

      // Hidden honeypot input
      const honeypot = wrapper.find('input[name="website"]')
      expect(honeypot.exists()).toBe(true)
      expect(honeypot.attributes('aria-hidden')).toBe('true')
      expect(honeypot.attributes('tabindex')).toBe('-1')
      expect(honeypot.attributes('autocomplete')).toBe('off')

      // Opt-in photo checkbox exists when receiptImage is data:image/... and is unchecked by default
      const photoCheckbox = wrapper.find('input[type="checkbox"]')
      expect(photoCheckbox.exists()).toBe(true)
      expect((photoCheckbox.element as HTMLInputElement).checked).toBe(false)
      expect(wrapper.text()).toMatch(/attach scanned bill photo/i)

      // Submit immediately with empty note and unchecked photo
      const sendBtn = findButtonByText(wrapper, 'Send Report')
      expect(sendBtn).toBeDefined()
      expect(sendBtn!.attributes('disabled')).toBeUndefined()
      await sendBtn!.trigger('click')
      await flushPromises()
      await nextTick()

      expect(submitSpy).toHaveBeenCalledTimes(1)
      expect(submitSpy).toHaveBeenCalledWith(expect.objectContaining({
        trigger: 'total_mismatch',
        note: '',
        includePhoto: false,
        website: '',
      }))

      // Modal closes and entry point button becomes disabled "Reported ✓"
      expect(wrapper.find('textarea').exists()).toBe(false)
      const reportedBtn = findButtonByText(wrapper, 'Reported ✓')
      expect(reportedBtn).toBeDefined()
      expect(reportedBtn!.attributes('disabled')).toBeDefined()

      submitSpy.mockRestore()
    })

    test('hides opt-in photo checkbox when no data:image receipt photo is available, and resets checkbox to unchecked on reopen', async () => {
      wrapper = await mountUnlockedApp()
      store.step = 'capture'
      store.ocrError = 'Serverless Error: Status 500'
      store.receiptImage = null
      await nextTick()

      await findButtonByText(wrapper, 'Report Issue')!.trigger('click')
      await nextTick()

      // No data:image photo -> checkbox is not shown
      expect(wrapper.find('input[type="checkbox"]').exists()).toBe(false)

      // Close modal
      await findButtonByText(wrapper, 'Cancel')!.trigger('click')
      await nextTick()

      // Attach a data:image photo and reopen modal
      store.receiptImage = SAMPLE_DATA_IMAGE
      await nextTick()
      await findButtonByText(wrapper, 'Report Issue')!.trigger('click')
      await nextTick()

      const checkbox = wrapper.find('input[type="checkbox"]')
      expect(checkbox.exists()).toBe(true)
      expect((checkbox.element as HTMLInputElement).checked).toBe(false)

      // Check the box, then cancel without submitting
      await checkbox.setValue(true)
      expect((checkbox.element as HTMLInputElement).checked).toBe(true)
      await findButtonByText(wrapper, 'Cancel')!.trigger('click')
      await nextTick()

      // Reopen modal -> checkbox MUST be unchecked by default again
      await findButtonByText(wrapper, 'Report Issue')!.trigger('click')
      await nextTick()
      expect((wrapper.find('input[type="checkbox"]').element as HTMLInputElement).checked).toBe(false)
    })

    test('transitions to disabled Reported ✓ on success and resets after store.reset()', async () => {
      wrapper = await mountUnlockedApp()
      store.step = 'capture'
      store.ocrError = 'This image does not appear to be a valid receipt.'
      store.receiptImage = SAMPLE_DATA_IMAGE
      await nextTick()

      await findButtonByText(wrapper, 'Report Issue')!.trigger('click')
      await nextTick()

      // Type an optional note and opt in to photo
      await wrapper.find('textarea').setValue('Missed the tax line')
      expect(wrapper.text()).toContain('19/500')
      await wrapper.find('input[type="checkbox"]').setValue(true)

      await findButtonByText(wrapper, 'Send Report')!.trigger('click')
      await flushPromises()
      await nextTick()

      // Verify /api/report-bug was called with ocr_error, note, and image
      const reportCall = fetchSpy.mock.calls.find(([url]) => String(url).includes('/api/report-bug'))
      expect(reportCall).toBeDefined()
      const sentBody = JSON.parse(reportCall![1]?.body as string)
      expect(sentBody.trigger).toBe('ocr_error')
      expect(sentBody.note).toBe('Missed the tax line')
      expect(sentBody.image).toBe(SAMPLE_DATA_IMAGE)

      // Entry point now shows disabled "Reported ✓"
      const reportedBtn = findButtonByText(wrapper, 'Reported ✓')
      expect(reportedBtn).toBeDefined()
      expect(reportedBtn!.attributes('disabled')).toBeDefined()
      expect(store.scanIssueReported).toBe(true)

      // Resetting store for a new scan resets the lock back to Report Issue
      store.reset()
      store.step = 'capture'
      store.ocrError = 'Request timed out after 45 seconds.'
      await nextTick()

      expect(store.scanIssueReported).toBe(false)
      const freshReportBtn = findButtonByText(wrapper, 'Report Issue')
      expect(freshReportBtn).toBeDefined()
      expect(freshReportBtn!.attributes('disabled')).toBeUndefined()
    })

    test('shows non-blocking error inside modal on failure without losing Bill items, adjustments, or expectedTotal', async () => {
      wrapper = await mountUnlockedApp()
      store.step = 'edit'
      store.addItem('Margherita Pizza', 21.0, 1)
      store.addItem('Craft Beer', 12.0, 2)
      store.addAdjustment('Tax', 2.5)
      store.expectedTotal = 40.0
      store.receiptImage = SAMPLE_DATA_IMAGE
      await nextTick()

      fetchSpy.mockImplementation(async (input) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        if (url.includes('/api/report-bug')) {
          return new Response(JSON.stringify({
            error: 'RATE_LIMIT_EXCEEDED',
            message: 'Too many reports sent. Please try again later.',
          }), { status: 429 })
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      })

      await findButtonByText(wrapper, 'Report Issue')!.trigger('click')
      await nextTick()

      await findButtonByText(wrapper, 'Send Report')!.trigger('click')
      await flushPromises()
      await nextTick()

      // Modal stays open and shows inline error alert
      expect(wrapper.find('textarea').exists()).toBe(true)
      const alertEl = wrapper.find('[role="alert"]')
      expect(alertEl.exists()).toBe(true)
      expect(alertEl.text()).toContain('Too many reports sent. Please try again later.')

      // scanIssueReported remains false and Bill state is completely intact
      expect(store.scanIssueReported).toBe(false)
      expect(store.items).toHaveLength(2)
      expect(store.items[0].name).toBe('Margherita Pizza')
      expect(store.items[1].name).toBe('Craft Beer')
      expect(store.adjustments).toHaveLength(1)
      expect(store.adjustments[0].name).toBe('Tax')
      expect(store.expectedTotal).toBe(40.0)

      // User can dismiss modal cleanly and continue editing
      await findButtonByText(wrapper, 'Cancel')!.trigger('click')
      await nextTick()
      expect(wrapper.find('textarea').exists()).toBe(false)
      expect(findButtonByText(wrapper, 'Report Issue')).toBeDefined()
    })

    test('disables submit button while submission is in flight to prevent double submission', async () => {
      wrapper = await mountUnlockedApp()
      store.step = 'edit'
      store.addItem('Burger', 14.0, 1)
      store.expectedTotal = 18.0
      await nextTick()

      let resolveFetch!: (res: Response) => void
      const pendingFetch = new Promise<Response>((resolve) => {
        resolveFetch = resolve
      })

      fetchSpy.mockImplementation(async (input) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        if (url.includes('/api/report-bug')) {
          return pendingFetch
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      })

      await findButtonByText(wrapper, 'Report Issue')!.trigger('click')
      await nextTick()

      const sendBtn = findButtonByText(wrapper, 'Send Report')!
      await sendBtn.trigger('click')
      await nextTick()

      // Button switches to disabled "Sending..." while request is in flight
      const sendingBtn = findButtonByText(wrapper, 'Sending...')
      expect(sendingBtn).toBeDefined()
      expect(sendingBtn!.attributes('disabled')).toBeDefined()

      // Complete the request
      resolveFetch(new Response(JSON.stringify({ ok: true }), { status: 200 }))
      await flushPromises()
      await nextTick()

      // Modal closes and mismatch banner shows disabled Reported ✓
      expect(wrapper.find('textarea').exists()).toBe(false)
      const reportedBtn = findButtonByText(wrapper, 'Reported ✓')
      expect(reportedBtn).toBeDefined()
      expect(reportedBtn!.attributes('disabled')).toBeDefined()
    })
  })
})
