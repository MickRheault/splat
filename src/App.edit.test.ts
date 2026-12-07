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

vi.mock('./services/billing', () => {
  const defaultUsage = {
    deviceId: 'test_device',
    freeScansRemaining: 12,
    freeScansLimit: 12,
    passType: null,
    passExpiresAt: null
  }
  return {
    DEFAULT_FREE_SCANS_LIMIT: 12,
    createDefaultUsage: () => ({ ...defaultUsage }),
    getDeviceId: vi.fn().mockResolvedValue('test_device'),
    billingManager: {
      init: vi.fn().mockResolvedValue(undefined),
      getOfferings: vi.fn().mockResolvedValue([]),
      fetchStatus: vi.fn().mockResolvedValue({ ...defaultUsage }),
      getSimulatedUsage: vi.fn().mockReturnValue(null),
      purchase: vi.fn(),
      restore: vi.fn()
    }
  }
})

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
      { id: 'a1', name: 'VAT', value: 179.91, included: true },
      { id: 'a2', name: 'Service Charge', value: 100, included: false },
      { id: 'a3', name: 'Cleared Line', value: null as any, included: false }
    ]
    store.tipInput = 0
    store.tipType = 'flat'
    store.expectedTotal = 2850
    await nextTick()

    const sticker = wrapper.find('.receipt-totals-sticker')
    expect(sticker.text()).toContain('VAT (INCL.):')
    expect(sticker.text()).toContain('SERVICE CHARGE:')
    expect(sticker.text()).toContain('$2850.00')
    expect(sticker.find('.receipt-adj-included').exists()).toBe(true)
    expect(sticker.text()).not.toContain('The AI scan may have misread a number.')

    const toggleBtns = wrapper.findAll('[data-testid="adj-included-toggle"]')
    expect(toggleBtns).toHaveLength(3)
    expect(toggleBtns[0].text()).toContain('Incl.')
    expect(toggleBtns[1].text()).toContain('+ Add')

    await toggleBtns[0].trigger('click')

    expect(store.adjustments[0].included).toBe(false)
    expect(toggleBtns[0].text()).toContain('+ Add')
    expect(sticker.text()).toContain('$3029.91')
    expect(sticker.text()).not.toContain('VAT (INCL.):')
    expect(sticker.text()).toContain(
      'The AI scan may have misread a number. Check item prices, fees/taxes, or rounding lines.'
    )

    // Toggling back + Add -> Incl. restores matching total and clears warning banner
    await toggleBtns[0].trigger('click')
    expect(store.adjustments[0].included).toBe(true)
    expect(toggleBtns[0].text()).toContain('Incl.')
    expect(sticker.text()).toContain('VAT (INCL.):')
    expect(sticker.text()).toContain('$2850.00')
    expect(sticker.text()).not.toContain('The AI scan may have misread a number.')

    wrapper.unmount()
  })
})

