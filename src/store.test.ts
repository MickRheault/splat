import { describe, expect, test, beforeEach, afterEach, vi } from 'vitest'

let isNativeVal = false

const mockPreferencesRemove = vi.fn()
const mockPreferencesGet = vi.fn()
const mockPreferencesSet = vi.fn()

vi.mock('@capacitor/preferences', () => {
  return {
    Preferences: {
      get: (...args: any[]) => mockPreferencesGet(...args),
      set: (...args: any[]) => mockPreferencesSet(...args),
      remove: (...args: any[]) => mockPreferencesRemove(...args),
    }
  }
})

vi.mock('@capacitor/core', () => {
  return {
    Capacitor: {
      isNativePlatform: () => isNativeVal,
      getPlatform: () => isNativeVal ? 'android' : 'web',
    },
    registerPlugin: () => ({})
  }
})

vi.mock('@capgo/capacitor-updater', () => {
  return {
    CapacitorUpdater: {
      getDeviceId: () => Promise.resolve({ deviceId: 'cap-device-123' })
    }
  }
})

vi.mock('@revenuecat/purchases-capacitor', () => {
  return {
    Purchases: {
      getCustomerInfo: () => Promise.resolve({ entitlements: { active: {} }, allPurchasedProductIdentifiers: [] }),
      configure: () => Promise.resolve({}),
      setLogLevel: () => Promise.resolve({}),
    },
    LOG_LEVEL: {
      DEBUG: 0,
    },
  }
})

import {
  store,
  itemsSubtotal,
  tipAmount,
  totalAdjustments,
  totalBill,
  scannedBillTotal,
  receiptComparableTotal,
  hasTotalMismatch,
  totalMismatchDiff,
  billBreakdown,
  shareTextSummary,
  calculateSplitBreakdown,
  canReportOcrError
} from './store'
import { API_BASE_URL } from './config'

