import { reactive, computed } from 'vue'
import { Capacitor } from '@capacitor/core'
import { Preferences } from '@capacitor/preferences'
import { billingManager, getDeviceId, createDefaultUsage, DEFAULT_FREE_SCANS_LIMIT } from './services/billing'
import { API_BASE_URL } from './config'
import { OCR_EXTRACTION_PROMPT } from '../server/ocrPrompt'
import { reconcileScannedAdjustments } from './services/ocrReconciliation'
import pkg from '../package.json'

export { getDeviceId }

export const getStorageItem = async (key: string): Promise<string | null> => {
  if (Capacitor.isNativePlatform()) {
    const { value } = await Preferences.get({ key })
    return value
  }
  return localStorage.getItem(key)
}

export const setStorageItem = async (key: string, value: string): Promise<void> => {
  if (Capacitor.isNativePlatform()) {
    await Preferences.set({ key, value })
  } else {
    localStorage.setItem(key, value)
  }
}

export const removeStorageItem = async (key: string): Promise<void> => {
  if (Capacitor.isNativePlatform()) {
    await Preferences.remove({ key })
  } else {
    localStorage.removeItem(key)
  }
}

export const compressAndResizeImage = (dataUrl: string, maxDim = 800, quality = 0.7): Promise<string> => {
  return new Promise((resolve) => {
    // If it's a demo image or not a base64 data url, or in test environment, return as is
    if (
      !dataUrl || 
      !dataUrl.startsWith('data:image') || 
      (typeof process !== 'undefined' && process.env && process.env.NODE_ENV === 'test')
    ) {
      return resolve(dataUrl)
    }
    
    try {
      const img = new Image()
      img.src = dataUrl
      img.onload = () => {
        try {
          let width = img.width
          let height = img.height
          
          if (width > maxDim || height > maxDim) {
            if (width > height) {
              height = Math.round((height * maxDim) / width)
              width = maxDim
            } else {
              width = Math.round((width * maxDim) / height)
              height = maxDim
            }
          }
          
          const canvas = document.createElement('canvas')
          canvas.width = width
          canvas.height = height
          
          const ctx = canvas.getContext('2d')
          if (!ctx) {
            return resolve(dataUrl) // Fallback if context not available
          }
          
          ctx.drawImage(img, 0, 0, width, height)
          // Export as compressed JPEG
          const compressedDataUrl = canvas.toDataURL('image/jpeg', quality)
          resolve(compressedDataUrl)
        } catch (e) {
          console.warn('Canvas compression failed', e)
          resolve(dataUrl)
        }
      }
      img.onerror = (err) => {
        console.warn('Failed to load image for compression', err)
        resolve(dataUrl) // Fallback to original
      }
    } catch (e) {
      console.warn('Image instantiation failed', e)
      resolve(dataUrl)
    }
  })
}



export type EntryOrigin = 'scanned' | 'manual'

export interface Item {
  id: string
  name: string
  price: number
  assignedTo: string[] // Participant IDs
  quantity: number
  assignedQuantities?: Record<string, number>
  isSplitEvenly?: boolean
  origin?: EntryOrigin
}

export interface Participant {
  id: string
  name: string
}

export interface Adjustment {
  id: string
  name: string
  value: number
  included?: boolean
  origin?: EntryOrigin
}

export type ScanIssueTrigger = 'ocr_error' | 'total_mismatch'

export interface ScanIssueReportOptions {
  trigger: ScanIssueTrigger
  note?: string
  includePhoto?: boolean
  appVersion?: string
  website?: string
}

export interface ScanIssueReportResult {
  ok: boolean
  error?: string
}

const MAX_REPORT_NOTE_LENGTH = 500
const MAX_REPORT_IMAGE_BYTES = 340 * 1024 // Stay safely under the 350 KB server limit

const NON_REPORTABLE_OCR_ERROR_PATTERNS = [
  /scan limit reached/i,
  /limit_exceeded/i,
  /free scans/i,
  /fair use limit/i,
  /rate limit reached/i,
  /rate_limit_exceeded/i,
]

/**
 * Determines whether an OCR error is eligible for a Scan Issue Report.
 * Excludes expected quota/paywall blocks and per-minute rate limits.
 */
export function canReportOcrError(ocrError: string | null): boolean {
  if (!ocrError || !ocrError.trim()) return false
  return !NON_REPORTABLE_OCR_ERROR_PATTERNS.some(pattern => pattern.test(ocrError))
}

const estimateDataUrlBytes = (dataUrl: string): number => {
  const commaIdx = dataUrl.indexOf(',')
  if (commaIdx === -1) return 0
  const base64 = dataUrl.slice(commaIdx + 1)
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0
  return Math.floor((base64.length * 3) / 4) - padding
}

// Mock receipt templates for testing
const MOCK_RECEIPT_TEMPLATES = [
  {
    items: [
      { name: 'Truffle Fries', price: 14.50 },
      { name: 'Margherita Pizza', price: 21.00 },
      { name: 'Ribeye Steak', price: 42.00 },
      { name: 'Craft Beer IPA', price: 27.00, quantity: 3 },
      { name: 'Red Wine Glass', price: 12.00 },
      { name: 'Chocolate Lava Cake', price: 11.50 }
    ],
    tax: 9.35,
    tip: 20
  },
  {
    items: [
      { name: 'Avocado Toast', price: 16.00 },
      { name: 'Eggs Benedict', price: 18.50 },
      { name: 'Cold Brew Coffee', price: 6.50 },
      { name: 'Matcha Latte', price: 7.00 },
      { name: 'Acai Bowl', price: 15.00 }
    ],
    tax: 5.80,
    tip: 18
  }
]