describe('Edit Screen Total Mismatch Banner & Manual Additions (#83)', () => {
  beforeEach(() => {
    localStorage.clear()
    localStorage.setItem('splat_web_unlocked', 'true')
    store.reset()
  })

  const setupCleanScannedBill = async (wrapper: ReturnType<typeof mount>) => {
    store.step = 'edit'
    store.currencySymbol = '$'
    store.items = [
      { id: 'i1', name: 'BEER', price: 18, quantity: 6, assignedTo: [], origin: 'scanned' },
      { id: 'i2', name: 'BRICK', price: 6, quantity: 1, assignedTo: [], origin: 'scanned' },
      { id: 'i3', name: 'NEMS', price: 6, quantity: 1, assignedTo: [], origin: 'scanned' },
      { id: 'i4', name: 'LAMB', price: 22, quantity: 1, assignedTo: [], origin: 'scanned' },
      { id: 'i5', name: 'CHICKEN', price: 14, quantity: 1, assignedTo: [], origin: 'scanned' }
    ]
    store.adjustments = []
    store.tipInput = 0
    store.tipType = 'flat'
    store.tipOrigin = 'scanned'
    store.scannedTipAmount = 0
    store.expectedTotal = 66
    await nextTick()
    return wrapper.find('.receipt-totals-sticker')
  }

  test('does not show mismatch banner or Report Issue button when user adds a flat tip or percentage tip after a clean scan', async () => {
    const wrapper = mount(App, { global: { plugins: [PrimeVue] } })
    await flushPromises()

    const sticker = await setupCleanScannedBill(wrapper)
    expect(sticker.text()).toContain('$66.00')
    expect(sticker.text()).not.toContain('The AI scan may have misread a number.')

    // Add flat $2 tip (exact #83 reproduction)
    store.tipInput = 2
    store.markTipManual()
    await nextTick()

    expect(sticker.text()).toContain('$68.00')
    expect(sticker.text()).not.toContain('The AI scan may have misread a number.')
    expect(sticker.findAll('button').find(b => /report/i.test(b.text()))).toBeUndefined()

    // Click Quick Tip 15% button
    const quickTip15 = wrapper.findAll('button').find(b => b.text().trim() === '15%')
    expect(quickTip15).toBeDefined()
    await quickTip15!.trigger('click')
    await nextTick()

    expect(sticker.text()).toContain('$75.90')
    expect(sticker.text()).not.toContain('The AI scan may have misread a number.')
    expect(sticker.findAll('button').find(b => /report/i.test(b.text()))).toBeUndefined()

    wrapper.unmount()
  })

  test('does not show mismatch banner when user manually adds an Adjustment (e.g. Tax) or Item after a clean scan', async () => {
    const wrapper = mount(App, { global: { plugins: [PrimeVue] } })
    await flushPromises()

    const sticker = await setupCleanScannedBill(wrapper)

    // Click "Add Line" under Fees & Taxes and give it a value
    const addLineBtn = wrapper.findAll('button').find(b => b.text().trim() === 'Add Line')
    expect(addLineBtn).toBeDefined()
    await addLineBtn!.trigger('click')
    store.adjustments[0].name = 'Tax'
    store.adjustments[0].value = 5
    await nextTick()

    expect(sticker.text()).toContain('$71.00')
    expect(sticker.text()).not.toContain('The AI scan may have misread a number.')
    expect(sticker.findAll('button').find(b => /report/i.test(b.text()))).toBeUndefined()

    // Click "Add Row" under Review Items and give it a price
    const addRowBtn = wrapper.findAll('button').find(b => b.text().trim() === 'Add Row')
    expect(addRowBtn).toBeDefined()
    await addRowBtn!.trigger('click')
    store.items[store.items.length - 1].name = 'Extra Drink'
    store.items[store.items.length - 1].price = 10
    await nextTick()

    expect(sticker.text()).toContain('$81.00')
    expect(sticker.text()).not.toContain('The AI scan may have misread a number.')
    expect(sticker.findAll('button').find(b => /report/i.test(b.text()))).toBeUndefined()

    wrapper.unmount()
  })

  test('keeps banner hidden for a scanned Bill whose printed total includes a scanned tip, and still shows banner for a genuine OCR misread', async () => {
    const wrapper = mount(App, { global: { plugins: [PrimeVue] } })
    await flushPromises()

    store.step = 'edit'
    store.currencySymbol = '$'
    store.items = [{ id: 'i1', name: 'Steak', price: 50, quantity: 1, assignedTo: [], origin: 'scanned' }]
    store.tipInput = 10
    store.tipType = 'flat'
    store.tipOrigin = 'scanned'
    store.scannedTipAmount = 10
    store.expectedTotal = 60
    await nextTick()

    const sticker = wrapper.find('.receipt-totals-sticker')
    expect(sticker.text()).toContain('$60.00')
    expect(sticker.text()).not.toContain('The AI scan may have misread a number.')

    // Genuine OCR misread: items $30 vs expected $75, no tip
    store.items = [{ id: 'i2', name: 'Dinner', price: 30, quantity: 1, assignedTo: [], origin: 'scanned' }]
    store.tipInput = 0
    store.tipType = 'flat'
    store.tipOrigin = 'scanned'
    store.scannedTipAmount = 0
    store.expectedTotal = 75
    await nextTick()

    expect(sticker.text()).toContain('The AI scan may have misread a number.')
    expect(sticker.text()).toContain('Diff: $-45.00')
    expect(sticker.findAll('button').find(b => b.text().trim() === 'Report Issue')).toBeDefined()

    wrapper.unmount()
  })
})
