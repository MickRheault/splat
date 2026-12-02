import { describe, expect, test, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { nextTick } from 'vue'
import PrimeVue from 'primevue/config'
import App from './App.vue'
import { store } from './store'

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => false }
}))

vi.mock('@capacitor/preferences', () => ({
  Preferences: {
    get: vi.fn().mockResolvedValue({ value: null }),
    set: vi.fn().mockResolvedValue(undefined),
    remove: vi.fn().mockResolvedValue(undefined)
  }
}))

vi.mock('@capacitor/camera', () => ({
  Camera: { getPhoto: vi.fn() },
  CameraResultType: { DataUrl: 'dataUrl' },
  CameraSource: { Camera: 'CAMERA', Photos: 'PHOTOS' }
}))

vi.mock('@capacitor/share', () => ({
  Share: { share: vi.fn() }
}))

vi.mock('@capacitor/clipboard', () => ({
  Clipboard: { write: vi.fn() }
}))

vi.mock('@capacitor/app', () => ({
  App: {
    addListener: vi.fn().mockResolvedValue({ remove: vi.fn() }),
    exitApp: vi.fn()
  }
}))

vi.mock('@capacitor/splash-screen', () => ({
  SplashScreen: { hide: vi.fn().mockResolvedValue(undefined) }
}))

vi.mock('./services/billing', () => ({
  DEFAULT_FREE_SCANS_LIMIT: 12,
  createDefaultUsage: () => ({
    deviceId: 'test_device',
    freeScansRemaining: 12,
    freeScansLimit: 12,
    passType: null,
    passExpiresAt: null
  }),
  getDeviceId: vi.fn().mockResolvedValue('test_device'),
  billingManager: {
    init: vi.fn().mockResolvedValue(undefined),
    getOfferings: vi.fn().mockResolvedValue([]),
    fetchStatus: vi.fn().mockResolvedValue({
      deviceId: 'test_device',
      freeScansRemaining: 12,
      freeScansLimit: 12,
      passType: null,
      passExpiresAt: null
    }),
    getSimulatedUsage: vi.fn().mockReturnValue(null),
    purchase: vi.fn(),
    restore: vi.fn()
  }
}))

describe('Edit Screen Inclusive Adjustments UI (#74)', () => {
  beforeEach(() => {
    localStorage.clear()
    localStorage.setItem('splat_web_unlocked', 'true')
    store.reset()
  })

  test('renders Inclusive Adjustment as (INCL.), toggles live via Incl./+ Add button, and shows updated mismatch warning text', async () => {
    const wrapper = mount(App, {
      global: {
        plugins: [PrimeVue]
      }
    })
    await flushPromises()

    store.step = 'edit'
    store.currencySymbol = '$'
    store.items = [
      { id: 'i1', name: 'Tartiflette', price: 2750, quantity: 1, assignedTo: [] }
    ]
    store.adjustments = [
      { id: 'a1', name: 'VAT', value: 179.91, included: true }
    ]
    store.tipInput = 0
    store.tipType = 'flat'
    store.expectedTotal = 2750
    await nextTick()

    const sticker = wrapper.find('.receipt-totals-sticker')
    expect(sticker.text()).toContain('VAT (INCL.):')
    expect(sticker.text()).toContain('$2750.00')
    expect(sticker.find('.receipt-adj-included').exists()).toBe(true)
    expect(sticker.text()).not.toContain('The AI scan may have misread a number.')

    const toggleBtn = wrapper.find('[data-testid="adj-included-toggle"]')
    expect(toggleBtn.exists()).toBe(true)
    expect(toggleBtn.text()).toContain('Incl.')

    await toggleBtn.trigger('click')

    expect(store.adjustments[0].included).toBe(false)
    expect(toggleBtn.text()).toContain('+ Add')
    expect(sticker.text()).toContain('$2929.91')
    expect(sticker.text()).not.toContain('VAT (INCL.):')
    expect(sticker.text()).toContain(
      'The AI scan may have misread a number. Check item prices, fees/taxes, or rounding lines.'
    )

    wrapper.unmount()
  })
})