const getTodayFormatted = () => {
  const today = new Date()
  const yyyy = today.getFullYear()
  const mm = String(today.getMonth() + 1).padStart(2, '0')
  const dd = String(today.getDate()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd}`
}

export const store = reactive({
  step: 'capture' as 'capture' | 'edit' | 'participants' | 'allocate' | 'share',
  receiptImage: null as string | null,
  splitId: `split_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
  billName: 'New Split',
  items: [] as Item[],
  participants: [] as Participant[],
  adjustments: [] as Adjustment[],
  tipInput: 0,
  tipType: 'percentage' as 'percentage' | 'flat',
  tipOrigin: 'scanned' as EntryOrigin,
  scannedTipAmount: null as number | null,
  expectedTotal: null as number | null,
  currencySymbol: '$',
  category: 'food_drink' as 'food_drink' | 'groceries' | 'transport_fuel' | 'lodging' | 'tickets_entertainment' | 'shopping' | 'activities' | 'general',
  isParsing: false,
  isModified: false,
  apiKey: import.meta.env.DEV ? (import.meta.env.VITE_GEMINI_API_KEY || '') : '',
  pendingScanImage: null as string | null,
  pendingScanTimestamp: null as number | null,
  ocrError: null as string | null,
  scanIssueReported: false,
  showPaywall: false,
  usageInfo: createDefaultUsage() as any,
  simulatedUsage: null as any,
  fetchUsageCount: 0,

  reset() {
    this.step = 'capture'
    this.receiptImage = null
    this.splitId = `split_${Date.now()}_${typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID().slice(0, 8) : Math.random().toString(36).substring(2, 10)}`
    this.billName = 'New Split'
    this.items = []
    this.participants = []
    this.adjustments = []
    this.tipInput = 0
    this.tipType = 'percentage'
    this.tipOrigin = 'scanned'
    this.scannedTipAmount = null
    this.expectedTotal = null
    this.ocrError = null
    this.scanIssueReported = false
    this.showPaywall = false
    this.category = 'food_drink'
    this.currencySymbol = '$'
    this.isModified = false
    this.saveToLocalStorage(false)
  },

  async setPendingScan(imageSrc: string) {
    this.pendingScanImage = imageSrc
    this.pendingScanTimestamp = Date.now()
    try {
      await setStorageItem('splat_pending_scan', JSON.stringify({
        image: imageSrc,
        timestamp: this.pendingScanTimestamp
      }))
    } catch (e) {
      console.warn('Failed to save pending scan to storage', e)
    }
  },

  async clearPendingScan() {
    this.pendingScanImage = null
    this.pendingScanTimestamp = null
    try {
      await removeStorageItem('splat_pending_scan')
    } catch (e) {
      console.warn('Failed to clear pending scan from storage', e)
    }
  },

  async checkPendingScan(): Promise<boolean> {
    try {
      const raw = await getStorageItem('splat_pending_scan')
      if (!raw) return false
      const data = JSON.parse(raw)
      const tenMinutes = 10 * 60 * 1000
      if (data && data.image && data.timestamp && (Date.now() - data.timestamp) < tenMinutes) {
        this.pendingScanImage = data.image
        this.pendingScanTimestamp = data.timestamp
        return true
      }
      // Expired pending scan
      await this.clearPendingScan()
    } catch (e) {
      console.warn('Failed to check pending scan', e)
    }
    return false
  },

  simulateOCR(imageSrc: string) {
    if (this.usageInfo && !this.usageInfo.passType && this.usageInfo.freeScansRemaining <= 0) {
      this.showPaywall = true
      this.ocrError = 'Scan limit reached. Upgrade to continue!'
      return
    }

    // Reuse reset() to clear active split state for the new scan
    this.reset()
    this.isParsing = true
    this.receiptImage = imageSrc
    this.setPendingScan(imageSrc)
    this.saveToLocalStorage()

    const isTest = import.meta.env.MODE === 'test'
    if (!isTest && !imageSrc.startsWith('demo_image_uri_')) {
      this.parseWithGemini(imageSrc)
    } else {
      setTimeout(() => {
        let template = MOCK_RECEIPT_TEMPLATES[0]
        let restName = 'Truffle Garden'
        if (imageSrc === 'demo_image_uri_1') {
          template = MOCK_RECEIPT_TEMPLATES[1]
          restName = 'Avocado Bistro'
        } else if (imageSrc === 'demo_image_uri_0') {
          template = MOCK_RECEIPT_TEMPLATES[0]
          restName = 'Truffle Garden'
        } else {
          template = MOCK_RECEIPT_TEMPLATES[Math.floor(Math.random() * MOCK_RECEIPT_TEMPLATES.length)]
          restName = Math.random() > 0.5 ? 'Gourmet Grill' : 'Street Food Stall'
        }
        
        this.billName = `${getTodayFormatted()} - ${restName}`

        this.items = template.items.map((item, idx) => {
          const qty = (item as any).quantity || 1
          return {
            id: `item_${Date.now()}_${idx}`,
            name: item.name,
            price: item.price,
            assignedTo: [],
            quantity: qty,
            assignedQuantities: {},
            isSplitEvenly: qty > 1 ? true : undefined,
            origin: 'scanned' as EntryOrigin
          }
        })
        
        this.adjustments = [
          { id: `adj_${Date.now()}_0`, name: 'Tax / VAT', value: template.tax, origin: 'scanned' as EntryOrigin }
        ]
        this.tipInput = 0
        this.tipType = 'percentage'
        this.tipOrigin = 'scanned'
        this.scannedTipAmount = null
        
        this.isParsing = false
        this.decrementSimulatedScan()
        this.clearPendingScan()
        this.step = 'edit'
        this.saveToLocalStorage()
      }, 1500)
    }
  },

  addAdjustment(name = 'New Charge', value = 0) {
    this.adjustments.push({
      id: `adj_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
      name,
      value,
      origin: 'manual'
    })
    this.saveToLocalStorage()
  },

  markTipManual() {
    this.tipOrigin = 'manual'
  },

  toggleTipType() {
    this.tipType = this.tipType === 'percentage' ? 'flat' : 'percentage'
    this.tipOrigin = 'manual'
  },

  setQuickTip(percentage: number) {
    this.tipType = 'percentage'
    this.tipInput = percentage
    this.tipOrigin = 'manual'
  },

  clearTip() {
    this.tipInput = 0
    this.tipOrigin = 'manual'
  },

  removeAdjustment(id: string) {
    this.adjustments = this.adjustments.filter(a => a.id !== id)
    this.saveToLocalStorage()
  },

  toggleAdjustmentIncluded(id: string) {
    const adj = this.adjustments.find(a => a.id === id)
    if (!adj) return
    adj.included = !adj.included
    this.saveToLocalStorage()
  },

  async parseWithGemini(imageSrc: string) {
    if (this.usageInfo && !this.usageInfo.passType && this.usageInfo.freeScansRemaining <= 0) {
      this.showPaywall = true
      this.ocrError = 'Scan limit reached. Upgrade to continue!'
      return
    }

    this.scanIssueReported = false

    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), 45000)

    try {
      const isNative = Capacitor.isNativePlatform()
      let resJson: any

      // If we are in local development (Vite) and have an API key, we can make the Gemini API call directly from the browser.
      // In production/native platforms, we call the backend Vercel serverless function.
      if (!isNative && import.meta.env.DEV && import.meta.env.MODE !== 'test') {
        if (!this.apiKey) {
          throw new Error('Gemini API key is not configured in .env')
        }

        const match = imageSrc.match(/^data:(image\/[a-zA-Z+]+);base64,(.+)$/)
        if (!match) {
          throw new Error('Invalid image format. Expected base64 data URL.')
        }
        const mimeType = match[1]
        const base64Data = match[2]

        const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${this.apiKey}`
        const geminiPayload = {
          contents: [
            {
              parts: [
                {
                  text: OCR_EXTRACTION_PROMPT
                },
                {
                  inlineData: {
                    mimeType: mimeType,
                    data: base64Data
                  }
                }
              ]
            }
          ],
          generationConfig: {
            responseMimeType: 'application/json'
          }
        }

        const response = await fetch(geminiUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(geminiPayload),
          signal: controller.signal
        })

        if (!response.ok) {
          const errorText = await response.text()
          throw new Error(`Gemini API returned status ${response.status}: ${errorText}`)
        }

        resJson = await response.json()
      } else {
        const apiBase = isNative ? API_BASE_URL : ''
        const deviceId = await getDeviceId()
        const response = await fetch(`${apiBase}/api/ocr`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ image: imageSrc, deviceId }),
          signal: controller.signal
        })

        if (!response.ok) {
          const errJson = await response.json().catch(() => ({}))
          throw new Error(errJson.error === 'BILLING_UNAVAILABLE' ? errJson.message : (errJson.error || `Serverless Error: Status ${response.status}`))
        }

        resJson = await response.json()
      }
      const text = resJson.candidates?.[0]?.content?.parts?.[0]?.text
      if (!text) {
        throw new Error('Gemini API returned an empty response.')
      }

      const result = JSON.parse(text)
      
      if (result.error) {
        throw new Error(result.error)
      }
      
      this.category = result.category || 'food_drink'

      this.items = (result.items || []).map((item: any, idx: number) => {
        const qty = Number(item.quantity) || 1
        let isSplitEvenly = undefined
        if (this.category === 'transport_fuel' || this.category === 'lodging') {
          isSplitEvenly = true
        } else if (this.category === 'tickets_entertainment') {
          isSplitEvenly = false
        } else if (qty > 1) {
          isSplitEvenly = true
        }

        return {
          id: `item_${Date.now()}_${idx}`,
          name: item.name || 'Unknown Item',
          price: Number(item.price) || 0,
          assignedTo: [],
          quantity: qty,
          assignedQuantities: {},
          isSplitEvenly: isSplitEvenly,
          origin: 'scanned' as EntryOrigin
        }
      })
      this.adjustments = (result.adjustments || [])
        .map((adj: any, idx: number) => ({
          id: `adj_${Date.now()}_${idx}`,
          name: adj.name || 'Tax',
          value: Number(adj.value) || 0,
          included: adj.included === true,
          origin: 'scanned' as EntryOrigin
        }))
        .filter((adj: Adjustment) => adj.value !== 0)
      this.tipInput = Number(result.tip) || 0
      this.tipType = 'flat'
      this.tipOrigin = 'scanned'
      this.scannedTipAmount = this.tipInput

      const extractedGrandTotal = result.total !== undefined && result.total !== null ? Number(result.total) : null
      this.expectedTotal = (extractedGrandTotal !== null && !isNaN(extractedGrandTotal)) ? extractedGrandTotal : null

      // Auto-reconciliation: reconcile inclusive tax Adjustments and inverted signs to match expected Bill total
      if (this.expectedTotal !== null) {
        const computedSubtotal = this.items.reduce((sum, item) => sum + (Number(item.price) || 0), 0)
        reconcileScannedAdjustments(this.adjustments, computedSubtotal, this.tipInput, this.expectedTotal)
      }
      
      // Auto-generate Bill Name
      const parsedDate = result.date ? result.date.trim() : getTodayFormatted()
      const parsedRestaurant = result.restaurant ? result.restaurant.trim() : 'Restaurant Split'
      this.billName = `${parsedDate} - ${parsedRestaurant}`
 
      if (result.currencySymbol) {
        this.currencySymbol = result.currencySymbol
      } else if (result.currency) {
        this.currencySymbol = result.currency
      }
      this.decrementSimulatedScan()
      await this.clearPendingScan()
      this.step = 'edit'
    } catch (e: any) {
      console.error(e)
      if (e.message && e.message.includes('RATE_LIMIT_EXCEEDED')) {
        this.ocrError = 'Rate limit reached (max 4 scans per minute). Please wait a moment.'
      } else if (e.message && e.message.includes('LIMIT_EXCEEDED')) {
        this.showPaywall = true
        this.ocrError = 'Scan limit reached. Upgrade to continue!'
      } else if (e.name === 'AbortError') {
        this.ocrError = 'Request timed out after 45 seconds.'
      } else {
        this.ocrError = e.message || 'Failed to parse receipt'
      }
    } finally {
      clearTimeout(timeoutId)
      this.isParsing = false
      this.saveToLocalStorage()
    }
  },

  async fetchUsage() {
    this.fetchUsageCount++
    const currentCount = this.fetchUsageCount

    const fetched = await billingManager.fetchStatus(this.usageInfo)

    // Discard result if a newer fetch has started
    if (currentCount !== this.fetchUsageCount) {
      return
    }

    this.usageInfo = fetched
    this.simulatedUsage = billingManager.getSimulatedUsage()

    // Save updated usage details locally
    try {
      await setStorageItem('splat_usage_info', JSON.stringify(this.usageInfo))
    } catch (storageErr) {
      console.warn('Failed to save usage limits to storage', storageErr)
    }
  },

  setSimulatedUsage(passType: 'trip' | 'yearly' | null, freeScansUsed: number, freeScansLimit?: number) {
    const limit = freeScansLimit ?? this.usageInfo?.freeScansLimit ?? DEFAULT_FREE_SCANS_LIMIT
    const usage = billingManager.setSimulatedUsage(passType, freeScansUsed, limit)
    this.simulatedUsage = usage
    this.usageInfo = { ...usage }
    setStorageItem('splat_simulated_usage', JSON.stringify(usage))
  },

  clearSimulatedUsage() {
    billingManager.clearSimulatedUsage()
    this.simulatedUsage = null
    if (Capacitor.isNativePlatform()) {
      Preferences.remove({ key: 'splat_simulated_usage' })
    } else {
      localStorage.removeItem('splat_simulated_usage')
    }
    this.fetchUsage()
  },

  decrementSimulatedScan() {
    if (this.simulatedUsage) {
      if (this.simulatedUsage.passType) return
      const newUsed = this.simulatedUsage.freeScansUsed + 1
      const limit = this.simulatedUsage.freeScansLimit ?? this.usageInfo?.freeScansLimit ?? DEFAULT_FREE_SCANS_LIMIT
      this.setSimulatedUsage(null, newUsed, limit)
    }
  },

  addParticipant(name: string) {
    const trimmed = name.trim()
    if (!trimmed) return
    const id = `p_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`
    this.participants.push({ id, name: trimmed })
    
    // Auto-assign new participant to items that are currently assigned to everyone
    this.items.forEach(item => {
      if (!item.assignedQuantities) item.assignedQuantities = {}
      if (item.assignedTo.length > 0) {
        const allPrev = this.participants.slice(0, -1).map(p => p.id)
        const isEveryoneAssigned = allPrev.every(pId => item.assignedTo.includes(pId))
        if (isEveryoneAssigned) {
          item.assignedTo.push(id)
          item.assignedQuantities[id] = 1
        }
      }
    })
    this.saveToLocalStorage()
  },

  removeParticipant(id: string) {
    this.participants = this.participants.filter(p => p.id !== id)
    this.items.forEach(item => {
      item.assignedTo = item.assignedTo.filter(pId => pId !== id)
      if (item.assignedQuantities) {
        delete item.assignedQuantities[id]
      }
    })
    this.saveToLocalStorage()
  },

  setParticipantCount(count: number) {
    const currentCount = this.participants.length
    
    if (count < currentCount) {
      // Truncate: keep the first 'count' participants
      const keptParticipants = this.participants.slice(0, count)
      const keptIds = keptParticipants.map(p => p.id)
      
      this.participants = keptParticipants
      
      // Clean up item assignments for deleted participants
      this.items.forEach(item => {
        item.assignedTo = item.assignedTo.filter(pId => keptIds.includes(pId))
        const aq = item.assignedQuantities
        if (aq) {
          Object.keys(aq).forEach(pId => {
            if (!keptIds.includes(pId)) {
              delete aq[pId]
            }
          })
        }
      })
    } else if (count > currentCount) {
      // Append: keep all existing, and add new ones
      for (let i = currentCount; i < count; i++) {
        const id = `p_${Date.now()}_${i}_${Math.random().toString(36).substr(2, 5)}`
        this.participants.push({
          id,
          name: `Person ${i + 1}`
        })
      }
    }
    
    this.saveToLocalStorage()
  },

  addItem(name = 'New Item', price = 0, quantity = 1) {
    const id = `item_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`
    const assignedQuantities: Record<string, number> = {}
    const assignedTo = this.participants.map(p => p.id)
    if (quantity === 1) {
      assignedTo.forEach(pId => {
        assignedQuantities[pId] = 1
      })
    }
    this.items.push({ 
      id, 
      name, 
      price, 
      assignedTo, 
      quantity, 
      assignedQuantities,
      isSplitEvenly: quantity > 1 ? true : undefined,
      origin: 'manual'
    })
    this.saveToLocalStorage()
  },

  removeItem(id: string) {
    this.items = this.items.filter(item => item.id !== id)
    this.saveToLocalStorage()
  },

  toggleItemAssignment(itemId: string, participantId: string) {
    const item = this.items.find(i => i.id === itemId)
    if (!item) return
    
    if (!item.assignedQuantities) item.assignedQuantities = {}
    
    const index = item.assignedTo.indexOf(participantId)
    if (index > -1) {
      item.assignedTo.splice(index, 1)
      delete item.assignedQuantities[participantId]
    } else {
      item.assignedTo.push(participantId)
      item.assignedQuantities[participantId] = 1
    }
    this.saveToLocalStorage()
  },

  assignAllToItem(itemId: string) {
    const item = this.items.find(i => i.id === itemId)
    if (!item) return
    item.assignedTo = this.participants.map(p => p.id)
    if (!item.assignedQuantities) item.assignedQuantities = {}
    this.participants.forEach(p => {
      item.assignedQuantities![p.id] = 1
    })
    this.saveToLocalStorage()
  },

  clearAllFromItem(itemId: string) {
    const item = this.items.find(i => i.id === itemId)
    if (!item) return
    item.assignedTo = []
    item.assignedQuantities = {}
    this.saveToLocalStorage()
  },

  autoAssignUnallocatedItems() {
    this.items.forEach(item => {
      if (item.assignedTo.length === 0) {
        this.assignAllToItem(item.id)
        if (item.quantity > 1) {
          item.isSplitEvenly = true
        }
      }
    })
  },


  async saveToLocalStorage(isChange = true) {
    if (isChange) {
      this.isModified = true
    }
    try {
      const data = {
        step: this.step,
        receiptImage: this.receiptImage,
        splitId: this.splitId,
        billName: this.billName,
        items: this.items,
        participants: this.participants,
        adjustments: this.adjustments,
        tipInput: this.tipInput,
        tipType: this.tipType,
        tipOrigin: this.tipOrigin,
        scannedTipAmount: this.scannedTipAmount,
        currencySymbol: this.currencySymbol,
        category: this.category,
        expectedTotal: this.expectedTotal,
        isModified: this.isModified
      }
      await setStorageItem('splat_store', JSON.stringify(data))
    } catch (e) {
      console.error('Failed to save to localStorage', e)
    }
  },

  async loadFromLocalStorage() {
    try {
      if (Capacitor.isNativePlatform() || import.meta.env.PROD) {
        this.clearSimulatedUsage()
        const usageStr = await getStorageItem('splat_usage_info')
        if (usageStr) {
          const cached = JSON.parse(usageStr)
          if (cached && cached.expirationDate) {
            const expMs = new Date(cached.expirationDate).getTime()
            if (isNaN(expMs) || expMs > Date.now()) {
              this.usageInfo = cached
            }
          } else if (cached) {
            this.usageInfo = cached
          }
        }
      } else {
        const simUsageStr = await getStorageItem('splat_simulated_usage')
        if (simUsageStr) {
          const parsed = JSON.parse(simUsageStr)
          this.simulatedUsage = parsed
          this.usageInfo = { ...parsed }
          billingManager.setSimulatedUsage(parsed.passType, parsed.freeScansUsed, parsed.freeScansLimit)
        } else {
          const usageStr = await getStorageItem('splat_usage_info')
          if (usageStr) {
            this.usageInfo = JSON.parse(usageStr)
          }
        }
      }
      
      const dataStr = await getStorageItem('splat_store')
      if (!dataStr) return
      const data = JSON.parse(dataStr)
      if (data.receiptImage !== undefined) this.receiptImage = data.receiptImage
      if (data.splitId) this.splitId = data.splitId
      if (data.billName) this.billName = data.billName
      if (data.items) {
        this.items = data.items.map((item: any) => {
          const qty = Number(item.quantity) || 1
          const assignedQ: Record<string, number> = item.assignedQuantities || {}
          if (qty === 1 && Object.keys(assignedQ).length === 0 && item.assignedTo) {
            item.assignedTo.forEach((pId: string) => {
              assignedQ[pId] = 1
            })
          }
          return {
            ...item,
            quantity: qty,
            assignedQuantities: assignedQ,
            isSplitEvenly: !!item.isSplitEvenly
          }
        })
      }
      if (data.participants) this.participants = data.participants
      if (data.adjustments) this.adjustments = data.adjustments
      if (data.tipInput !== undefined) this.tipInput = Number(data.tipInput) || 0
      if (data.tipType) this.tipType = data.tipType
      if (data.tipOrigin === 'scanned' || data.tipOrigin === 'manual') this.tipOrigin = data.tipOrigin
      if (data.scannedTipAmount !== undefined) this.scannedTipAmount = data.scannedTipAmount
      if (data.currencySymbol) this.currencySymbol = data.currencySymbol
      if (data.category) this.category = data.category
      if (data.expectedTotal !== undefined) this.expectedTotal = data.expectedTotal
      if (data.isModified !== undefined) this.isModified = data.isModified
    } catch (e) {
      console.error('Failed to load from localStorage', e)
    }
  },

  async saveToHistory() {
    try {
      const historyStr = await getStorageItem('splat_history') || '[]'
      const history = JSON.parse(historyStr) as any[]
      
      const entry = {
        splitId: this.splitId,
        billName: this.billName,
        timestamp: Date.now(),
        participantsCount: this.participants.length,
        totalBill: totalBill.value,
        currencySymbol: this.currencySymbol,
        items: JSON.parse(JSON.stringify(this.items)),
        participants: JSON.parse(JSON.stringify(this.participants)),
        adjustments: JSON.parse(JSON.stringify(this.adjustments)),
        tipInput: this.tipInput,
        tipType: this.tipType
      }
      
      const existingIdx = history.findIndex((h: any) => h.splitId === this.splitId)
      if (existingIdx !== -1) {
        history[existingIdx] = entry
      } else {
        history.unshift(entry)
      }
      
      // Save compressed image if exists
      if (this.receiptImage) {
        try {
          const compressed = await compressAndResizeImage(this.receiptImage)
          await setStorageItem(`splat_image_${this.splitId}`, compressed)
        } catch (imgError) {
          console.warn('Failed to compress/save history image', imgError)
        }
      }
      
      await setStorageItem('splat_history', JSON.stringify(history))
    } catch (e) {
      console.error('Failed to save split history', e)
    }
  },

  async loadSplit(split: any) {
    this.splitId = split.splitId
    this.billName = split.billName
    this.items = split.items
    this.participants = split.participants
    this.adjustments = JSON.parse(JSON.stringify(split.adjustments || []))
    this.tipInput = split.tipInput
    this.tipType = split.tipType
    this.currencySymbol = split.currencySymbol || '$'
    
    // Load image from separate key
    try {
      const img = await getStorageItem(`splat_image_${split.splitId}`)
      this.receiptImage = img
    } catch (e) {
      console.warn('Failed to load history image from storage', e)
      this.receiptImage = null
    }

    this.step = 'share'
    this.isModified = false
    await this.saveToLocalStorage(false)
  },

  /**
   * Submits a Scan Issue Report to the serverless backend with stripped Bill diagnostics
   * (excluding Participants, Allocations, and Bill name) and an optional opt-in Bill photo.
   */
  async submitScanIssueReport(options: ScanIssueReportOptions): Promise<ScanIssueReportResult> {
    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), 20000)

    try {
      const apiBase = Capacitor.isNativePlatform() ? API_BASE_URL : ''
      const deviceId = await getDeviceId()
      const rawPlatform = Capacitor.getPlatform()
      const platform: 'web' | 'ios' | 'android' =
        rawPlatform === 'ios' || rawPlatform === 'android' ? rawPlatform : 'web'

      const payload: Record<string, unknown> = {
        deviceId,
        trigger: options.trigger,
        appVersion: options.appVersion || pkg.version || '0.0.0',
        platform,
        website: options.website ?? '',
      }

      if (typeof options.note === 'string') {
        const trimmedNote = options.note.trim().slice(0, MAX_REPORT_NOTE_LENGTH)
        if (trimmedNote.length > 0) {
          payload.note = trimmedNote
        }
      }

      if (options.trigger === 'ocr_error') {
        payload.ocrError = this.ocrError || ''
      } else if (options.trigger === 'total_mismatch') {
        const computedTipAmount = Math.round(tipAmount.value * 100) / 100
        const computedTotal = Math.round(totalBill.value * 100) / 100
        const expectedTotal =
          this.expectedTotal !== null ? Math.round(Number(this.expectedTotal) * 100) / 100 : 0
        const diff = Math.round((computedTotal - expectedTotal) * 100) / 100

        // Strictly structural Bill diagnostics: no Participants, Allocations, IDs, or Bill name
        payload.billDiagnostics = {
          category: this.category,
          currencySymbol: this.currencySymbol,
          items: this.items.map(item => ({
            name: item.name,
            price: Number(item.price) || 0,
            quantity: Number(item.quantity) || 1,
          })),
          adjustments: this.adjustments.map(adj => ({
            name: adj.name,
            value: Number(adj.value) || 0,
            ...(adj.included !== undefined ? { included: adj.included } : {}),
          })),
          tipInput: Number(this.tipInput) || 0,
          tipType: this.tipType,
          tipAmount: computedTipAmount,
          computedTotal,
          expectedTotal,
          diff,
        }
      }

      if (options.includePhoto === true && this.receiptImage && this.receiptImage.startsWith('data:image/')) {
        let compressed = await compressAndResizeImage(this.receiptImage, 800, 0.7)
        if (estimateDataUrlBytes(compressed) > MAX_REPORT_IMAGE_BYTES) {
          compressed = await compressAndResizeImage(this.receiptImage, 640, 0.55)
        }
        if (estimateDataUrlBytes(compressed) > MAX_REPORT_IMAGE_BYTES) {
          compressed = await compressAndResizeImage(this.receiptImage, 480, 0.45)
        }
        payload.image = compressed
      }

      const response = await fetch(`${apiBase}/api/report-bug`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      })

      const resJson = await response.json().catch(() => ({}))

      if (response.ok && resJson?.ok === true) {
        this.scanIssueReported = true
        return { ok: true }
      }

      const fallbackMessage =
        response.status === 429
          ? 'Too many reports sent. Please try again later.'
          : response.status === 413
            ? 'Attached Bill photo is too large. Try submitting without the photo.'
            : 'Unable to send report right now. Please try again later.'

      return {
        ok: false,
        error: resJson?.message || resJson?.error || fallbackMessage,
      }
    } catch (e: any) {
      if (e?.name === 'AbortError') {
        return { ok: false, error: 'Report request timed out. Please try again.' }
      }
      return { ok: false, error: 'Network error. Please check your connection and try again.' }
    } finally {
      clearTimeout(timeoutId)
    }
  }
})