describe('Splat Core Store & Math Logic', () => {
  beforeEach(() => {
    isNativeVal = false
    mockPreferencesRemove.mockReset()
    mockPreferencesGet.mockReset()
    mockPreferencesSet.mockReset()
    store.reset()
  })

  describe('Participant Management', () => {
    test('should add a participant with trimmed name', () => {
      store.addParticipant('  Alice  ')
      expect(store.participants).toHaveLength(1)
      expect(store.participants[0].name).toBe('Alice')
      expect(store.participants[0].id).toBeDefined()
    })

    test('should not add a participant with empty name', () => {
      store.addParticipant('')
      store.addParticipant('   ')
      expect(store.participants).toHaveLength(0)
    })

    test('should remove a participant and clean up assignments', () => {
      store.addParticipant('Alice')
      store.addParticipant('Bob')
      const aliceId = store.participants[0].id
      const bobId = store.participants[1].id

      // Add item and assign to both
      store.addItem('Pizza', 20)
      
      // Manually assign both
      store.items[0].assignedTo = [aliceId, bobId]

      // Remove Alice
      store.removeParticipant(aliceId)
      expect(store.participants).toHaveLength(1)
      expect(store.participants[0].id).toBe(bobId)
      expect(store.items[0].assignedTo).toEqual([bobId])
    })

    test('should set participant count and preserve existing participants and their assignments', () => {
      store.addParticipant('Alice')
      const aliceId = store.participants[0].id
      store.addItem('Truffle Fries', 15)
      expect(store.items[0].assignedTo).toEqual([aliceId])

      store.setParticipantCount(4)
      expect(store.participants).toHaveLength(4)
      expect(store.participants[0].name).toBe('Alice')
      expect(store.participants[1].name).toBe('Person 2')
      expect(store.items[0].assignedTo).toEqual([aliceId])
    })

    test('should auto-assign newly added participant to items assigned to everyone', () => {
      store.addParticipant('Alice')
      store.addParticipant('Bob')
      const aliceId = store.participants[0].id
      const bobId = store.participants[1].id
      
      store.addItem('Truffle Fries', 15)
      expect(store.items[0]!.assignedTo).toEqual([aliceId, bobId])

      store.addParticipant('Charlie')
      const charlieId = store.participants[2].id
      expect(store.items[0]!.assignedTo).toEqual([aliceId, bobId, charlieId])
      expect(store.items[0]!.assignedQuantities![charlieId]).toBe(1)
    })

    test('should truncate participants when setting count less than current count', () => {
      store.addParticipant('Alice')
      store.addParticipant('Bob')
      const aliceId = store.participants[0].id
      
      store.addItem('Tacos', 10)
      
      store.setParticipantCount(1)
      expect(store.participants).toHaveLength(1)
      expect(store.participants[0].name).toBe('Alice')
      expect(store.items[0]!.assignedTo).toEqual([aliceId])
    })
  })

  describe('Item Management', () => {
    test('should add an item with default assignment to all current participants', () => {
      store.addParticipant('Alice')
      store.addParticipant('Bob')
      const aliceId = store.participants[0].id
      const bobId = store.participants[1].id

      store.addItem('Tacos', 15)
      expect(store.items).toHaveLength(1)
      expect(store.items[0].name).toBe('Tacos')
      expect(store.items[0].price).toBe(15)
      expect(store.items[0].assignedTo).toEqual([aliceId, bobId])
    })

    test('should remove an item', () => {
      store.addItem('Beer', 5)
      const id = store.items[0].id
      store.removeItem(id)
      expect(store.items).toHaveLength(0)
    })

    test('should toggle item assignment', () => {
      store.addParticipant('Alice')
      const aliceId = store.participants[0].id
      store.addItem('Soda', 3)
      const itemId = store.items[0].id

      // Currently assigned (since Alice existed before addItem)
      expect(store.items[0].assignedTo).toContain(aliceId)

      // Toggle off
      store.toggleItemAssignment(itemId, aliceId)
      expect(store.items[0].assignedTo).not.toContain(aliceId)

      // Toggle back on
      store.toggleItemAssignment(itemId, aliceId)
      expect(store.items[0].assignedTo).toContain(aliceId)
    })
  })

  describe('Proportional Split Math', () => {
    test('should calculate subtotal, tip, and total bill correctly', () => {
      store.addItem('Burger', 10)
      store.addItem('Fries', 5)
      
      expect(itemsSubtotal.value).toBe(15)

      // Flat tip
      store.tipInput = 3
      store.tipType = 'flat'
      expect(tipAmount.value).toBe(3)
      expect(totalBill.value).toBe(18)

      // Percentage tip
      store.tipInput = 20
      store.tipType = 'percentage'
      expect(tipAmount.value).toBe(3) // 20% of 15 is 3
      expect(totalBill.value).toBe(18)
    })

    test('should calculate proportional shares for simple equal split', () => {
      store.addParticipant('Alice')
      store.addParticipant('Bob')
      const aliceId = store.participants[0].id
      const bobId = store.participants[1].id

      store.addItem('Steak', 40)
      store.addItem('Salad', 10) // Total subtotal = 50

      store.addAdjustment('Tax', 5)  // 10% tax
      store.tipInput = 10 // 20% tip ($10)
      store.tipType = 'flat'

      // Total bill = 50 + 5 + 10 = 65
      // Each person is assigned to all items, so split is equal
      const breakdown = billBreakdown.value
      expect(breakdown).toHaveLength(2)
      
      const aliceBreakdown = breakdown.find(p => p.id === aliceId)!
      const bobBreakdown = breakdown.find(p => p.id === bobId)!

      expect(aliceBreakdown.subtotal).toBe(25)
      expect(aliceBreakdown.tax).toBe(2.5)
      expect(aliceBreakdown.tip).toBe(5)
      expect(aliceBreakdown.total).toBe(32.5)

      expect(bobBreakdown.subtotal).toBe(25)
      expect(bobBreakdown.tax).toBe(2.5)
      expect(bobBreakdown.tip).toBe(5)
      expect(bobBreakdown.total).toBe(32.5)
    })

    test('should calculate proportional shares for asymmetric split', () => {
      store.addParticipant('Alice')
      store.addParticipant('Bob')
      const aliceId = store.participants[0].id
      const bobId = store.participants[1].id

      // Alice only has Burger
      store.addItem('Burger', 15)
      store.items[0].assignedTo = [aliceId]

      // Bob only has Salad
      store.addItem('Salad', 5)
      store.items[1].assignedTo = [bobId]

      // Shared item (Fries)
      store.addItem('Fries', 10)
      store.items[2].assignedTo = [aliceId, bobId]

      // Subtotals:
      // Alice = 15 (Burger) + 5 (half Fries) = 20
      // Bob = 5 (Salad) + 5 (half Fries) = 10
      // Total subtotal = 30
      
      store.addAdjustment('Tax', 3)  // 10% tax
      store.tipInput = 6  // 20% tip
      store.tipType = 'flat'
      // Total bill = 30 + 3 + 6 = 39

      const breakdown = billBreakdown.value
      const aliceBreakdown = breakdown.find(p => p.id === aliceId)!
      const bobBreakdown = breakdown.find(p => p.id === bobId)!

      // Alice owes 2/3 of tax & tip
      expect(aliceBreakdown.subtotal).toBe(20)
      expect(aliceBreakdown.tax).toBe(2)
      expect(aliceBreakdown.tip).toBe(4)
      expect(aliceBreakdown.total).toBe(26)

      // Bob owes 1/3 of tax & tip
      expect(bobBreakdown.subtotal).toBe(10)
      expect(bobBreakdown.tax).toBe(1)
      expect(bobBreakdown.tip).toBe(2)
      expect(bobBreakdown.total).toBe(13)

      expect(aliceBreakdown.total + bobBreakdown.total).toBe(39)
    })

    test('should apply penny-rounding correction to equal total bill exactly', () => {
      store.addParticipant('Alice')
      store.addParticipant('Bob')
      store.addParticipant('Charlie')
      
      const aliceId = store.participants[0].id
      const bobId = store.participants[1].id
      const charlieId = store.participants[2].id

      // $10 shared dinner split 3 ways
      store.addItem('Dinner', 10)
      store.items[0].assignedTo = [aliceId, bobId, charlieId]

      // Subtotal = 10. Each person share = 3.3333...
      // Without rounding correction: 3.33 + 3.33 + 3.33 = 9.99 (missing $0.01)
      const breakdown = billBreakdown.value
      
      const sum = breakdown.reduce((acc, p) => acc + p.total, 0)
      expect(sum).toBe(10.00) // Corrected sum must be exactly 10.00

      // Verify that one person absorbed the extra penny
      const totals = breakdown.map(p => p.total).sort()
      expect(totals).toEqual([3.33, 3.33, 3.34])
    })
  })

  describe('LocalStorage Persistence', () => {
    test('should save state to localStorage', () => {
      const setItemSpy = vi.spyOn(Storage.prototype, 'setItem')
      
      store.addParticipant('Alice')
      store.addItem('Salad', 10)
      store.saveToLocalStorage()
      
      expect(setItemSpy).toHaveBeenCalled()
      const lastCallIndex = setItemSpy.mock.calls.length - 1
      const callArg = JSON.parse(setItemSpy.mock.calls[lastCallIndex][1])
      expect(callArg.participants[0].name).toBe('Alice')
      expect(callArg.items[0].name).toBe('Salad')
      
      setItemSpy.mockRestore()
    })

    test('should load state from localStorage', async () => {
      const mockState = {
        step: 'edit',
        items: [{ id: '1', name: 'Water', price: 2.50, assignedTo: [] }],
        participants: [{ id: 'p1', name: 'Bob' }],
        adjustments: [{ id: 'a1', name: 'Tax', value: 0.50 }],
        tipInput: 10,
        tipType: 'percentage'
      }
      const getItemSpy = vi.spyOn(Storage.prototype, 'getItem').mockReturnValue(JSON.stringify(mockState))
      
      await store.loadFromLocalStorage()
      
      // Cold open always starts on home (capture), step not restored
      expect(store.step).toBe('capture')
      expect(store.participants).toHaveLength(1)
      expect(store.participants[0].name).toBe('Bob')
      expect(store.items).toHaveLength(1)
      expect(store.items[0].name).toBe('Water')
      expect(totalAdjustments.value).toBe(0.50)
      
      getItemSpy.mockRestore()
    })
  })

  describe('Mock OCR Parser', () => {
    test('should simulate OCR parsing and populate store', () => {
      vi.useFakeTimers()
      store.apiKey = ''
      
      store.simulateOCR('mock_image_data_uri')
      
      expect(store.isParsing).toBe(true)
      expect(store.receiptImage).toBe('mock_image_data_uri')
      
      vi.advanceTimersByTime(1500)
      
      expect(store.isParsing).toBe(false)
      expect(store.step).toBe('edit')
      expect(store.items.length).toBeGreaterThan(0)
      expect(totalAdjustments.value).toBeGreaterThan(0)
      expect(store.tipInput).toBe(0)
    })

    test('should reset participants list when starting a new OCR scan', () => {
      // 1. Populate store with previous split data
      store.addParticipant('Alice')
      store.addItem('Pizza', 20)
      expect(store.participants).toHaveLength(1)

      // 2. Start a new scan
      store.simulateOCR('demo_image_uri_0')

      // 3. Verify participants list is reset to empty
      expect(store.participants).toHaveLength(0)
    })


    test('billing outage shows a retry message and still allows manual splitting', async () => {
      store.usageInfo = { passType: null, freeScansUsed: 0, freeScansLimit: 3, freeScansRemaining: 3 }
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
        error: 'BILLING_UNAVAILABLE', message: 'Please retry shortly. Manual splitting is still available.'
      }), { status: 503 }))
      await store.parseWithGemini('data:image/jpeg;base64,abc')
      expect(store.ocrError).toBe('Please retry shortly. Manual splitting is still available.')
      expect(store.showPaywall).toBe(false)
      const requestBody = JSON.parse(fetchSpy.mock.calls[0]?.[1]?.body as string)
      expect(requestBody.deviceId).toEqual(expect.any(String))
      expect(requestBody).not.toHaveProperty('passType')
      store.addParticipant('Alice')
      store.addItem('Coffee', 5)
      expect(totalBill.value).toBe(5)
      fetchSpy.mockRestore()
    })

    test('should throw error if Gemini returns receipt validation error', async () => {
      store.apiKey = 'fake_key'
      const mockResponse = {
        candidates: [{
          content: {
            parts: [{
              text: JSON.stringify({ error: 'This image does not appear to be a valid receipt.' })
            }]
          }
        }]
      }
      
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => 
        Promise.resolve(new Response(JSON.stringify(mockResponse), { status: 200 }))
      )
      
      await store.parseWithGemini('fake_image')
      
      expect(store.ocrError).toBe('This image does not appear to be a valid receipt.')
      expect(store.step).toBe('capture')
      
      fetchSpy.mockRestore()
    })
  })

  describe('Sharing Plain-Text Summary Formatter', () => {
    test('should format sharing summary correctly', () => {
      store.addParticipant('Alice')
      store.addParticipant('Bob')
      const aliceId = store.participants[0].id
      const bobId = store.participants[1].id

      store.addItem('Burger', 10)
      store.items[0].assignedTo = [aliceId]
      
      store.addItem('Salad', 6)
      store.items[1].assignedTo = [bobId]

      store.addAdjustment('Tax', 1.60)
      store.tipInput = 3.20
      store.tipType = 'flat'

      const summary = shareTextSummary.value

      expect(summary).toContain('Splat split:')
      expect(summary).toContain('Alice')
      expect(summary).toContain('Bob')
      expect(summary).toContain('Subtotal:')
      expect(summary).toContain('Tax: $1.60')
      expect(summary).toContain('Tip: $3.20')
      expect(summary).toContain('Total Bill: $20.80')
    })
  })

  describe('Multi-Quantity Splits & Math', () => {
    test('should split cost proportionally based on assigned counts', () => {
      store.addParticipant('Alice')
      store.addParticipant('Bob')
      const aliceId = store.participants[0].id
      const bobId = store.participants[1].id

      // 3 beers for $15 ($5 each)
      store.addItem('Beer', 15)
      const item = store.items[0]
      item.quantity = 3
      item.assignedQuantities = {
        [aliceId]: 2,
        [bobId]: 1
      }
      item.assignedTo = [aliceId, bobId]

      const breakdown = billBreakdown.value
      const aliceBreakdown = breakdown.find(p => p.id === aliceId)
      const bobBreakdown = breakdown.find(p => p.id === bobId)

      expect(aliceBreakdown?.subtotal).toBe(10.00)
      expect(bobBreakdown?.subtotal).toBe(5.00)
    })

    test('should clear assignments for multi-quantity items correctly', () => {
      store.addParticipant('Alice')
      const aliceId = store.participants[0].id

      store.addItem('Beer', 15)
      const item = store.items[0]
      item.quantity = 3
      item.assignedQuantities = { [aliceId]: 2 }
      item.assignedTo = [aliceId]

      store.clearAllFromItem(item.id)
      expect(item.assignedTo).toEqual([])
      expect(item.assignedQuantities).toEqual({})
    })

    test('should assign all participants with 1 count using assignAllToItem', () => {
      store.addParticipant('Alice')
      store.addParticipant('Bob')
      const aliceId = store.participants[0].id
      const bobId = store.participants[1].id

      store.addItem('Beer', 15)
      const item = store.items[0]
      item.quantity = 2

      store.assignAllToItem(item.id)
      expect(item.assignedTo).toContain(aliceId)
      expect(item.assignedTo).toContain(bobId)
      expect(item.assignedQuantities?.[aliceId]).toBe(1)
      expect(item.assignedQuantities?.[bobId]).toBe(1)
    })

    test('should auto-assign unallocated items of quantity 1 and multi-quantity items to everyone by default', () => {
      store.addParticipant('Alice')
      store.addParticipant('Bob')
      const aliceId = store.participants[0].id
      const bobId = store.participants[1].id

      // Item 1: Quantity 1
      store.addItem('Pizza', 20, 1)
      const item1 = store.items[0]
      // Clear auto-assignment done by addItem for quantity 1
      store.clearAllFromItem(item1.id)

      // Item 2: Quantity 2
      store.addItem('Beer', 10, 2)
      const item2 = store.items[1]
      // Clear auto-assignment done by addItem for quantity 2
      store.clearAllFromItem(item2.id)

      expect(item1.assignedTo).toEqual([])
      expect(item2.assignedTo).toEqual([])

      store.autoAssignUnallocatedItems()

      // Item 1 (qty 1) should be assigned to everyone
      expect(item1.assignedTo).toContain(aliceId)
      expect(item1.assignedTo).toContain(bobId)
      
      // Item 2 (qty > 1) should be assigned to everyone and set to split evenly
      expect(item2.assignedTo).toContain(aliceId)
      expect(item2.assignedTo).toContain(bobId)
      expect(item2.isSplitEvenly).toBe(true)
    })


    test('should split multi-quantity item cost evenly when isSplitEvenly is true', () => {
      store.addParticipant('Alice')
      store.addParticipant('Bob')
      const aliceId = store.participants[0].id
      const bobId = store.participants[1].id

      // 4 bottles of wine for $100, split evenly between 2 people (Alice and Bob)
      store.addItem('Wine', 100)
      const item = store.items[0]
      item.quantity = 4
      item.isSplitEvenly = true
      item.assignedTo = [aliceId, bobId]

      const breakdown = billBreakdown.value
      const aliceBreakdown = breakdown.find(p => p.id === aliceId)
      const bobBreakdown = breakdown.find(p => p.id === bobId)

      // Even split: $50 each
      expect(aliceBreakdown?.subtotal).toBe(50.00)
      expect(bobBreakdown?.subtotal).toBe(50.00)
      
      // Verification of clean item name in list
      expect(aliceBreakdown?.items[0].name).toBe('Wine')
    })
  })

  describe('History & Image Storage', () => {
    test('should save split to history and handle separate image storage', async () => {
      store.addParticipant('Alice')
      store.addItem('Pizza', 20)
      store.receiptImage = 'data:image/png;base64,fakeimagecontent'

      await store.saveToHistory()

      // Verify it was added to splat_history in localStorage
      const historyStr = localStorage.getItem('splat_history')
      expect(historyStr).toBeDefined()
      const history = JSON.parse(historyStr || '[]')
      expect(history).toHaveLength(1)
      expect(history[0].splitId).toBe(store.splitId)
      // Confirm the image is NOT in the main history JSON object to keep it light
      expect(history[0].receiptImage).toBeUndefined()

      // Verify the image was stored in its own key
      const storedImage = localStorage.getItem(`splat_image_${store.splitId}`)
      expect(storedImage).toBe('data:image/png;base64,fakeimagecontent')
    })

    test('should load split and restore the image correctly', async () => {
      store.addParticipant('Alice')
      store.addItem('Pizza', 20)
      
      const splitId = 'test_split_id'
      const historyEntry = {
        splitId,
        billName: 'Test Bill',
        timestamp: Date.now(),
        participantsCount: 1,
        totalBill: 20,
        items: [{ id: 'item_1', name: 'Pizza', price: 20, quantity: 1, assignedTo: [] }],
        participants: [{ id: 'p_1', name: 'Alice' }],
        adjustments: [],
        tipInput: 0,
        tipType: 'flat'
      }

      // Store fake image
      localStorage.setItem(`splat_image_${splitId}`, 'data:image/png;base64,restoredimage')

      await store.loadSplit(historyEntry)

      expect(store.splitId).toBe(splitId)
      expect(store.receiptImage).toBe('data:image/png;base64,restoredimage')
    })
  })

  describe('Stateless Split Breakdown Calculation Helper', () => {
    test('should compute correct participant totals proportionally', () => {
      const splitData = {
        splitId: 'test-split-123',
        billName: 'Stateless Split Test',
        timestamp: Date.now(),
        participantsCount: 2,
        totalBill: 33, // 30 items + 3 adjustments
        currencySymbol: '$',
        items: [
          { id: '1', name: 'Pizza', price: 20, assignedTo: ['alice'], quantity: 1, assignedQuantities: {} },
          { id: '2', name: 'Drink', price: 10, assignedTo: ['bob'], quantity: 1, assignedQuantities: {} }
        ],
        participants: [
          { id: 'alice', name: 'Alice' },
          { id: 'bob', name: 'Bob' }
        ],
        adjustments: [
          { id: 'tax', name: 'Tax', value: 3, type: 'flat' }
        ],
        tipInput: 0,
        tipType: 'flat'
      }

      const breakdown = calculateSplitBreakdown(splitData)
      expect(breakdown).toHaveLength(2)

      const aliceBreakdown = breakdown.find((p: any) => p.id === 'alice')
      const bobBreakdown = breakdown.find((p: any) => p.id === 'bob')

      expect(aliceBreakdown).toBeDefined()
      expect(bobBreakdown).toBeDefined()

      // Alice: Subtotal $20, Share of Adjustments: 20/30 * $3 = $2. Total: $22
      expect(aliceBreakdown!.subtotal).toBe(20)
      expect(aliceBreakdown!.tax).toBe(2)
      expect(aliceBreakdown!.total).toBe(22)

      // Bob: Subtotal $10, Share of Adjustments: 10/30 * $3 = $1. Total: $11
      expect(bobBreakdown!.subtotal).toBe(10)
      expect(bobBreakdown!.tax).toBe(1)
      expect(bobBreakdown!.total).toBe(11)
    })

    test('should compute correct participant totals with percentage adjustments, percentage tips, and multi-quantity uneven allocations', () => {
      const splitData = {
        splitId: 'test-split-456',
        billName: 'Complex Stateless Split Test',
        timestamp: Date.now(),
        participantsCount: 2,
        currencySymbol: '$',
        items: [
          { 
            id: '1', 
            name: 'Pizzas', 
            price: 40, 
            quantity: 2, 
            isSplitEvenly: false,
            assignedTo: ['alice', 'bob'], 
            assignedQuantities: { alice: 1, bob: 1 } 
          }
        ],
        participants: [
          { id: 'alice', name: 'Alice' },
          { id: 'bob', name: 'Bob' }
        ],
        adjustments: [
          { id: 'tax', name: 'Tax', value: 10, type: 'percent' }
        ],
        tipInput: 15,
        tipType: 'percentage'
      }

      const breakdown = calculateSplitBreakdown(splitData)
      expect(breakdown).toHaveLength(2)

      const aliceBreakdown = breakdown.find((p: any) => p.id === 'alice')
      const bobBreakdown = breakdown.find((p: any) => p.id === 'bob')

      expect(aliceBreakdown).toBeDefined()
      expect(bobBreakdown).toBeDefined()

      // Items Subtotal = $40.
      // Alice share: 1/2 of Pizzas = $20 subtotal.
      // Bob share: 1/2 of Pizzas = $20 subtotal.
      // Adjustments (10% of subtotal): $4 total. Alice share = $2, Bob share = $2.
      // Tip (15% of subtotal): $6 total. Alice share = $3, Bob share = $3.
      // Alice Total = 20 + 2 + 3 = 25.
      // Bob Total = 20 + 2 + 3 = 25.
      expect(aliceBreakdown!.subtotal).toBe(20)
      expect(aliceBreakdown!.tax).toBe(2)
      expect(aliceBreakdown!.tip).toBe(3)
      expect(aliceBreakdown!.total).toBe(25)
      expect(aliceBreakdown!.items).toHaveLength(1)
      expect(aliceBreakdown!.items[0].name).toBe('Pizzas (x1)')
    })

    test('should compute correct participant totals with percentage tip type (percentage vs percent)', () => {
      const splitData = {
        splitId: 'test-split-789',
        billName: 'Percentage Tip Test',
        timestamp: Date.now(),
        participantsCount: 2,
        currencySymbol: '$',
        items: [
          { id: '1', name: 'Burger', price: 12.50, assignedTo: ['alice', 'bob'], quantity: 1, assignedQuantities: {} }
        ],
        participants: [
          { id: 'alice', name: 'Alice' },
          { id: 'bob', name: 'Bob' }
        ],
        adjustments: [],
        tipInput: 18,
        tipType: 'percentage'
      }

      const breakdown = calculateSplitBreakdown(splitData)
      expect(breakdown).toHaveLength(2)

      const aliceBreakdown = breakdown.find((p: any) => p.id === 'alice')
      const bobBreakdown = breakdown.find((p: any) => p.id === 'bob')

      expect(aliceBreakdown).toBeDefined()
      expect(bobBreakdown).toBeDefined()

      // Items Subtotal = $12.50.
      // Tip (18% of $12.50) = $2.25.
      // Total Bill = $14.75.
      // Alice Total = 6.25 + 1.125 (rounded/corrected: Alice gets 7.37, Bob gets 7.38)
      // Since Bob gets the penny rounding correction:
      // Alice Total: $7.37
      // Bob Total: $7.38
      expect(aliceBreakdown!.subtotal).toBe(6.25)
      expect(aliceBreakdown!.total).toBe(7.37)
      expect(bobBreakdown!.subtotal).toBe(6.25)
      expect(bobBreakdown!.total).toBe(7.38)
    })

    test('should clamp final participant total to 0.00 if negative subtotal exceeds adjustments', () => {
      const splitData = {
        items: [
          { id: 'item1', name: 'Meal', price: 20, quantity: 1, assignedTo: ['alice'] },
          { id: 'item2', name: 'Discount coupon', price: -50, quantity: 1, assignedTo: ['alice'] },
          { id: 'item3', name: 'Meal 2', price: 100, quantity: 1, assignedTo: ['bob'] }
        ],
        participants: [
          { id: 'alice', name: 'Alice' },
          { id: 'bob', name: 'Bob' }
        ],
        adjustments: [
          { id: 'tax', name: 'Tax', value: 10, type: 'flat' }
        ],
        tipInput: 0,
        tipType: 'flat'
      }

      const breakdown = calculateSplitBreakdown(splitData)
      const aliceBreakdown = breakdown.find((p: any) => p.id === 'alice')
      const bobBreakdown = breakdown.find((p: any) => p.id === 'bob')

      expect(aliceBreakdown).toBeDefined()
      expect(bobBreakdown).toBeDefined()

      // Alice raw: subtotal = -30, ratio = -30/70. Clamped to 0.00
      expect(aliceBreakdown!.subtotal).toBe(-30)
      expect(aliceBreakdown!.total).toBe(0)

      // Bob raw: subtotal = 100, ratio = 100/70.
      // Rounding error correction distributes remaining bill amount to Bob.
      // Total Bill = 70 + 10 = 80. Alice pays 0, so Bob must pay exactly 80.
      expect(bobBreakdown!.total).toBe(80)
    })
  })

  describe('isModified Modification Tracking', () => {
    beforeEach(() => {
      store.reset()
    })

    test('should initialize isModified to false', () => {
      expect(store.isModified).toBe(false)
    })

    test('should set isModified to true when mutations occur', () => {
      store.addItem('Pizzas', 12)
      expect(store.isModified).toBe(true)
    })

    test('should reset isModified to false on reset()', () => {
      store.addItem('Gas', 40)
      expect(store.isModified).toBe(true)
      store.reset()
      expect(store.isModified).toBe(false)
    })

    test('should reset isModified to false on loadSplit()', async () => {
      const mockSplit = {
        splitId: 'split_123',
        billName: 'Trip Dinner',
        items: [{ id: 'item_1', name: 'Dinner', price: 50, quantity: 1, assignedTo: [] }],
        participants: [],
        adjustments: [],
        tipInput: 0,
        tipType: 'percentage',
        currencySymbol: '$'
      }
      store.addItem('Snacks', 15)
      expect(store.isModified).toBe(true)
      await store.loadSplit(mockSplit)
      expect(store.isModified).toBe(false)
    })
  })

  describe('Storage & Capacitor Native Platform Coverage', () => {
    test('should invoke Preferences set/get on native platform', async () => {
      isNativeVal = true
      mockPreferencesGet.mockResolvedValue({ value: JSON.stringify({ billName: 'Native Split Test' }) })
      
      await store.loadFromLocalStorage()
      expect(mockPreferencesGet).toHaveBeenCalledWith({ key: 'splat_store' })
      expect(store.billName).toBe('Native Split Test')

      await store.saveToLocalStorage()
      expect(mockPreferencesSet).toHaveBeenCalledWith({
        key: 'splat_store',
        value: expect.any(String)
      })
    })

    test('should handle Preferences get/set error gracefully', async () => {
      isNativeVal = true
      mockPreferencesGet.mockRejectedValue(new Error('Preferences read error'))
      mockPreferencesSet.mockRejectedValue(new Error('Preferences write error'))

      // Should not throw
      await expect(store.loadFromLocalStorage()).resolves.not.toThrow()
      await expect(store.saveToLocalStorage()).resolves.not.toThrow()
    })

    test('should handle clearSimulatedUsage and fetchUsage on native platform', async () => {
      isNativeVal = true
      mockPreferencesRemove.mockResolvedValue({})
      
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
        Promise.resolve(new Response(JSON.stringify({ passType: 'trip', freeScansRemaining: 5 }), { status: 200 }))
      )

      await store.clearSimulatedUsage()
      expect(mockPreferencesRemove).toHaveBeenCalledWith({ key: 'splat_simulated_usage' })
      
      fetchSpy.mockRestore()
    })

    test('should fetch usage on native platform', async () => {
      isNativeVal = true
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
        Promise.resolve(new Response(JSON.stringify({ passType: 'trip', freeScansRemaining: 5 }), { status: 200 }))
      )

      await store.fetchUsage()
      expect(fetchSpy).toHaveBeenCalled()
      
      fetchSpy.mockRestore()
    })
  })

  describe('OCR parseWithGemini Edge Cases and Errors', () => {
    test('should set ocrError when image format is invalid', async () => {
      vi.stubEnv('DEV', true)
      vi.stubEnv('MODE', 'development')
      
      store.apiKey = 'key'
      await store.parseWithGemini('invalid_image_string')
      expect(store.ocrError).toContain('Invalid image format')

      vi.unstubAllEnvs()
    })

    test('should set ocrError when Gemini API response is not ok', async () => {
      vi.stubEnv('DEV', true)
      vi.stubEnv('MODE', 'development')
      
      store.apiKey = 'key'
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
        Promise.resolve(new Response('Internal Server Error', { status: 500 }))
      )

      await store.parseWithGemini('data:image/png;base64,abcdef')
      expect(store.ocrError).toContain('Gemini API returned status 500')
      
      fetchSpy.mockRestore()
      vi.unstubAllEnvs()
    })

    test('should set ocrError when serverless endpoint fails', async () => {
      store.apiKey = '' // Trigger serverless path
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
        Promise.resolve(new Response(JSON.stringify({ error: 'Serverless rate limit' }), { status: 429 }))
      )

      await store.parseWithGemini('data:image/png;base64,abcdef')
      expect(store.ocrError).toContain('Serverless rate limit')
      fetchSpy.mockRestore()
    })

    test('should handle LIMIT_EXCEEDED error in catch block', async () => {
      store.apiKey = 'key'
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('LIMIT_EXCEEDED'))

      await store.parseWithGemini('data:image/png;base64,abcdef')
      expect(store.showPaywall).toBe(true)
      expect(store.ocrError).toBe('Scan limit reached. Upgrade to continue!')
      
      fetchSpy.mockRestore()
    })

    test('should handle RATE_LIMIT_EXCEEDED error in catch block', async () => {
      store.apiKey = 'key'
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('RATE_LIMIT_EXCEEDED'))

      await store.parseWithGemini('data:image/png;base64,abcdef')
      expect(store.ocrError).toBe('Rate limit reached (max 4 scans per minute). Please wait a moment.')
      
      fetchSpy.mockRestore()
    })

    test('should handle timeout AbortError in catch block', async () => {
      store.apiKey = 'key'
      const abortError = new Error('Request timed out after 45 seconds.')
      abortError.name = 'AbortError'
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(abortError)

      await store.parseWithGemini('data:image/png;base64,abcdef')
      expect(store.ocrError).toBe('Request timed out after 45 seconds.')
      
      fetchSpy.mockRestore()
    })

    test('should categorize items split evenly for transport or lodging', async () => {
      vi.stubEnv('DEV', true)
      vi.stubEnv('MODE', 'development')
      
      store.apiKey = 'key'
      const mockResponse = {
        candidates: [{
          content: {
            parts: [{
              text: JSON.stringify({
                category: 'lodging',
                restaurant: 'Hotel',
                items: [{ name: 'Room', price: 100, quantity: 1 }]
              })
            }]
          }
        }]
      }
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
        Promise.resolve(new Response(JSON.stringify(mockResponse), { status: 200 }))
      )

      await store.parseWithGemini('data:image/png;base64,abcdef')
      expect(store.items[0].isSplitEvenly).toBe(true)
      
      fetchSpy.mockRestore()
      vi.unstubAllEnvs()
    })

    test('should auto-reconcile inverted adjustment/rounding sign to match expected receipt total', async () => {
      vi.stubEnv('DEV', true)
      vi.stubEnv('MODE', 'development')

      store.apiKey = 'key'
      // Simulating Andre table 15 receipt: subtotal 10940 + tax 765.80 + rounding parsed as -0.20 instead of +0.20, total: 11706
      const mockResponse = {
        candidates: [{
          content: {
            parts: [{
              text: JSON.stringify({
                restaurant: 'ANDRE',
                total: 11706.00,
                currencySymbol: '฿',
                items: [
                  { name: 'Rossini', price: 1880, quantity: 2 },
                  { name: 'Other items', price: 9060, quantity: 1 }
                ],
                adjustments: [
                  { name: 'VAT (7%)', value: 765.80 },
                  { name: 'Rounding', value: -0.20 } // Inverted sign
                ],
                tip: 0
              })
            }]
          }
        }]
      }
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
        Promise.resolve(new Response(JSON.stringify(mockResponse), { status: 200 }))
      )

      await store.parseWithGemini('data:image/png;base64,abcdef')

      expect(store.expectedTotal).toBe(11706.00)
      // Rounding sign should be auto-corrected from -0.20 to +0.20
      const roundingAdj = store.adjustments.find(a => a.name === 'Rounding')
      expect(roundingAdj?.value).toBe(0.20)
      expect(totalBill.value).toBe(11706.00)

      fetchSpy.mockRestore()
      vi.unstubAllEnvs()
    })
  })

  describe('History Database Error Handling', () => {
    test('should log error when saveToHistory fails', async () => {
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      isNativeVal = true
      mockPreferencesSet.mockRejectedValue(new Error('Preferences write error'))

      await store.saveToHistory()
      expect(consoleSpy).toHaveBeenCalledWith('Failed to save split history', expect.any(Error))

      consoleSpy.mockRestore()
    })
  })

  describe('Pending Scan Persistence & Recovery (Issue #43)', () => {
    test('should store pending scan and recover if within 10 minutes', async () => {
      await store.setPendingScan('data:image/png;base64,pending123')
      expect(store.pendingScanImage).toBe('data:image/png;base64,pending123')
      expect(store.pendingScanTimestamp).toBeDefined()

      const hasPending = await store.checkPendingScan()
      expect(hasPending).toBe(true)
      expect(store.pendingScanImage).toBe('data:image/png;base64,pending123')

      await store.clearPendingScan()
      expect(store.pendingScanImage).toBeNull()
      expect(store.pendingScanTimestamp).toBeNull()

      const hasPendingAfterClear = await store.checkPendingScan()
      expect(hasPendingAfterClear).toBe(false)
    })

    test('should discard expired pending scan older than 10 minutes', async () => {
      const oldTimestamp = Date.now() - (11 * 60 * 1000) // 11 mins ago
      localStorage.setItem('splat_pending_scan', JSON.stringify({
        image: 'data:image/png;base64,oldscan',
        timestamp: oldTimestamp
      }))

      const hasPending = await store.checkPendingScan()
      expect(hasPending).toBe(false)
      expect(store.pendingScanImage).toBeNull()
    })
  })

  describe('Image Compressor & Usage Limits Edge Cases', () => {

    test('should block parseWithGemini and simulateOCR when scans are exhausted', async () => {
      store.usageInfo = {
        passType: null,
        freeScansUsed: 5,
        freeScansLimit: 3,
        freeScansRemaining: 0
      }

      await store.parseWithGemini('data:image/png;base64,abcdef')
      expect(store.showPaywall).toBe(true)
      expect(store.ocrError).toContain('Scan limit reached')

      store.ocrError = null
      store.showPaywall = false
      store.simulateOCR('data:image/png;base64,abcdef')
      expect(store.showPaywall).toBe(true)
      expect(store.ocrError).toContain('Scan limit reached')
    })

    test('should decrement simulated scan count', () => {
      store.setSimulatedUsage(null, 2)
      expect(store.simulatedUsage.freeScansRemaining).toBe(1)

      store.decrementSimulatedScan()
      expect(store.simulatedUsage.freeScansUsed).toBe(3)
      expect(store.simulatedUsage.freeScansRemaining).toBe(0)
    })

    test('should not decrement simulated scan count if passType is configured', () => {
      store.setSimulatedUsage('trip', 2)
      store.decrementSimulatedScan()
      expect(store.simulatedUsage.freeScansUsed).toBe(2)
    })

    test('should handle template templates and fallbacks in simulateOCR', () => {
      vi.useFakeTimers()
      
      // template 1
      store.simulateOCR('demo_image_uri_1')
      vi.advanceTimersByTime(1500)
      expect(store.billName).toContain('Avocado Bistro')

      // fallback / random template
      store.simulateOCR('demo_image_uri_random')
      vi.advanceTimersByTime(1500)
      expect(store.billName).toBeDefined()

      vi.useRealTimers()
    })

    test('should invoke parseWithGemini inside simulateOCR when not in test mode', () => {
      vi.stubEnv('MODE', 'development')
      const spy = vi.spyOn(store, 'parseWithGemini').mockResolvedValue(undefined)
      
      store.simulateOCR('data:image/png;base64,abcdef')
      expect(spy).toHaveBeenCalledWith('data:image/png;base64,abcdef')
      
      spy.mockRestore()
      vi.unstubAllEnvs()
    })
  })

  describe('Storage Error Handler Catch Blocks', () => {
    test('loadSplit should handle image read error gracefully', async () => {
      const mockSplit = {
        splitId: 'split_img_err',
        billName: 'Error Split',
        items: [],
        participants: [],
        adjustments: [],
        tipInput: 0,
        tipType: 'percentage',
        currencySymbol: '$'
      }
      isNativeVal = true
      mockPreferencesGet.mockRejectedValue(new Error('Read error'))
      
      await store.loadSplit(mockSplit)
      expect(store.receiptImage).toBeNull()
    })

    test('loadFromLocalStorage handles corrupt JSON error gracefully', async () => {
      const originalJSONParse = JSON.parse
      JSON.parse = () => { throw new Error('JSON Parse Error') }
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

      await store.loadFromLocalStorage()
      expect(consoleSpy).toHaveBeenCalledWith('Failed to load from localStorage', expect.any(Error))

      JSON.parse = originalJSONParse
      consoleSpy.mockRestore()
    })

    test('saveToLocalStorage handles JSON stringify error gracefully', async () => {
      const originalStringify = JSON.stringify
      JSON.stringify = () => { throw new Error('Stringify Error') }
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

      await store.saveToLocalStorage()
      expect(consoleSpy).toHaveBeenCalledWith('Failed to save to localStorage', expect.any(Error))

      JSON.stringify = originalStringify
      consoleSpy.mockRestore()
    })

    test('saveToHistory should catch image write errors gracefully', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      isNativeVal = true
      mockPreferencesGet.mockResolvedValue({ value: '[]' })
      mockPreferencesSet.mockRejectedValue(new Error('Preferences write error'))
      
      store.receiptImage = 'data:image/png;base64,abcdef'
      await store.saveToHistory()
      
      expect(warnSpy).toHaveBeenCalledWith('Failed to compress/save history image', expect.any(Error))
      
      warnSpy.mockRestore()
      errorSpy.mockRestore()
    })

    test('loadFromLocalStorage recovers non-simulated usage info and migrates item assignedTo list', async () => {
      isNativeVal = true
      
      mockPreferencesGet.mockImplementation(({ key }) => {
        if (key === 'splat_simulated_usage') return Promise.resolve({ value: null })
        if (key === 'splat_usage_info') return Promise.resolve({ value: JSON.stringify({ passType: 'trip', freeScansRemaining: 0 }) })
        if (key === 'splat_store') {
          return Promise.resolve({
            value: JSON.stringify({
              splitId: 'split_load_test',
              billName: 'Load Test Bill',
              items: [{ id: 'item_1', name: 'Meal', price: 10, quantity: 1, assignedTo: ['alice'], assignedQuantities: {} }],
              participants: [{ id: 'alice', name: 'Alice' }],
              adjustments: []
            })
          })
        }
        return Promise.resolve({ value: null })
      })

      await store.loadFromLocalStorage()
      expect(store.usageInfo.passType).toBe('trip')
      expect(store.items[0]!.assignedQuantities!['alice']).toBe(1)
    })

    test('saveToHistory updates existing history entry if splitId matches', async () => {
      isNativeVal = true
      
      const mockHistory = [
        {
          splitId: 'matching_split_id',
          billName: 'Old Bill Name',
          items: [],
          participants: [],
          adjustments: [],
          tipInput: 0,
          tipType: 'percentage'
        }
      ]

      mockPreferencesGet.mockImplementation(({ key }) => {
        if (key === 'splat_history') return Promise.resolve({ value: JSON.stringify(mockHistory) })
        return Promise.resolve({ value: null })
      })

      store.splitId = 'matching_split_id'
      store.billName = 'New Bill Name'
      await store.saveToHistory()

      expect(mockPreferencesSet).toHaveBeenCalledWith({
        key: 'splat_history',
        value: expect.stringContaining('New Bill Name')
      })
    })
  })

  describe('Bug Fixes M-02 & M-03 Regression Tests', () => {
    test('M-02: billBreakdown and calculateSplitBreakdown fallback blank participant names to Person N', () => {
      store.reset()
      store.participants = [
        { id: 'p1', name: 'Maya' },
        { id: 'p2', name: 'Jordan' },
        { id: 'p3', name: '   ' }
      ]
      store.addItem('Shared pizza', 24.50, 1)
      store.items[0].assignedTo = ['p1', 'p2', 'p3']

      const breakdown = billBreakdown.value
      expect(breakdown).toHaveLength(3)
      expect(breakdown[0].name).toBe('Maya')
      expect(breakdown[1].name).toBe('Jordan')
      expect(breakdown[2].name).toBe('Person 3')

      const statelessBreakdown = calculateSplitBreakdown({
        participants: [
          { id: 'p1', name: 'Maya' },
          { id: 'p2', name: '' }
        ],
        items: [
          { id: 'item1', name: 'Pizza', price: 20, quantity: 1, assignedTo: ['p1', 'p2'] }
        ]
      })
      expect(statelessBreakdown[0].name).toBe('Maya')
      expect(statelessBreakdown[1].name).toBe('Person 2')
    })

    test('M-03: clearing all participants from an item leaves participant subtotals and split preview at 0.00', () => {
      store.reset()
      store.participants = [
        { id: 'p1', name: 'Maya' },
        { id: 'p2', name: 'Jordan' }
      ]
      store.addItem('Shared pizza', 24.50, 1)
      expect(store.items[0].assignedTo).toEqual(['p1', 'p2'])

      // Clear all assignments
      store.clearAllFromItem(store.items[0].id)
      expect(store.items[0].assignedTo).toEqual([])

      const breakdown = billBreakdown.value
      expect(breakdown[0].subtotal).toBe(0)
      expect(breakdown[0].total).toBe(0)
      expect(breakdown[1].subtotal).toBe(0)
      expect(breakdown[1].total).toBe(0)
      expect(breakdown[0].items).toHaveLength(0)
      expect(breakdown[1].items).toHaveLength(0)
    })

    test('M-06: rounding adjustment is tracked on participant breakdown and reconciles lines to total owed', () => {
      store.reset()
      store.participants = [
        { id: 'p1', name: 'Maya' },
        { id: 'p2', name: 'Jordan' },
        { id: 'p3', name: 'Person 3' }
      ]
      store.addItem('Shared pizza', 24.50, 1)
      store.tipInput = 18
      store.tipType = 'percentage'

      const breakdown = billBreakdown.value
      expect(breakdown).toHaveLength(3)
      
      // Total bill = 24.50 + 4.41 = 28.91
      // Sum of 3 participant totals must equal 28.91
      const totalSum = breakdown.reduce((sum, p) => sum + p.total, 0)
      expect(Math.round(totalSum * 100) / 100).toBe(28.91)

      // Maya receives -0.01 rounding correction
      const maya = breakdown[0]
      expect(maya.subtotal).toBe(8.17)
      expect(maya.tip).toBe(1.47)
      expect(maya.rounding).toBe(-0.01)
      expect(maya.total).toBe(9.63)
      expect(Math.round((maya.subtotal + maya.tax + maya.tip + maya.rounding) * 100) / 100).toBe(maya.total)

      // Summary text includes Rounding line
      expect(shareTextSummary.value).toContain('Rounding: -$0.01')
    })
  })

  describe('Inclusive Adjustments (#74)', () => {
    test('excludes Inclusive Adjustments from totalAdjustments, totalBill, and participant shares while keeping additive Adjustments', () => {
      store.reset()
      store.participants = [
        { id: 'p1', name: 'Alice' },
        { id: 'p2', name: 'Bob' }
      ]
      store.items = [
        { id: 'i1', name: 'Tartiflette', price: 1750, quantity: 1, assignedTo: ['p1'] },
        { id: 'i2', name: 'Cordon bleu', price: 1000, quantity: 1, assignedTo: ['p2'] }
      ]
      store.adjustments = [
        { id: 'a1', name: 'VAT', value: 179.91, included: true },
        { id: 'a2', name: 'Service Charge', value: 100 } // omitted included defaults to false (backwards-compatible)
      ]
      store.tipInput = 0
      store.tipType = 'flat'

      expect(totalAdjustments.value).toBe(100)
      expect(totalBill.value).toBe(2850)

      const breakdown = billBreakdown.value
      expect(breakdown[0].total + breakdown[1].total).toBeCloseTo(2850, 2)
      expect(breakdown[0].tax + breakdown[1].tax).toBeCloseTo(100, 2)

      // Toggling VAT from included -> additive adds 179.91 immediately to totalBill and billBreakdown
      store.toggleAdjustmentIncluded('a1')
      expect(store.adjustments[0].included).toBe(false)
      expect(totalAdjustments.value).toBeCloseTo(279.91, 2)
      expect(totalBill.value).toBeCloseTo(3029.91, 2)
      const toggledBreakdown = billBreakdown.value
      expect(Math.round((toggledBreakdown[0].total + toggledBreakdown[1].total) * 100) / 100).toBe(3029.91)
      expect(Math.round((toggledBreakdown[0].tax + toggledBreakdown[1].tax) * 100) / 100).toBe(279.91)

      // Toggling back returns to 2850 and updates Participant shares immediately
      store.toggleAdjustmentIncluded('a1')
      expect(store.adjustments[0].included).toBe(true)
      expect(totalBill.value).toBe(2850)
      const restoredBreakdown = billBreakdown.value
      expect(Math.round((restoredBreakdown[0].total + restoredBreakdown[1].total) * 100) / 100).toBe(2850)
      expect(Math.round((restoredBreakdown[0].tax + restoredBreakdown[1].tax) * 100) / 100).toBe(100)
    })

    test('calculateSplitBreakdown excludes Inclusive Adjustments and remains backwards-compatible with saved Bills', () => {
      const result = calculateSplitBreakdown({
        participants: [
          { id: 'p1', name: 'Alice' },
          { id: 'p2', name: 'Bob' }
        ],
        items: [
          { id: 'i1', name: 'Crème brulee', price: 2000, quantity: 1, assignedTo: ['p1'] },
          { id: 'i2', name: 'Tartiflette', price: 750, quantity: 1, assignedTo: ['p2'] }
        ],
        adjustments: [
          { id: 'a1', name: 'VAT', value: 179.91, included: true },
          { id: 'a2', name: 'Discount', value: -50 } // no included property -> additive
        ],
        tipInput: 0,
        tipType: 'flat'
      })

      const totalSum = result.reduce((sum: number, p: any) => sum + p.total, 0)
      expect(Math.round(totalSum * 100) / 100).toBe(2700)
      expect(Math.round((result[0].tax + result[1].tax) * 100) / 100).toBe(-50)
    })

    test('shareTextSummary labels Inclusive Adjustments as (included) in Bill summary and excludes them from Participant Adjustments', () => {
      store.reset()
      store.billName = '2026-11-29 - French Bistro'
      store.currencySymbol = '$'
      store.participants = [
        { id: 'p1', name: 'Alice' },
        { id: 'p2', name: 'Bob' }
      ]
      store.items = [
        { id: 'i1', name: 'Crème brulee', price: 1500, quantity: 1, assignedTo: ['p1'] },
        { id: 'i2', name: 'Tartiflette', price: 1250, quantity: 1, assignedTo: ['p2'] }
      ]
      store.adjustments = [
        { id: 'a1', name: 'VAT', value: 179.91, included: true },
        { id: 'a2', name: 'Zero VAT', value: 0, included: true },
        { id: 'a3', name: 'Cleared Adjustment', value: null as any, included: true }
      ]
      store.tipInput = 0
      store.tipType = 'flat'

      const summary = shareTextSummary.value
      expect(summary).toContain('🧾 Subtotal: $2750.00')
      expect(summary).toContain('🏛️ VAT (included): $179.91')
      expect(summary).not.toContain('Zero VAT')
      expect(summary).not.toContain('Cleared Adjustment')
      expect(summary).toContain('💰 Total Bill: $2750.00')
      expect(summary).not.toContain('Adjustments/Fees:')

      // Mixed Bill: additive Service Charge applies to Participant Adjustments while Inclusive VAT does not
      store.adjustments.push({ id: 'a4', name: 'Service Charge', value: 110, included: false })
      const mixedSummary = shareTextSummary.value
      expect(mixedSummary).toContain('🏛️ VAT (included): $179.91')
      expect(mixedSummary).toContain('🏛️ Service Charge: $110.00')
      expect(mixedSummary).toContain('💰 Total Bill: $2860.00')
      expect(mixedSummary).toContain('Adjustments/Fees: $60.00') // Alice: 1500/2750 * 110 = 60.00
      expect(mixedSummary).toContain('Adjustments/Fees: $50.00') // Bob: 1250/2750 * 110 = 50.00
    })

    test('persists Inclusive Adjustment flag through localStorage and history without aliasing saved Bill entries', async () => {
      store.reset()
      store.splitId = 'bill_inclusive_persist'
      store.items = [{ id: 'i1', name: 'Dish', price: 2750, quantity: 1, assignedTo: [] }]
      store.adjustments = [{ id: 'a1', name: 'VAT', value: 179.91, included: true }]
      await store.saveToLocalStorage()

      store.adjustments = []
      await store.loadFromLocalStorage()
      expect(store.adjustments[0].included).toBe(true)

      const savedBill = {
        splitId: 'bill_history_1',
        billName: 'History Bill',
        items: [{ id: 'i1', name: 'Dish', price: 2750, quantity: 1, assignedTo: [] }],
        participants: [],
        adjustments: [{ id: 'a1', name: 'VAT', value: 179.91, included: true }],
        tipInput: 0,
        tipType: 'flat',
        currencySymbol: '$'
      }
      await store.loadSplit(savedBill)
      store.toggleAdjustmentIncluded('a1')

      expect(store.adjustments[0].included).toBe(false)
      expect(savedBill.adjustments[0].included).toBe(true) // Saved history entry not mutated in place
    })
  })

  describe('OCR Inclusive Adjustment Parsing & Auto-Reconciliation (#75)', () => {
    const mockOcrScan = async (payload: Record<string, unknown>) => {
      vi.stubEnv('DEV', true)
      vi.stubEnv('MODE', 'development')
      store.reset()
      store.apiKey = 'test-key'

      let capturedRequestBody: string | undefined
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((_url, init) => {
        capturedRequestBody = typeof init?.body === 'string' ? init.body : undefined
        return Promise.resolve(
          new Response(
            JSON.stringify({
              candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }]
            }),
            { status: 200 }
          )
        )
      })
      try {
        await store.parseWithGemini('data:image/png;base64,abcdef')
      } finally {
        fetchSpy.mockRestore()
        vi.unstubAllEnvs()
      }
      return capturedRequestBody
    }

    test('dev direct-Gemini path sends Inclusive Adjustment prompt, preserves strict boolean included flag, drops zero-value scanned Adjustments, and keeps manual addAdjustment(0)', async () => {
      const requestBody = await mockOcrScan({
        restaurant: 'French Bistro',
        total: 2750.00,
        currencySymbol: '฿',
        items: [
          { name: 'Crème brulee', price: 400, quantity: 4 },
          { name: 'Other items', price: 2350, quantity: 1 }
        ],
        adjustments: [
          { name: 'Discount Details', value: 0.00 },
          { name: 'VAT', value: 179.91, included: true },
          { name: 'Service Charge', value: 0.00, included: 'false' }
        ],
        tip: 0
      })

      const parsedBody = JSON.parse(requestBody || '{}')
      const promptText: string = parsedBody.contents[0].parts[0].text
      expect(promptText).toContain('"included": true')
      expect(promptText).toMatch(/0\.00/)
      expect(promptText).toContain('sum(items price) + sum(non-included adjustments value) + tip = total')

      expect(store.adjustments).toHaveLength(1)
      expect(store.adjustments[0]).toMatchObject({
        name: 'VAT',
        value: 179.91,
        included: true
      })
      expect(totalAdjustments.value).toBe(0)
      expect(totalBill.value).toBe(2750)

      // Manual + Add Line still creates a 0.00 Adjustment
      store.addAdjustment('Service Charge', 0)
      expect(store.adjustments).toHaveLength(2)
      expect(store.adjustments[1]).toMatchObject({ name: 'Service Charge', value: 0 })
    })

    test('auto-marks omitted inclusive VAT on Thai 7% Bill and keeps Discount on mixed Bill', async () => {
      // Case 1: Real 2,750.00 Bill when Gemini omits included: true
      await mockOcrScan({
        restaurant: 'French Bistro',
        total: 2750.00,
        items: [
          { name: 'Crème brulee', price: 400, quantity: 4 },
          { name: 'Other items', price: 2350, quantity: 1 }
        ],
        adjustments: [
          { name: 'Discount Details', value: 0.00 },
          { name: 'VAT', value: 179.91 }
        ],
        tip: 0
      })

      expect(store.adjustments).toHaveLength(1)
      expect(store.adjustments[0]).toMatchObject({ name: 'VAT', value: 179.91, included: true })
      expect(totalBill.value).toBe(2750)

      // Case 2: Mixed Bill (additive Discount + inclusive VAT)
      await mockOcrScan({
        restaurant: 'Mixed Cafe',
        total: 950.00,
        items: [{ name: 'Dinner', price: 1000, quantity: 1 }],
        adjustments: [
          { name: 'Discount', value: -50.00 },
          { name: 'VAT 7%', value: 62.15 }
        ],
        tip: 0
      })

      const discount = store.adjustments.find(a => a.name === 'Discount')
      const vat = store.adjustments.find(a => a.name === 'VAT 7%')
      expect(discount?.included).toBe(false)
      expect(vat?.included).toBe(true)
      expect(totalBill.value).toBe(950)
    })

    test('auto-marks multiple included VAT rates (e.g. TVA 10% + TVA 20%) and never auto-marks non-tax Adjustments', async () => {
      // Multi-rate included VAT Bill
      await mockOcrScan({
        restaurant: 'Bistrot Paris',
        total: 100.00,
        items: [
          { name: 'Food', price: 70, quantity: 1 },
          { name: 'Wine', price: 30, quantity: 1 }
        ],
        adjustments: [
          { name: 'TVA 10%', value: 6.36 },
          { name: 'TVA 20%', value: 5.00 }
        ],
        tip: 0
      })

      expect(store.adjustments.every(a => a.included === true)).toBe(true)
      expect(totalBill.value).toBe(100)

      // Non-tax safety guard: Service Charge must NOT be silently marked included
      await mockOcrScan({
        restaurant: 'Misread Item Cafe',
        total: 1000.00,
        items: [{ name: 'Misread Dish', price: 1000, quantity: 1 }],
        adjustments: [{ name: 'Service Charge', value: 100.00 }],
        tip: 0
      })

      expect(store.adjustments[0].included).toBe(false)
      expect(totalBill.value).toBe(1100)
    })

    test('flips erroneously included tax Adjustments back to additive on tax-exclusive Bills and reconciles combined sign-flip + inclusive VAT', async () => {
      // Reverse check: single over-marked Sales Tax on US tax-exclusive Bill
      await mockOcrScan({
        restaurant: 'US Diner',
        total: 108.00,
        items: [{ name: 'Steak', price: 100, quantity: 1 }],
        adjustments: [{ name: 'Sales Tax', value: 8.00, included: true }],
        tip: 0
      })

      expect(store.adjustments[0]).toMatchObject({ name: 'Sales Tax', value: 8.00, included: false })
      expect(totalBill.value).toBe(108)

      // Reverse check: multiple over-marked taxes (GST + PST)
      await mockOcrScan({
        restaurant: 'Vancouver Bistro',
        total: 112.00,
        items: [{ name: 'Salmon', price: 100, quantity: 1 }],
        adjustments: [
          { name: 'GST 5%', value: 5.00, included: true },
          { name: 'PST 7%', value: 7.00, included: true }
        ],
        tip: 0
      })

      expect(store.adjustments.every(a => a.included === false)).toBe(true)
      expect(totalBill.value).toBe(112)

      // Combined: wrong-sign Discount (+50 instead of -50) + omitted inclusive VAT (62.15)
      await mockOcrScan({
        restaurant: 'Bangkok Cafe',
        total: 950.00,
        items: [{ name: 'Set Menu', price: 1000, quantity: 1 }],
        adjustments: [
          { name: 'Discount', value: 50.00 },
          { name: 'VAT 7%', value: 62.15 }
        ],
        tip: 0
      })

      const discount = store.adjustments.find(a => a.name === 'Discount')
      const vat = store.adjustments.find(a => a.name === 'VAT 7%')
      expect(discount).toMatchObject({ value: -50, included: false })
      expect(vat).toMatchObject({ value: 62.15, included: true })
      expect(totalBill.value).toBe(950)
    })

    test('handles punctuation/plural tax labels, string "false" included coercion, negative tax refunds, and sub-cent subset sums safely', async () => {
      // Punctuation & plural labels: VAT:, VAT(7%), 7%VAT, Taxes
      await mockOcrScan({
        restaurant: 'Euro Diner',
        total: 200.00,
        items: [{ name: 'Meal', price: 200, quantity: 1 }],
        adjustments: [
          { name: 'VAT(7%)', value: 5.004 },
          { name: 'Taxes:', value: 5.004 }
        ],
        tip: 0
      })
      expect(store.adjustments.every(a => a.included === true)).toBe(true)
      expect(totalBill.value).toBe(200)

      // String "false" from LLM must not coerce to included: true on a non-tax Adjustment
      await mockOcrScan({
        restaurant: 'Service Fee Cafe',
        total: 110.00,
        items: [{ name: 'Meal', price: 100, quantity: 1 }],
        adjustments: [{ name: 'Service Charge', value: 10, included: 'false' }],
        tip: 0
      })
      expect(store.adjustments[0].included).toBe(false)
      expect(totalBill.value).toBe(110)

      // Negative or override-labeled Adjustments (Pre-tax Discount / Tax Credit) must never be auto-marked included: true
      await mockOcrScan({
        restaurant: 'Refund Cafe',
        total: 100.00,
        items: [{ name: 'Meal', price: 100, quantity: 1 }],
        adjustments: [{ name: 'Pre-tax Discount', value: -5.00 }],
        tip: 0
      })
      expect(store.adjustments[0].included).toBe(false)

      await mockOcrScan({
        restaurant: 'Credit Cafe',
        total: 100.00,
        items: [{ name: 'Meal', price: 100, quantity: 1 }],
        adjustments: [{ name: 'Tax Credit', value: 5.00 }],
        tip: 0
      })
      expect(store.adjustments[0].included).toBe(false)
      expect(totalBill.value).toBe(105)
    })
  })

  describe('Scan Issue Report Submission Seam', () => {
    afterEach(() => {
      vi.useRealTimers()
      vi.restoreAllMocks()
    })

    describe('canReportOcrError eligibility helper', () => {
      test('returns false for null, empty, or whitespace OCR errors', () => {
        expect(canReportOcrError(null)).toBe(false)
        expect(canReportOcrError('')).toBe(false)
        expect(canReportOcrError('   ')).toBe(false)
      })

      test('returns false for quota, paywall, and per-minute rate-limit errors', () => {
        expect(canReportOcrError('Scan limit reached. Upgrade to continue!')).toBe(false)
        expect(canReportOcrError('LIMIT_EXCEEDED')).toBe(false)
        expect(canReportOcrError('You have reached your 3 free scans for this month.')).toBe(false)
        expect(canReportOcrError('Daily limit of 20 free scans reached for this network. Please try again tomorrow!')).toBe(false)
        expect(canReportOcrError('Fair Use limit of 50 scans per week reached. Please wait until next week!')).toBe(false)
        expect(canReportOcrError('Rate limit reached (max 4 scans per minute). Please wait a moment.')).toBe(false)
        expect(canReportOcrError('RATE_LIMIT_EXCEEDED')).toBe(false)
      })

      test('returns true for real OCR failures including timeouts, server errors, billing outages, and false-negative rejections', () => {
        expect(canReportOcrError('Request timed out after 45 seconds.')).toBe(true)
        expect(canReportOcrError('Serverless Error: Status 500')).toBe(true)
        expect(canReportOcrError('Gemini API returned status 503: High demand')).toBe(true)
        expect(canReportOcrError('Please retry shortly. Manual splitting is still available.')).toBe(true)
        expect(canReportOcrError('Gemini API returned an empty response.')).toBe(true)
        expect(canReportOcrError('This image does not appear to be a valid receipt.')).toBe(true)
        expect(canReportOcrError('Failed to fetch')).toBe(true)
      })
    })

    describe('scanIssueReported lifecycle', () => {
      test('initializes to false, sets to true on success, and resets on reset(), simulateOCR(), and parseWithGemini()', async () => {
        expect(store.scanIssueReported).toBe(false)

        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
          new Response(JSON.stringify({ ok: true }), { status: 200 })
        )

        store.ocrError = 'Request timed out after 45 seconds.'
        const result = await store.submitScanIssueReport({ trigger: 'ocr_error' })
        expect(result).toEqual({ ok: true })
        expect(store.scanIssueReported).toBe(true)

        // Reset clears the reported flag
        store.reset()
        expect(store.scanIssueReported).toBe(false)

        // Starting a new scan via simulateOCR resets the flag
        store.scanIssueReported = true
        vi.useFakeTimers()
        store.simulateOCR('demo_image_uri_0')
        expect(store.scanIssueReported).toBe(false)
        vi.advanceTimersByTime(1500)
        vi.useRealTimers()

        // Starting a new scan via parseWithGemini resets the flag
        store.scanIssueReported = true
        store.usageInfo = { passType: null, freeScansUsed: 0, freeScansLimit: 3, freeScansRemaining: 3 }
        fetchSpy.mockResolvedValueOnce(
          new Response(JSON.stringify({ error: 'Serverless Error' }), { status: 500 })
        )
        await store.parseWithGemini('data:image/jpeg;base64,abc123')
        expect(store.scanIssueReported).toBe(false)

        fetchSpy.mockRestore()
      })

      test('does not persist scanIssueReported to localStorage', async () => {
        const setItemSpy = vi.spyOn(Storage.prototype, 'setItem')
        store.scanIssueReported = true
        await store.saveToLocalStorage()

        const storeWrite = setItemSpy.mock.calls.find(([key]) => key === 'splat_store')
        expect(storeWrite).toBeDefined()
        const savedPayload = JSON.parse(storeWrite![1])
        expect(savedPayload).not.toHaveProperty('scanIssueReported')

        setItemSpy.mockRestore()
      })
    })

    describe('submitScanIssueReport payload construction and privacy stripping', () => {
      test('submits stripped Bill diagnostics for total_mismatch without Participants, Allocations, or billName', async () => {
        store.billName = '2026-12-02 - Secret Private Dinner'
        store.category = 'food_drink'
        store.currencySymbol = '฿'
        store.addParticipant('Alice Secret')
        store.addParticipant('Bob Private')
        store.addItem('Pad Thai', 250, 2)
        store.addItem('Mango Sticky Rice', 120, 1)
        store.adjustments = [
          { id: 'adj_1', name: 'VAT (7%)', value: 25.9, included: true },
          { id: 'adj_2', name: 'Service Charge', value: 37 }
        ]
        store.tipInput = 10
        store.tipType = 'percentage'
        store.expectedTotal = 500
        store.receiptImage = 'data:image/jpeg;base64,/9j/4AAQSkZJRg=='

        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
          new Response(JSON.stringify({ ok: true }), { status: 200 })
        )

        const longNote = `   ${'x'.repeat(550)}   `
        const res = await store.submitScanIssueReport({
          trigger: 'total_mismatch',
          note: longNote,
          appVersion: '1.2.3'
        })

        expect(res).toEqual({ ok: true })
        expect(store.scanIssueReported).toBe(true)
        expect(fetchSpy).toHaveBeenCalledTimes(1)

        const [url, init] = fetchSpy.mock.calls[0]
        expect(url).toBe('/api/report-bug')
        expect(init?.method).toBe('POST')

        const body = JSON.parse(init?.body as string)
        expect(body.deviceId).toEqual(expect.any(String))
        expect(body.deviceId.length).toBeGreaterThan(0)
        expect(body.trigger).toBe('total_mismatch')
        expect(body.appVersion).toBe('1.2.3')
        expect(body.platform).toBe('web')
        expect(body.website).toBe('')
        expect(body.note).toBe('x'.repeat(500))
        expect(body.ocrError).toBeUndefined()
        expect(body.image).toBeUndefined()

        // Stripped Bill diagnostics
        expect(body.billDiagnostics).toEqual({
          category: 'food_drink',
          currencySymbol: '฿',
          items: [
            { name: 'Pad Thai', price: 250, quantity: 2 },
            { name: 'Mango Sticky Rice', price: 120, quantity: 1 }
          ],
          adjustments: [
            { name: 'VAT (7%)', value: 25.9, included: true },
            { name: 'Service Charge', value: 37 }
          ],
          tipInput: 10,
          tipType: 'percentage',
          tipAmount: 37,
          computedTotal: 444,
          expectedTotal: 500,
          diff: -56
        })

        // Privacy assertions: no Participants, Allocations, item IDs, or billName
        const serialized = JSON.stringify(body)
        expect(serialized).not.toContain('Alice Secret')
        expect(serialized).not.toContain('Bob Private')
        expect(serialized).not.toContain('Secret Private Dinner')
        expect(serialized).not.toContain('assignedTo')
        expect(serialized).not.toContain('assignedQuantities')
        expect(serialized).not.toContain('participants')
        expect(serialized).not.toContain('billName')
        expect(Object.keys(body.billDiagnostics.items[0])).toEqual(['name', 'price', 'quantity'])
        expect(Object.keys(body.billDiagnostics.adjustments[0])).toEqual(['name', 'value', 'included'])
        expect(Object.keys(body.billDiagnostics.adjustments[1])).toEqual(['name', 'value'])

        fetchSpy.mockRestore()
      })

      test('submits ocr_error report with native API_BASE_URL, platform, and attaches photo only when opted in', async () => {
        isNativeVal = true
        store.ocrError = 'This image does not appear to be a valid receipt.'
        store.receiptImage = 'data:image/jpeg;base64,/9j/4AAQSkZJRg=='

        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
          new Response(JSON.stringify({ ok: true }), { status: 200 })
        )

        const res = await store.submitScanIssueReport({
          trigger: 'ocr_error',
          note: '   Valid grocery Bill was rejected   ',
          includePhoto: true
        })

        expect(res).toEqual({ ok: true })
        const [url, init] = fetchSpy.mock.calls[0]
        expect(url).toBe(`${API_BASE_URL}/api/report-bug`)

        const body = JSON.parse(init?.body as string)
        expect(body.trigger).toBe('ocr_error')
        expect(body.platform).toBe('android')
        expect(body.ocrError).toBe('This image does not appear to be a valid receipt.')
        expect(body.note).toBe('Valid grocery Bill was rejected')
        expect(body.billDiagnostics).toBeUndefined()
        expect(body.image).toBe('data:image/jpeg;base64,/9j/4AAQSkZJRg==')
        expect(body.appVersion).toEqual(expect.any(String))
        expect(body.appVersion.length).toBeGreaterThan(0)

        fetchSpy.mockRestore()
      })

      test('omits image when includePhoto is true but receiptImage is not a data:image URL', async () => {
        store.ocrError = 'Gemini API returned an empty response.'
        store.receiptImage = 'demo_image_uri_0'

        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
          new Response(JSON.stringify({ ok: true }), { status: 200 })
        )

        await store.submitScanIssueReport({
          trigger: 'ocr_error',
          note: '   ',
          includePhoto: true
        })

        const body = JSON.parse(fetchSpy.mock.calls[0][1]?.body as string)
        expect(body.image).toBeUndefined()
        expect(body.note).toBeUndefined()

        fetchSpy.mockRestore()
      })
    })

    describe('submitScanIssueReport failure handling and Bill state preservation', () => {
      test('returns friendly error, keeps scanIssueReported false, and preserves Bill state on non-OK HTTP response', async () => {
        store.addItem('Ramen', 18, 1)
        store.addAdjustment('Tax', 1.8)
        store.expectedTotal = 22
        store.ocrError = 'Serverless Error: Status 500'

        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
          new Response(JSON.stringify({
            error: 'RATE_LIMIT_EXCEEDED',
            message: 'Too many issue reports sent. Please try again in an hour.'
          }), { status: 429 })
        )

        const res = await store.submitScanIssueReport({ trigger: 'total_mismatch' })

        expect(res).toEqual({
          ok: false,
          error: 'Too many issue reports sent. Please try again in an hour.'
        })
        expect(store.scanIssueReported).toBe(false)
        expect(store.items).toHaveLength(1)
        expect(store.items[0].name).toBe('Ramen')
        expect(store.adjustments).toHaveLength(1)
        expect(store.expectedTotal).toBe(22)
        expect(store.ocrError).toBe('Serverless Error: Status 500')

        fetchSpy.mockRestore()
      })

      test('returns friendly error and preserves Bill state on network failure', async () => {
        store.addItem('Sushi Set', 45, 1)
        store.expectedTotal = 50

        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'))

        const res = await store.submitScanIssueReport({ trigger: 'total_mismatch' })

        expect(res.ok).toBe(false)
        expect(res.error).toBeTruthy()
        expect(store.scanIssueReported).toBe(false)
        expect(store.items).toHaveLength(1)
        expect(store.items[0].name).toBe('Sushi Set')
        expect(store.expectedTotal).toBe(50)

        fetchSpy.mockRestore()
      })
    })
  })

  describe('Bill Total Reconciliation & Entry Provenance (#83)', () => {
    const mockOcrResponse = (ocrResult: Record<string, unknown>) =>
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [{ text: JSON.stringify(ocrResult) }]
                }
              }
            ]
          }),
          { status: 200 }
        )
      )

    test('tags OCR-scanned entries as scanned and manually added Items/Adjustments as manual', async () => {
      const fetchSpy = mockOcrResponse({
        category: 'food_drink',
        currencySymbol: '$',
        items: [
          { name: 'BEER', price: 18, quantity: 6 },
          { name: 'CHICKEN', price: 14, quantity: 1 }
        ],
        adjustments: [{ name: 'Service Charge', value: 3, included: false }],
        tip: 0,
        total: 35
      })

      await store.parseWithGemini('data:image/jpeg;base64,abc')
      fetchSpy.mockRestore()

      expect(store.items.every(i => i.origin === 'scanned')).toBe(true)
      expect(store.adjustments.every(a => a.origin === 'scanned')).toBe(true)
      expect(store.tipOrigin).toBe('scanned')
      expect(store.scannedTipAmount).toBe(0)
      expect(hasTotalMismatch.value).toBe(false)

      store.addItem('Extra Drink', 8, 1)
      store.addAdjustment('Tax', 4)
      expect(store.items[2].origin).toBe('manual')
      expect(store.adjustments[1].origin).toBe('manual')
    })

    test('does not flag total mismatch when user adds a flat tip, percentage tip, manual Adjustment, or manual Item after a clean scan', async () => {
      const fetchSpy = mockOcrResponse({
        category: 'food_drink',
        currencySymbol: '$',
        items: [
          { name: 'BEER', price: 18, quantity: 6 },
          { name: 'BRICK', price: 6, quantity: 1 },
          { name: 'NEMS', price: 6, quantity: 1 },
          { name: 'LAMB', price: 22, quantity: 1 },
          { name: 'CHICKEN', price: 14, quantity: 1 }
        ],
        adjustments: [],
        tip: 0,
        total: 66
      })

      await store.parseWithGemini('data:image/jpeg;base64,abc')
      fetchSpy.mockRestore()

      expect(totalBill.value).toBe(66)
      expect(hasTotalMismatch.value).toBe(false)

      // 1. Add flat $2 tip (exact #83 report)
      store.tipInput = 2
      store.markTipManual()
      expect(totalBill.value).toBe(68)
      expect(scannedBillTotal.value).toBe(66)
      expect(hasTotalMismatch.value).toBe(false)

      // 2. Switch to percentage tip via Quick Tip
      store.setQuickTip(15)
      expect(totalBill.value).toBeCloseTo(75.9, 2)
      expect(scannedBillTotal.value).toBe(66)
      expect(hasTotalMismatch.value).toBe(false)

      // 3. Add manual Adjustment (e.g. Tax / Service Fee)
      store.addAdjustment('Tax', 5)
      expect(totalBill.value).toBeCloseTo(80.9, 2)
      expect(scannedBillTotal.value).toBe(66)
      expect(hasTotalMismatch.value).toBe(false)

      // 4. Add manual Item
      store.addItem('Extra Dessert', 10, 1)
      expect(totalBill.value).toBeCloseTo(92.4, 2)
      expect(scannedBillTotal.value).toBe(66)
      expect(hasTotalMismatch.value).toBe(false)
    })

    test('keeps mismatch quiet when printed Bill already includes a scanned tip, and when user increases it', async () => {
      const fetchSpy = mockOcrResponse({
        category: 'food_drink',
        currencySymbol: '$',
        items: [{ name: 'Steak', price: 50, quantity: 1 }],
        adjustments: [],
        tip: 10,
        total: 60
      })

      await store.parseWithGemini('data:image/jpeg;base64,abc')
      fetchSpy.mockRestore()

      expect(store.scannedTipAmount).toBe(10)
      expect(store.tipOrigin).toBe('scanned')
      expect(totalBill.value).toBe(60)
      expect(hasTotalMismatch.value).toBe(false)

      // User bumps tip from $10 to $15
      store.tipInput = 15
      store.markTipManual()
      expect(totalBill.value).toBe(65)
      expect(scannedBillTotal.value).toBe(60)
      expect(hasTotalMismatch.value).toBe(false)
    })

    test('still flags genuine OCR misreads and does not let a user-added tip hide a real shortfall', async () => {
      const fetchSpy = mockOcrResponse({
        category: 'food_drink',
        currencySymbol: '$',
        items: [{ name: 'Dinner', price: 70, quantity: 1 }],
        adjustments: [],
        tip: 0,
        total: 75
      })

      await store.parseWithGemini('data:image/jpeg;base64,abc')
      fetchSpy.mockRestore()

      expect(hasTotalMismatch.value).toBe(true)
      expect(totalMismatchDiff.value).toBe(-5)

      // Adding a $5 manual tip makes totalBill == $75, but the $5 OCR shortfall must still be flagged
      store.tipInput = 5
      store.markTipManual()
      expect(totalBill.value).toBe(75)
      expect(receiptComparableTotal.value).toBe(70)
      expect(hasTotalMismatch.value).toBe(true)
      expect(totalMismatchDiff.value).toBe(-5)
    })

    test('clears mismatch when user manually adds an OCR-missed Item or Adjustment to match expectedTotal, even with a tip added', async () => {
      const fetchSpy = mockOcrResponse({
        category: 'food_drink',
        currencySymbol: '$',
        items: [{ name: 'Burger', price: 15, quantity: 1 }],
        adjustments: [],
        tip: 0,
        total: 20
      })

      await store.parseWithGemini('data:image/jpeg;base64,abc')
      fetchSpy.mockRestore()

      expect(hasTotalMismatch.value).toBe(true)
      expect(totalMismatchDiff.value).toBe(-5)

      // User adds the missing $5 Item that OCR skipped
      store.addItem('Fries', 5, 1)
      expect(receiptComparableTotal.value).toBe(20)
      expect(hasTotalMismatch.value).toBe(false)

      // User also adds a $3 tip — mismatch stays cleared
      store.tipInput = 3
      store.markTipManual()
      expect(totalBill.value).toBe(23)
      expect(hasTotalMismatch.value).toBe(false)
    })

    test('persists entry provenance across localStorage save/load and clears on reset()', async () => {
      const fetchSpy = mockOcrResponse({
        category: 'food_drink',
        currencySymbol: '$',
        items: [{ name: 'Pizza', price: 20, quantity: 1 }],
        adjustments: [],
        tip: 0,
        total: 20
      })

      await store.parseWithGemini('data:image/jpeg;base64,abc')
      fetchSpy.mockRestore()

      store.tipInput = 4
      store.markTipManual()
      store.addAdjustment('Tax', 2)
      await store.saveToLocalStorage()
      const persistedSnapshot = localStorage.getItem('splat_store')
      expect(persistedSnapshot).toBeTruthy()

      store.reset()
      expect(store.tipOrigin).toBe('scanned')
      expect(store.scannedTipAmount).toBeNull()

      // Simulate app reload with previously persisted state
      localStorage.setItem('splat_store', persistedSnapshot!)
      await store.loadFromLocalStorage()
      expect(store.tipOrigin).toBe('manual')
      expect(store.scannedTipAmount).toBe(0)
      expect(store.items[0].origin).toBe('scanned')
      expect(store.adjustments[0].origin).toBe('manual')
      expect(hasTotalMismatch.value).toBe(false)
    })
  })
})