// Computed calculations
export const itemsSubtotal = computed(() => {
  return store.items.reduce((sum, item) => sum + (Number(item.price) || 0), 0)
})

export const tipAmount = computed(() => {
  const sub = itemsSubtotal.value
  if (store.tipType === 'percentage') {
    return sub * ((Number(store.tipInput) || 0) / 100)
  }
  return Number(store.tipInput) || 0
})

export function sumAdditiveAdjustments(
  adjustments: ReadonlyArray<Partial<Adjustment> & { type?: string }>,
  itemsSubtotalVal = 0
): number {
  return (adjustments || []).reduce((sum: number, adj) => {
    if (adj.included) return sum
    const val = Number(adj.value) || 0
    if (adj.type === 'percent' || adj.type === 'percentage') {
      return sum + (itemsSubtotalVal * (val / 100))
    }
    return sum + val
  }, 0)
}

export const totalAdjustments = computed(() => {
  return sumAdditiveAdjustments(store.adjustments, itemsSubtotal.value)
})

export const totalBill = computed(() => {
  return itemsSubtotal.value + totalAdjustments.value + tipAmount.value
})

/**
 * Whether the tip has been manually entered or modified after an OCR scan.
 */
const isTipManuallyModified = computed(() => {
  if (store.tipOrigin === 'manual') return true
  if (store.scannedTipAmount !== null) {
    if (store.tipType !== 'flat') return true
    if (Math.abs((Number(store.tipInput) || 0) - store.scannedTipAmount) > 0.001) return true
  }
  return false
})

/**
 * Total computed strictly from OCR-scanned Items, Adjustments, and tip.
 * Excludes manually added Items, manually added Adjustments, and post-scan tip edits.
 */
export const scannedBillTotal = computed(() => {
  const scannedItemsSum = store.items.reduce(
    (sum, item) => (item.origin === 'manual' ? sum : sum + (Number(item.price) || 0)),
    0
  )
  const scannedAdjustmentsSum = sumAdditiveAdjustments(
    store.adjustments.filter(adj => adj.origin !== 'manual'),
    scannedItemsSum
  )
  const scannedTip = isTipManuallyModified.value
    ? (store.scannedTipAmount ?? 0)
    : tipAmount.value
  return scannedItemsSum + scannedAdjustmentsSum + scannedTip
})

/**
 * Current Bill total comparable against the printed OCR expectedTotal.
 * Includes manually added Items and Adjustments (so adding a missing scanned line resolves
 * a genuine OCR mismatch), while excluding a user-added tip when the scanned Bill had no tip.
 */
export const receiptComparableTotal = computed(() => {
  const excludeUserAddedTip =
    isTipManuallyModified.value && (store.scannedTipAmount ?? 0) === 0
  return itemsSubtotal.value + totalAdjustments.value + (excludeUserAddedTip ? 0 : tipAmount.value)
})

/**
 * True when the Bill has a printed OCR expectedTotal and neither the scanned-only total
 * nor the receipt-comparable total reconciles with it.
 */
export const hasTotalMismatch = computed(() => {
  if (store.expectedTotal === null) return false
  const expected = store.expectedTotal
  if (Math.abs(scannedBillTotal.value - expected) <= 0.01) return false
  return Math.abs(receiptComparableTotal.value - expected) > 0.01
})

/**
 * Signed difference shown in the mismatch banner (receiptComparableTotal - expectedTotal).
 */
export const totalMismatchDiff = computed(() => {
  if (store.expectedTotal === null) return 0
  return receiptComparableTotal.value - store.expectedTotal
})

export const billBreakdown = computed(() => {
  const activeParticipants = store.participants
  const activeItems = store.items
  const subtotalVal = itemsSubtotal.value
  const taxVal = totalAdjustments.value
  const tipVal = tipAmount.value
  const totalVal = totalBill.value

  if (activeParticipants.length === 0) return []

  const subtotals: Record<string, number> = {}
  activeParticipants.forEach(p => { subtotals[p.id] = 0 })

  activeItems.forEach(item => {
    const price = Number(item.price) || 0
    const qty = Number(item.quantity) || 1
    
    if (qty > 1 && !item.isSplitEvenly) {
      const assignedQ = item.assignedQuantities || {}
      Object.entries(assignedQ).forEach(([pId, assignedCount]) => {
        if (subtotals[pId] !== undefined && assignedCount > 0) {
          subtotals[pId] += (assignedCount / qty) * price
        }
      })
    } else {
      const assignees = item.assignedTo || []
      if (assignees.length > 0) {
        const share = price / assignees.length
        assignees.forEach(pId => {
          if (subtotals[pId] !== undefined) {
            subtotals[pId] += share
          }
        })
      }
    }
  })

  let calculatedGrandTotal = 0
  const list = activeParticipants.map((p, idx) => {
    const individualSubtotal = subtotals[p.id]
    const ratio = subtotalVal > 0 ? individualSubtotal / subtotalVal : 0
    
    const taxShare = taxVal * ratio
    const tipShare = tipVal * ratio
    
    const subtotalRounded = Math.round(individualSubtotal * 100) / 100
    const taxRounded = Math.round(taxShare * 100) / 100
    const tipRounded = Math.round(tipShare * 100) / 100
    const totalRounded = Math.max(0, Math.round((individualSubtotal + taxShare + tipShare) * 100) / 100)
    
    calculatedGrandTotal += totalRounded

    // Build participant item shares
    const participantItems: { name: string; sharePrice: number }[] = []
    activeItems.forEach(item => {
      const price = Number(item.price) || 0
      const qty = Number(item.quantity) || 1
      
      if (qty > 1 && !item.isSplitEvenly) {
        const assignedQ = item.assignedQuantities || {}
        const count = assignedQ[p.id] || 0
        if (count > 0) {
          participantItems.push({
            name: `${item.name} (x${count})`,
            sharePrice: Math.round(((count / qty) * price) * 100) / 100
          })
        }
      } else {
        const assignees = item.assignedTo || []
        if (assignees.includes(p.id) && assignees.length > 0) {
          participantItems.push({
            name: item.name,
            sharePrice: Math.round((price / assignees.length) * 100) / 100
          })
        }
      }
    })

    const displayName = (p.name && p.name.trim()) ? p.name.trim() : `Person ${idx + 1}`

    return {
      id: p.id,
      name: displayName,
      subtotal: subtotalRounded,
      tax: taxRounded,
      tip: tipRounded,
      rounding: 0,
      total: totalRounded,
      items: participantItems
    }
  })

  // Penny rounding error & negative clamping remainder correction
  const totalAllocated = Object.values(subtotals).reduce((sum, s) => sum + s, 0)
  const isFullyAllocated = totalAllocated > 0 && Math.abs(totalAllocated - subtotalVal) < 0.01
  const roundingError = Math.round((totalVal - calculatedGrandTotal) * 100) / 100

  if (isFullyAllocated && roundingError !== 0 && list.length > 0) {
    let maxIdx = 0
    let maxSub = -1
    list.forEach((p, idx) => {
      if (p.subtotal > maxSub) {
        maxSub = p.subtotal
        maxIdx = idx
      }
    })
    if (maxSub > 0) {
      list[maxIdx].total = Math.round((list[maxIdx].total + roundingError) * 100) / 100
      list[maxIdx].rounding = roundingError
    }
  }

  return list
})

export const shareTextSummary = computed(() => {
  const breakdown = billBreakdown.value
  const currency = store.currencySymbol
  
  let text = `💸 Splat split: ${store.billName} 💸\n\n`
  
  breakdown.forEach(p => {
    text += `👤 ${p.name} owes: ${currency}${p.total.toFixed(2)}\n`
    text += `   ↳ Subtotal: ${currency}${p.subtotal.toFixed(2)}\n`
    if (p.items && p.items.length > 0) {
      p.items.forEach((item: any) => {
        text += `     - ${item.name} (${currency}${item.sharePrice.toFixed(2)})\n`
      })
    }
    if (p.tax !== 0) text += `   ↳ Adjustments/Fees: ${currency}${p.tax.toFixed(2)}\n`
    if (p.tip > 0) text += `   ↳ Tip: ${currency}${p.tip.toFixed(2)}\n`
    if (p.rounding && p.rounding !== 0) {
      const sign = p.rounding > 0 ? '+' : '-'
      text += `   ↳ Rounding: ${sign}${currency}${Math.abs(p.rounding).toFixed(2)}\n`
    }
    text += `\n`
  })
  
  text += `---------------------------\n`
  text += `🧾 Subtotal: ${currency}${itemsSubtotal.value.toFixed(2)}\n`
  
  store.adjustments.forEach(adj => {
    const val = Number(adj.value) || 0
    if (val !== 0) {
      const label = adj.included ? `${adj.name} (included)` : adj.name
      text += `🏛️ ${label}: ${currency}${val.toFixed(2)}\n`
    }
  })
  
  if (tipAmount.value > 0) text += `💡 Tip: ${currency}${tipAmount.value.toFixed(2)}\n`
  text += `💰 Total Bill: ${currency}${totalBill.value.toFixed(2)}\n\n`
  text += `Split proportionally using Splat!`
  
  return text
})

export function calculateSplitBreakdown(split: any) {
  const activeParticipants = split.participants || []
  const activeItems = split.items || []
  
  // 1. Calculate items subtotal
  const itemsSubtotalVal = activeItems.reduce((sum: number, item: any) => sum + (Number(item.price) || 0), 0)
  
  // 2. Calculate adjustments
  const totalAdjustmentsVal = sumAdditiveAdjustments(split.adjustments || [], itemsSubtotalVal)

  // 3. Calculate tip
  const tipInput = split.tipInput || 0
  const tipType = split.tipType || 'percent'
  const tipAmountVal = (tipType === 'percent' || tipType === 'percentage')
    ? itemsSubtotalVal * (Number(tipInput) / 100) 
    : Number(tipInput)

  // 4. Calculate total bill
  const totalBillVal = itemsSubtotalVal + totalAdjustmentsVal + tipAmountVal

  if (activeParticipants.length === 0) return []

  const subtotals: Record<string, number> = {}
  activeParticipants.forEach((p: any) => { subtotals[p.id] = 0 })

  activeItems.forEach((item: any) => {
    const price = Number(item.price) || 0
    const qty = Number(item.quantity) || 1
    
    if (qty > 1 && !item.isSplitEvenly) {
      const assignedQ = item.assignedQuantities || {}
      Object.entries(assignedQ).forEach(([pId, assignedCount]) => {
        if (subtotals[pId] !== undefined && (assignedCount as number) > 0) {
          subtotals[pId] += ((assignedCount as number) / qty) * price
        }
      })
    } else {
      const assignees = item.assignedTo || []
      if (assignees.length > 0) {
        const share = price / assignees.length
        assignees.forEach((pId: string) => {
          if (subtotals[pId] !== undefined) {
            subtotals[pId] += share
          }
        })
      }
    }
  })

  let calculatedGrandTotal = 0
  const list = activeParticipants.map((p: any, idx: number) => {
    const individualSubtotal = subtotals[p.id]
    const ratio = itemsSubtotalVal > 0 ? individualSubtotal / itemsSubtotalVal : 0
    
    const taxShare = totalAdjustmentsVal * ratio
    const tipShare = tipAmountVal * ratio
    
    const subtotalRounded = Math.round(individualSubtotal * 100) / 100
    const taxRounded = Math.round(taxShare * 100) / 100
    const tipRounded = Math.round(tipShare * 100) / 100
    const totalRounded = Math.max(0, Math.round((individualSubtotal + taxShare + tipShare) * 100) / 100)
    
    calculatedGrandTotal += totalRounded

    // Build participant item shares
    const participantItems: { name: string; sharePrice: number }[] = []
    activeItems.forEach((item: any) => {
      const price = Number(item.price) || 0
      const qty = Number(item.quantity) || 1
      
      if (qty > 1 && !item.isSplitEvenly) {
        const assignedQ = item.assignedQuantities || {}
        const count = assignedQ[p.id] || 0
        if (count > 0) {
          participantItems.push({
            name: `${item.name} (x${count})`,
            sharePrice: Math.round(((count / qty) * price) * 100) / 100
          })
        }
      } else {
        const assignees = item.assignedTo || []
        if (assignees.includes(p.id) && assignees.length > 0) {
          participantItems.push({
            name: item.name,
            sharePrice: Math.round((price / assignees.length) * 100) / 100
          })
        }
      }
    })

    const displayName = (p.name && p.name.trim()) ? p.name.trim() : `Person ${idx + 1}`

    return {
      id: p.id,
      name: displayName,
      subtotal: subtotalRounded,
      tax: taxRounded,
      tip: tipRounded,
      rounding: 0,
      total: totalRounded,
      items: participantItems
    }
  })

  // Penny rounding error & negative clamping remainder correction
  const totalAllocated = Object.values(subtotals).reduce((sum, s) => sum + s, 0)
  const isFullyAllocated = totalAllocated > 0 && Math.abs(totalAllocated - itemsSubtotalVal) < 0.01
  const roundingError = Math.round((totalBillVal - calculatedGrandTotal) * 100) / 100

  if (isFullyAllocated && roundingError !== 0 && list.length > 0) {
    let maxIdx = 0
    let maxSub = -1
    list.forEach((p: any, idx: number) => {
      if (p.subtotal > maxSub) {
        maxSub = p.subtotal
        maxIdx = idx
      }
    })
    if (maxSub > 0) {
      list[maxIdx].total = Math.round((list[maxIdx].total + roundingError) * 100) / 100
      list[maxIdx].rounding = roundingError
    }
  }

  return list
}
