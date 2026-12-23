<script setup lang="ts">
import { ref, computed, watch, onMounted } from 'vue'
import Button from 'primevue/button'
import InputText from 'primevue/inputtext'
import InputNumber from 'primevue/inputnumber'
import Dialog from 'primevue/dialog'

// Import Capacitor Core & Plugins
import { Capacitor } from '@capacitor/core'
import { Camera, CameraResultType, CameraSource } from '@capacitor/camera'
import { Share } from '@capacitor/share'
import { Clipboard } from '@capacitor/clipboard'
import { CapacitorUpdater } from '@capgo/capacitor-updater'
import { SplashScreen } from '@capacitor/splash-screen'
import { App } from '@capacitor/app'
import { Browser } from '@capacitor/browser'
import { billingManager } from './services/billing'
import { API_BASE_URL, UPDATE_MANIFEST_URL } from './config'

// Import reactive store and computed properties
import { 
  store, 
  itemsSubtotal, 
  tipAmount, 
  totalBill, 
  hasTotalMismatch,
  totalMismatchDiff,
  billBreakdown, 
  shareTextSummary,
  getStorageItem,
  setStorageItem,
  removeStorageItem,
  getDeviceId,
  calculateSplitBreakdown,
  compressAndResizeImage,
  canReportOcrError,
  type ScanIssueTrigger
} from './store'
import { isNewerVersion } from './services/otaVersion'
import pkg from '../package.json'

const appVersion = ref(pkg.version || '0.0.0')

const formatPassDate = (isoString: string | null | undefined) => {
  if (!isoString) return ''
  try {
    const d = new Date(isoString)
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
  } catch {
    return ''
  }
}



// Local UI states
const cameraInput = ref<HTMLInputElement | null>(null)
const galleryInput = ref<HTMLInputElement | null>(null)

const copySuccess = ref(false)
const showOriginalBill = ref(false)
const showFullNames = true

// Original Bill Zoom & Pan State
const zoomScale = ref(1.0)
const panX = ref(0)
const panY = ref(0)

let isDraggingBill = false
let startDragX = 0
let startDragY = 0

const zoomIn = () => {
  zoomScale.value = Math.min(3.0, zoomScale.value + 0.25)
}

const zoomOut = () => {
  zoomScale.value = Math.max(0.5, zoomScale.value - 0.25)
  if (zoomScale.value <= 1.0) {
    panX.value = 0
    panY.value = 0
  }
}

const resetZoom = () => {
  zoomScale.value = 1.0
  panX.value = 0
  panY.value = 0
}

const onPointerDown = (e: PointerEvent) => {
  if (zoomScale.value <= 1.0) return
  isDraggingBill = true
  const target = e.currentTarget as HTMLElement
  target.setPointerCapture(e.pointerId)
  startDragX = e.clientX - panX.value
  startDragY = e.clientY - panY.value
}

const onPointerMove = (e: PointerEvent) => {
  if (!isDraggingBill) return
  const rawX = e.clientX - startDragX
  const rawY = e.clientY - startDragY
  
  const maxPanX = 150 * (zoomScale.value - 1)
  const maxPanY = 300 * (zoomScale.value - 1)
  
  panX.value = Math.max(-maxPanX, Math.min(maxPanX, rawX))
  panY.value = Math.max(-maxPanY, Math.min(maxPanY, rawY))
}

const onPointerUp = (e: PointerEvent) => {
  if (!isDraggingBill) return
  isDraggingBill = false
  const target = e.currentTarget as HTMLElement
  try {
    target.releasePointerCapture(e.pointerId)
  } catch (err) {}
}

watch(showOriginalBill, (newVal) => {
  if (!newVal) {
    resetZoom()
  }
})

// Person detail popup state (Step 4)
const isPersonDetailOpen = ref(false)
const selectedBreakdownPerson = ref<any>(null)

const openPersonDetail = (person: any) => {
  selectedBreakdownPerson.value = person
  isPersonDetailOpen.value = true
}

const personShareText = computed(() => {
  const p = selectedBreakdownPerson.value
  if (!p) return ''
  const currency = store.currencySymbol
  let text = `💸 ${p.name}'s split for ${store.billName}\n\n`
  text += `👤 ${p.name} owes ${currency}${p.total.toFixed(2)}\n`
  if (p.items && p.items.length > 0) {
    p.items.forEach((item: any) => {
      text += `  - ${item.name}: ${currency}${item.sharePrice.toFixed(2)}\n`
    })
  }
  if (p.tax !== 0) text += `  ↳ Adjustments/Fees: ${currency}${p.tax.toFixed(2)}\n`
  if (p.tip > 0) text += `  ↳ Tip: ${currency}${p.tip.toFixed(2)}\n`
  if (p.rounding && p.rounding !== 0) {
    const sign = p.rounding > 0 ? '+' : '-'
    text += `  ↳ Rounding: ${sign}${currency}${Math.abs(p.rounding).toFixed(2)}\n`
  }
  text += `\nSplit using Splat!`
  return text
})

// History List State
const savedSplits = ref<any[]>([])
const showAllHistory = ref(false)
const hasPendingScanRecovery = ref(false)

const retryPendingScan = async () => {
  if (!store.pendingScanImage) return
  const img = store.pendingScanImage
  hasPendingScanRecovery.value = false
  store.simulateOCR(img)
}

const dismissPendingScan = async () => {
  hasPendingScanRecovery.value = false
  await store.clearPendingScan()
}

const visibleSplits = computed(() => {
  if (showAllHistory.value) {
    return savedSplits.value
  }
  return savedSplits.value.slice(0, 3)
})

const loadHistoryFromStorage = async () => {
  try {
    const historyStr = await getStorageItem('splat_history') || '[]'
    savedSplits.value = JSON.parse(historyStr)
  } catch (e) {
    console.error('Failed to load history list', e)
  }
}

// Custom Name Picker State
const isQuickPickerOpen = ref(false)
const activePickerParticipantId = ref<string | null>(null)
const savedCustomNames = ref<string[]>([])

const isScanLimitReached = computed(() => {
  return !!(store.usageInfo && !store.usageInfo.passType && store.usageInfo.freeScansRemaining <= 0)
})

const isOnline = ref(window.navigator.onLine)
window.addEventListener('online', () => { isOnline.value = true })
window.addEventListener('offline', () => { isOnline.value = false })

// Paywall / Subscription States
const selectedPaywallOption = ref<'trip' | 'yearly'>('yearly')
const isPurchasing = ref(false)
const storePrices = ref<{ trip?: string; yearly?: string }>({})

const tripPriceLabel = computed(() => storePrices.value.trip || '$1.99')
const yearlyPriceLabel = computed(() => storePrices.value.yearly || '$9.99')
const paymentProviderLabel = computed(() => {
  const platform = Capacitor.getPlatform()
  if (platform === 'ios') return 'App Store'
  if (platform === 'android') return 'Google Play'
  return 'App Store / Google Play'
})

const legalBaseUrl = API_BASE_URL.replace(/\/$/, '')
const termsUrl = `${legalBaseUrl}/terms.html`
const privacyUrl = `${legalBaseUrl}/privacy.html`
const appleEulaUrl = 'https://www.apple.com/legal/internet-services/itunes/dev/stdeula/'

const openExternalUrl = async (url: string) => {
  if (Capacitor.isNativePlatform()) {
    try {
      await Browser.open({ url })
    } catch (e) {
      console.warn('Failed to open external URL', e)
    }
    return
  }
  window.open(url, '_blank', 'noopener,noreferrer')
}

const loadStorePrices = async () => {
  if (!Capacitor.isNativePlatform()) return
  try {
    const prices = await billingManager.getStorePrices()
    storePrices.value = { ...storePrices.value, ...prices }
  } catch (e) {
    console.warn('Failed to load store prices', e)
  }
}

watch(() => store.showPaywall, (open) => {
  if (open) loadStorePrices()
})

// In-app notice / confirm dialog (replaces blocking window.alert / window.confirm,
// which render raw iOS alerts over the webview).
interface AppNotice {
  title: string
  message: string
  confirmText: string
  cancelText?: string
  onConfirm?: () => void
  onCancel?: () => void
}
const appNotice = ref<AppNotice | null>(null)

const showNotice = (message: string) => {
  appNotice.value = { title: 'Splat', message, confirmText: 'OK' }
}

const askConfirm = (message: string, confirmText = 'Continue'): Promise<boolean> => {
  return new Promise((resolve) => {
    appNotice.value = {
      title: 'Confirm',
      message,
      confirmText,
      cancelText: 'Cancel',
      onConfirm: () => resolve(true),
      onCancel: () => resolve(false)
    }
  })
}

const handleNoticeDecision = (accepted: boolean) => {
  const notice = appNotice.value
  appNotice.value = null
  if (!notice) return
  if (accepted) notice.onConfirm?.()
  else notice.onCancel?.()
}

const handlePaywallPurchase = async () => {
  if (isPurchasing.value) return
  isPurchasing.value = true
  try {
    const option = selectedPaywallOption.value as 'trip' | 'yearly'
    await billingManager.purchase(option)
    
    // Sync entitlement state
    store.ocrError = null
    store.showPaywall = false
    await store.fetchUsage()
    showNotice(`Purchase Activated! Your ${option === 'trip' ? '14-Day Pass' : 'Yearly Pro'} plan is now active. Try scanning your receipt again!`)
  } catch (e: any) {
    console.error('Purchase failed:', e)
    if (billingManager.isUserCancelledError(e)) {
      console.log('User cancelled purchase')
    } else {
      showNotice('Purchase could not be completed. Please try again or use Restore Purchases.')
    }
  } finally {
    isPurchasing.value = false
  }
}

const handleRestorePurchases = async () => {
  if (isPurchasing.value) return
  isPurchasing.value = true
  try {
    const hasActivePass = await billingManager.restore()
    if (hasActivePass) {
      await store.fetchUsage()
      showNotice('Purchases restored successfully!')
      store.showPaywall = false
    } else {
      showNotice('No active entitlements found to restore.')
    }
  } catch (e: any) {
    console.error('Restore purchases failed:', e)
    showNotice('Restore failed. Please try again shortly.')
  } finally {
    isPurchasing.value = false
  }
}

// Developer Menu States
const versionTapCount = ref(0)
const isDevMenuOpen = ref(false)
const isPerformingDevAction = ref(false)
const localDeviceId = ref('')

const isDevMenuEnabled = import.meta.env.VITE_BILLING_TEST_MODE === 'true' &&
  (import.meta.env.VITE_ENABLE_DEV_MENU === 'true' || import.meta.env.DEV)

const handleVersionTap = async () => {
  if (!isDevMenuEnabled) return
  versionTapCount.value++
  if (versionTapCount.value >= 5) {
    versionTapCount.value = 0
    localDeviceId.value = await getDeviceId()
    isDevMenuOpen.value = true
  }
}

const handleDevAction = async (type: 'trip' | 'yearly' | 'reset') => {
  if (isPerformingDevAction.value) return
  isPerformingDevAction.value = true
  try {
    const isNative = Capacitor.isNativePlatform()
    const apiBase = isNative ? API_BASE_URL : ''
    const deviceId = await getDeviceId()

    const response = await fetch(`${apiBase}/api/mock-purchase`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId, type })
    })
    if (!response.ok) throw new Error('Test billing is unavailable or disabled on this server.')
    store.clearSimulatedUsage()
    await store.fetchUsage()
    store.ocrError = null
    showNotice(type === 'reset' ? 'Test billing reset.' : `Verified test ${type} pass activated.`)
    isDevMenuOpen.value = false
  } catch (err: any) {
    showNotice(err.message || 'Test billing failed. Please retry.')
  } finally {
    isPerformingDevAction.value = false
  }
}

const loadSavedNames = async () => {
  try {
    const savedStr = await getStorageItem('splat_saved_names') || '[]'
    savedCustomNames.value = JSON.parse(savedStr)
  } catch (e) {
    console.error('Failed to load saved names', e)
  }
}

const WEB_ADMIN_KEY = import.meta.env.VITE_WEB_ADMIN_KEY || ''

const isWebUnlocked = ref(false)
const isAdminPasscodeOpen = ref(false)
const adminPasscodeInput = ref('')
const adminPasscodeError = ref('')

const cleanUrlAccessParams = () => {
  try {
    const url = new URL(window.location.href)
    const accessKeys = ['key', 'passcode', 'access', 'admin', 'dev', 'unlock']
    let modified = false
    accessKeys.forEach(k => {
      if (url.searchParams.has(k)) {
        url.searchParams.delete(k)
        modified = true
      }
    })
    if (modified) {
      window.history.replaceState({}, '', url.toString())
    }
  } catch (e) {
    // Ignore URL rewrite errors in non-standard environments
  }
}

const checkWebAccess = () => {
  if (Capacitor.isNativePlatform()) {
    isWebUnlocked.value = true
    return
  }
  const params = new URLSearchParams(window.location.search)
  const keyParam = params.get('key') || params.get('passcode') || params.get('access') || params.get('admin') || params.get('dev')
  
  if (keyParam) {
    if (WEB_ADMIN_KEY && keyParam === WEB_ADMIN_KEY) {
      localStorage.setItem('splat_web_unlocked', 'true')
      cleanUrlAccessParams()
      isWebUnlocked.value = true
      return
    }
    cleanUrlAccessParams()
  }
  
  if (localStorage.getItem('splat_web_unlocked') === 'true') {
    isWebUnlocked.value = true
    return
  }
  isWebUnlocked.value = false
}

// Unlocked via URL parameter (e.g. ?key=SECRET)

const submitAdminPasscode = () => {
  const input = adminPasscodeInput.value.trim()
  if (WEB_ADMIN_KEY && input === WEB_ADMIN_KEY) {
    localStorage.setItem('splat_web_unlocked', 'true')
    cleanUrlAccessParams()
    isWebUnlocked.value = true
    isAdminPasscodeOpen.value = false
  } else {
    adminPasscodeError.value = 'Incorrect passcode'
  }
}

const lockWebAccess = () => {
  localStorage.removeItem('splat_web_unlocked')
  cleanUrlAccessParams()
  isWebUnlocked.value = false
}

onMounted(async () => {
  checkWebAccess()
  const mountStart = performance.now();
  const getElapsed = () => {
    const base = (window as any).__bootstrapStart || mountStart;
    return (performance.now() - base).toFixed(1) + 'ms';
  };
  console.log('[PERF] App.vue onMounted started. Elapsed since bootstrap:', getElapsed());

  // 1. Clear any leftover draft split on cold launch so app starts fresh
  await removeStorageItem('splat_store')
  store.reset()

  // 2. Load local persistent data concurrently (Non-blocking)
  const dbLoadStart = performance.now();
  const localDataPromise = Promise.all([
    store.loadFromLocalStorage(),
    loadHistoryFromStorage(),
    loadSavedNames()
  ]);

  // 2. Fetch usage metrics and entitlements in the background
  store.fetchUsage();

  // 3. Sync DB usage state when the phone app is resumed from background
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      store.fetchUsage()
    }
  })

  // 4. Wait for local storage data to finish loading BEFORE hiding splash screen
  await localDataPromise;
  console.log(`[PERF] Local database loaded in ${(performance.now() - dbLoadStart).toFixed(1)}ms. Total elapsed:`, getElapsed());

  // Check if there was an interrupted pending scan from background/OS kill
  const hasPending = await store.checkPendingScan()
  if (hasPending && store.step === 'capture') {
    hasPendingScanRecovery.value = true
  }

  // 5. Notify Capgo updater and hide native splash screen when ready
  if (Capacitor.isNativePlatform()) {
    const capReadyStart = performance.now();
    try {
      await CapacitorUpdater.notifyAppReady()
      console.log(`[PERF] CapacitorUpdater notifyAppReady done in ${(performance.now() - capReadyStart).toFixed(1)}ms. Total elapsed:`, getElapsed());
    } catch (e) {
      console.warn('CapacitorUpdater notifyAppReady failed:', e)
    }

    const splashHideStart = performance.now();
    try {
      await SplashScreen.hide()
      console.log(`[PERF] SplashScreen hide done in ${(performance.now() - splashHideStart).toFixed(1)}ms. Total elapsed:`, getElapsed());
    } catch (e) {
      console.warn('SplashScreen hide failed:', e)
    }

    // Run background update checks without blocking startup
    (async () => {
      try {
        const response = await fetch(UPDATE_MANIFEST_URL)
        if (response.ok) {
          const manifest = await response.json()
          
          // Get current active version
          const currentInfo = await CapacitorUpdater.current()
          const currentVersion = currentInfo.bundle.id === 'builtin' ? currentInfo.native : currentInfo.bundle.version
          appVersion.value = currentVersion

          // Compare and download update in the background only when the manifest is newer.
          // Never replace the native bundle with an equal, older or unparseable version.
          if (manifest.version && isNewerVersion(manifest.version, currentVersion)) {
            const versionInfo = await CapacitorUpdater.download({
              url: manifest.url,
              version: manifest.version
            })
            
            // Queue the update to be activated on next app launch/restart
            await CapacitorUpdater.next(versionInfo)
            console.log(`CapacitorUpdater: Downloaded version ${manifest.version}, queued for next restart.`)
          }
        }
      } catch (e) {
        console.warn('CapacitorUpdater background update check failed:', e)
      }
    })();

    // Handle native hardware back button presses
    if (Capacitor.isNativePlatform()) {
      App.addListener('backButton', () => {
        if (store.step !== 'capture') {
          goBack()
        } else {
          App.exitApp()
        }
      });

      // Configure and initialize RevenueCat Purchases SDK
      (async () => {
        try {
          await billingManager.initialize()
          await store.fetchUsage()
        } catch (err) {
          console.warn('RevenueCat initialization failed:', err)
        }
      })()
    }
  }
})

const ensureValidParticipantNames = () => {
  store.participants.forEach((p, idx) => {
    if (!p.name || !p.name.trim()) {
      p.name = `Person ${idx + 1}`
    }
  })
}

const onParticipantBlur = (p: { id: string; name: string }, index: number) => {
  if (!p.name || !p.name.trim()) {
    p.name = `Person ${index + 1}`
    store.saveToLocalStorage()
  }
}

const onParticipantNameChanged = async (name: string, index?: number) => {
  if (index !== undefined && store.participants[index]) {
    const p = store.participants[index]
    if (!p.name || !p.name.trim()) {
      p.name = `Person ${index + 1}`
    }
  }
  await store.saveToLocalStorage()
  
  const trimmed = name?.trim()
  if (!trimmed) return
  if (/^Person\s*\d+$/i.test(trimmed)) return // Ignore default Person 1, etc.
  
  if (!savedCustomNames.value.includes(trimmed)) {
    savedCustomNames.value.push(trimmed)
    await setStorageItem('splat_saved_names', JSON.stringify(savedCustomNames.value))
  }
}

const openQuickPicker = (participantId: string) => {
  activePickerParticipantId.value = participantId
  isQuickPickerOpen.value = true
}

const applyQuickName = async (name: string) => {
  if (activePickerParticipantId.value) {
    const p = store.participants.find(part => part.id === activePickerParticipantId.value)
    if (p) {
      p.name = name
      await store.saveToLocalStorage()
    }
  }
  isQuickPickerOpen.value = false
}

// Auto-save history when share step is reached
watch(() => store.step, async (newStep) => {
  if (newStep === 'share') {
    await store.saveToHistory()
    await loadHistoryFromStorage()
  }
})

const isHistoryDetailOpen = ref(false)
const selectedHistorySplit = ref<any | null>(null)

const historyDetailBreakdown = computed(() => {
  if (!selectedHistorySplit.value) return []
  return calculateSplitBreakdown(selectedHistorySplit.value)
})

const loadSavedSplit = (split: any) => {
  selectedHistorySplit.value = split
  isHistoryDetailOpen.value = true
}

const confirmRestoreSplit = async (targetStep: 'edit' | 'share') => {
  if (!selectedHistorySplit.value) return
  
  const hasActiveItems = store.items.length > 0
  const isDifferentSplit = store.splitId !== selectedHistorySplit.value.splitId
  
  if (hasActiveItems && isDifferentSplit) {
    if (!(await askConfirm("You have an active split in progress. Loading this split will overwrite it. Proceed?"))) {
      return
    }
  }
  
  await store.loadSplit(selectedHistorySplit.value)
  if (targetStep === 'edit') {
    store.step = 'edit'
  } else {
    store.step = 'share'
  }
  isHistoryDetailOpen.value = false
}

const clearHistory = async () => {
  if (await askConfirm("Are you sure you want to clear your saved splits history?", 'Clear')) {
    for (const split of savedSplits.value) {
      await removeStorageItem(`splat_image_${split.splitId}`)
    }
    await removeStorageItem('splat_history')
    savedSplits.value = []
  }
}

const formatDate = (timestamp: number) => {
  const date = new Date(timestamp)
  return date.toLocaleDateString(undefined, { 
    month: 'short', 
    day: 'numeric', 
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  })
}

// Item allocation modal states
const isAllocationOpen = ref(false)
const selectedItemId = ref<string | null>(null)

const selectedItem = computed(() => {
  if (!selectedItemId.value) return null
  return store.items.find(item => item.id === selectedItemId.value) || null
})

// Edit Item details modal state
const isEditItemOpen = ref(false)
const editingItemId = ref<string | null>(null)
const editingItemName = ref('')
const editingItemPrice = ref(0)
const editingItemQuantity = ref(1)

const openEditItemModal = (itemId: string) => {
  const item = store.items.find(i => i.id === itemId)
  if (!item) return
  editingItemId.value = itemId
  editingItemName.value = item.name
  editingItemPrice.value = item.price
  editingItemQuantity.value = item.quantity || 1
  isEditItemOpen.value = true
}

const saveEditItem = () => {
  if (!editingItemId.value) return
  const item = store.items.find(i => i.id === editingItemId.value)
  if (item) {
    item.name = editingItemName.value
    item.price = Number(editingItemPrice.value) || 0
    
    const prevQty = item.quantity
    const newQty = Math.max(1, Math.floor(Number(editingItemQuantity.value) || 1))
    item.quantity = newQty
    
    if (!item.assignedQuantities) item.assignedQuantities = {}
    
    if (newQty === 1) {
      item.assignedQuantities = {}
      item.assignedTo.forEach(pId => {
        item.assignedQuantities![pId] = 1
      })
      item.isSplitEvenly = undefined
    } else if (newQty !== prevQty) {
      if (item.isSplitEvenly === undefined) {
        item.isSplitEvenly = true
      }
      if (item.assignedTo.length === 0) {
        item.assignedTo = store.participants.map(p => p.id)
      }
    }
    store.saveToLocalStorage()
  }
  isEditItemOpen.value = false
  editingItemId.value = null
}

// Quantity-based allocation helpers
const getRemainingQuantity = (item: any) => {
  if (!item) return 0
  const qty = item.quantity || 1
  const assigned = Object.values(item.assignedQuantities || {}).reduce((sum: number, val: any) => sum + (Number(val) || 0), 0)
  return Math.max(0, qty - assigned)
}

const incrementAssignment = (itemId: string, participantId: string) => {
  const item = store.items.find(i => i.id === itemId)
  if (!item) return
  if (!item.assignedQuantities) item.assignedQuantities = {}
  
  const remaining = getRemainingQuantity(item)
  if (remaining <= 0) return
  
  const current = item.assignedQuantities[participantId] || 0
  item.assignedQuantities[participantId] = current + 1
  
  if (!item.assignedTo.includes(participantId)) {
    item.assignedTo.push(participantId)
  }
  store.saveToLocalStorage()
}

const decrementAssignment = (itemId: string, participantId: string) => {
  const item = store.items.find(i => i.id === itemId)
  if (!item) return
  if (!item.assignedQuantities) return
  
  const current = item.assignedQuantities[participantId] || 0
  if (current <= 0) return
  
  // If current is less than or equal to 1, decrementing deletes it
  if (current <= 1) {
    delete item.assignedQuantities[participantId]
    item.assignedTo = item.assignedTo.filter(pId => pId !== participantId)
  } else {
    item.assignedQuantities[participantId] = Math.max(0, current - 1)
  }
  store.saveToLocalStorage()
}

const onAllocationValueInput = (itemId: string, participantId: string, event: Event) => {
  const item = store.items.find(i => i.id === itemId)
  if (!item) return
  if (!item.assignedQuantities) item.assignedQuantities = {}
  
  const target = event.target as HTMLInputElement
  const rawValue = parseFloat(target.value)
  const value = isNaN(rawValue) ? 0 : rawValue
  
  const otherAssignedSum = Object.entries(item.assignedQuantities)
    .filter(([pId]) => pId !== participantId)
    .reduce((sum, [, val]) => sum + (Number(val) || 0), 0)
    
  const maxAllowed = Math.max(0, (item.quantity || 1) - otherAssignedSum)
  const clampedValue = Math.min(maxAllowed, Math.max(0, value))
  
  if (clampedValue > 0) {
    item.assignedQuantities[participantId] = clampedValue
    if (!item.assignedTo.includes(participantId)) {
      item.assignedTo.push(participantId)
    }
  } else {
    delete item.assignedQuantities[participantId]
    item.assignedTo = item.assignedTo.filter(pId => pId !== participantId)
  }
  
  target.value = String(clampedValue)
  store.saveToLocalStorage()
}

// Allocation validation helpers
const isItemFullyAllocated = (item: any) => {
  if (!item) return false
  const qty = item.quantity || 1
  if (qty === 1 || item.isSplitEvenly) {
    return item.assignedTo.length > 0
  }
  const assigned = Object.values(item.assignedQuantities || {}).reduce((sum: number, val: any) => sum + (Number(val) || 0), 0)
  return assigned === qty
}

const hasAllocationErrors = computed(() => {
  return store.items.some(item => !isItemFullyAllocated(item))
})

const toggleSplitEvenly = (item: any) => {
  if (!item) return
  item.isSplitEvenly = !item.isSplitEvenly
  
  if (item.isSplitEvenly) {
    item.assignedQuantities = {}
  } else {
    item.assignedQuantities = {}
    item.assignedTo = []
  }
  store.saveToLocalStorage()
}

const OCR_IMAGE_MAX_DIM = 1600
const OCR_IMAGE_QUALITY = 0.75

const captureNativeImage = async (source: CameraSource) => {
  try {
    const image = await Camera.getPhoto({
      quality: 80,
      allowEditing: false,
      resultType: CameraResultType.Base64,
      source: source
    })
    if (image.base64String) {
      const mimeType = `image/${image.format}`
      const dataUrl = `data:${mimeType};base64,${image.base64String}`
      const compressed = await compressAndResizeImage(dataUrl, OCR_IMAGE_MAX_DIM, OCR_IMAGE_QUALITY)
      store.simulateOCR(compressed)
    }
  } catch (e) {
    console.warn('Native camera capture cancelled or failed', e)
  }
}

const checkConfirmDataLoss = async () => {
  if (store.items.length > 0 || store.participants.length > 0) {
    return await askConfirm('Are you sure you want to discard your current split?', 'Discard')
  }
  return true
}

// Trigger native device camera
const triggerCamera = async () => {
  if (!(await checkConfirmDataLoss())) return
  if (!isOnline.value) {
    showNotice('Network Connection Required to Scan. Tap "Manual" instead.')
    return
  }
  if (isScanLimitReached.value) {
    store.showPaywall = true
    return
  }
  if (Capacitor.isNativePlatform()) {
    captureNativeImage(CameraSource.Camera)
  } else if (cameraInput.value) {
    cameraInput.value.click()
  }
}

// Trigger gallery file picker
const triggerGallery = async () => {
  if (!(await checkConfirmDataLoss())) return
  if (!isOnline.value) {
    showNotice('Network Connection Required to Scan. Tap "Manual" instead.')
    return
  }
  if (isScanLimitReached.value) {
    store.showPaywall = true
    return
  }
  if (Capacitor.isNativePlatform()) {
    captureNativeImage(CameraSource.Photos)
  } else if (galleryInput.value) {
    galleryInput.value.click()
  }
}

// Handle file capture
const onFileCaptured = (event: Event) => {
  const target = event.target as HTMLInputElement
  if (target.files && target.files.length > 0) {
    const file = target.files[0]
    const reader = new FileReader()
    reader.onload = async (e) => {
      const dataUri = e.target?.result as string
      const compressed = await compressAndResizeImage(dataUri, OCR_IMAGE_MAX_DIM, OCR_IMAGE_QUALITY)
      store.simulateOCR(compressed)
    }
    reader.readAsDataURL(file)
  }
}

// Select a demo template to quickly test the app
const loadDemoReceipt = async (index: number) => {
  if (!(await checkConfirmDataLoss())) return
  store.simulateOCR(`demo_image_uri_${index}`)
}

// Start splitting manually by skipping OCR and initializing a blank item
const startManualEntry = async () => {
  if (!(await checkConfirmDataLoss())) return
  store.reset()
  store.step = 'edit'
  store.addItem('New Item', 0)
}

const onCategoryChanged = () => {
  store.items.forEach(item => {
    const qty = Number(item.quantity) || 1
    if (store.category === 'transport_fuel' || store.category === 'lodging') {
      item.isSplitEvenly = true
    } else if (store.category === 'tickets_entertainment') {
      item.isSplitEvenly = false
    } else if (qty > 1) {
      item.isSplitEvenly = true
    }
  })
  store.saveToLocalStorage()
}

// Custom select dropdown overlay sheet states and triggers
const isSelectorOpen = ref(false)
const selectorType = ref<'category' | 'currency' | null>(null)
const selectorTitle = ref('')
const selectorOptions = ref<{ value: any; label: string; icon?: string }[]>([])

const openCategorySelector = () => {
  selectorType.value = 'category'
  selectorTitle.value = 'Select Category'
  selectorOptions.value = [
    { value: 'food_drink', label: 'Food & Drink', icon: '🍔' },
    { value: 'groceries', label: 'Groceries', icon: '🛒' },
    { value: 'transport_fuel', label: 'Transport / Fuel', icon: '⛽' },
    { value: 'lodging', label: 'Lodging', icon: '🏨' },
    { value: 'tickets_entertainment', label: 'Tickets / Event', icon: '🎫' },
    { value: 'shopping', label: 'Shopping', icon: '🛍' },
    { value: 'activities', label: 'Activities', icon: '🏂' },
    { value: 'general', label: 'General / Other', icon: '⚙' }
  ]
  isSelectorOpen.value = true
}

const isCustomCurrencyOpen = ref(false)
const customCurrencyInput = ref('')

const DEFAULT_CURRENCIES = [
  { value: '$', label: 'USD ($) - US Dollar' },
  { value: 'CA$', label: 'CAD (CA$) - Canadian Dollar' },
  { value: 'A$', label: 'AUD (A$) - Australian Dollar' },
  { value: '€', label: 'EUR (€) - Euro' },
  { value: '£', label: 'GBP (£) - British Pound' },
  { value: '฿', label: 'THB (฿) - Thai Baht' },
  { value: '¥', label: 'JPY/CNY (¥) - Yen / Yuan' },
  { value: '₩', label: 'KRW (₩) - South Korean Won' },
  { value: '₹', label: 'INR (₹) - Indian Rupee' },
  { value: 'CHF', label: 'CHF - Swiss Franc' },
  { value: 'S$', label: 'SGD (S$) - Singapore Dollar' },
  { value: 'HK$', label: 'HKD (HK$) - Hong Kong Dollar' },
  { value: 'NZ$', label: 'NZD (NZ$) - New Zealand Dollar' },
  { value: 'Mex$', label: 'MXN (Mex$) - Mexican Peso' },
  { value: 'R$', label: 'BRL (R$) - Brazilian Real' },
  { value: 'kr', label: 'SEK/NOK (kr) - Krone' },
  { value: 'zł', label: 'PLN (zł) - Polish Złoty' },
  { value: '₫', label: 'VND (₫) - Vietnamese Đồng' },
  { value: 'RM', label: 'MYR (RM) - Malaysian Ringgit' },
  { value: 'Rp', label: 'IDR (Rp) - Indonesian Rupiah' },
  { value: '₱', label: 'PHP (₱) - Philippine Peso' },
  { value: 'AED', label: 'AED - UAE Dirham' },
  { value: 'SAR', label: 'SAR - Saudi Riyal' },
  { value: '₺', label: 'TRY (₺) - Turkish Lira' },
  { value: 'R', label: 'ZAR (R) - South African Rand' },
  { value: 'custom', label: '✏️ Custom / Manual Entry...' }
]

const openCurrencySelector = () => {
  selectorType.value = 'currency'
  selectorTitle.value = 'Select Currency'
  selectorOptions.value = DEFAULT_CURRENCIES
  isSelectorOpen.value = true
}

const selectOption = (val: any) => {
  if (selectorType.value === 'category') {
    store.category = val
    onCategoryChanged()
  } else if (selectorType.value === 'currency') {
    if (val === 'custom') {
      customCurrencyInput.value = store.currencySymbol || ''
      isCustomCurrencyOpen.value = true
    } else {
      store.currencySymbol = val
      store.saveToLocalStorage()
    }
  }
  isSelectorOpen.value = false
}

const applyCustomCurrency = () => {
  const trimmed = customCurrencyInput.value.trim()
  if (trimmed) {
    store.currencySymbol = trimmed
    store.saveToLocalStorage()
  }
  isCustomCurrencyOpen.value = false
}

const getCategoryLabel = (category: string) => {
  switch (category) {
    case 'food_drink': return '🍔 Food & Drink'
    case 'groceries': return '🛒 Groceries'
    case 'transport_fuel': return '⛽ Transport / Fuel'
    case 'lodging': return '🏨 Lodging'
    case 'tickets_entertainment': return '🎫 Tickets / Event'
    case 'shopping': return '🛍 Shopping'
    case 'activities': return '🏂 Activities'
    default: return '⚙ General / Other'
  }
}

const getCurrencyLabel = (symbol: string) => {
  const match = DEFAULT_CURRENCIES.find(c => c.value === symbol)
  if (match && match.value !== 'custom') return match.label
  return `${symbol}`
}


// Handle navigation validation
const isEditValid = computed(() => store.items.length > 0 && itemsSubtotal.value > 0)
const isParticipantsValid = computed(() => store.participants.length > 0)

const isStepSelectable = (targetStep: 'edit' | 'participants' | 'allocate' | 'share') => {
  if (targetStep === 'edit') return true
  if (targetStep === 'participants') return isEditValid.value
  if (targetStep === 'allocate') return isEditValid.value && isParticipantsValid.value
  if (targetStep === 'share') return isEditValid.value && isParticipantsValid.value && !hasAllocationErrors.value
  return false
}

const navigateToStep = (targetStep: 'edit' | 'participants' | 'allocate' | 'share') => {
  if (!isStepSelectable(targetStep)) return

  ensureValidParticipantNames()

  if (targetStep === 'allocate' || targetStep === 'share') {
    // Automatically assign everyone to unallocated single-quantity items
    store.autoAssignUnallocatedItems()
  }

  store.step = targetStep
}

const canGoNext = computed(() => {
  if (store.step === 'capture') {
    return false
  }
  if (store.step === 'edit') {
    return isEditValid.value
  }
  if (store.step === 'participants') {
    return isParticipantsValid.value
  }
  if (store.step === 'allocate') {
    return !hasAllocationErrors.value
  }
  return true
})

// Move step forward
const goNext = () => {
  if (!canGoNext.value) return

  ensureValidParticipantNames()

  if (store.step === 'capture') {
    store.step = 'edit'
  } else if (store.step === 'edit') {
    store.step = 'participants'
  } else if (store.step === 'participants') {
    store.step = 'allocate'
    // Automatically assign everyone to unallocated single-quantity items
    store.autoAssignUnallocatedItems()
  } else if (store.step === 'allocate') {
    store.step = 'share'
  }
}

// Move step backward
const goBack = () => {
  if (store.step === 'edit') {
    store.step = 'capture'
  } else if (store.step === 'participants') {
    store.step = 'edit'
  } else if (store.step === 'allocate') {
    store.step = 'participants'
  } else if (store.step === 'share') {
    store.step = 'allocate'
  }
}

// Reset app back to landing page
const handleReset = async () => {
  const isHistoryBill = savedSplits.value.some(split => split.splitId === store.splitId)
  
  if (isHistoryBill) {
    if (store.isModified) {
      if (!(await askConfirm('Are you sure you want to discard your edits? The original saved bill in history will not be affected.', 'Discard'))) {
        return
      }
    }
  } else {
    if (store.items.length > 0 || store.participants.length > 0) {
      if (!(await askConfirm('Are you sure you want to reset the current split? All items and participants will be deleted.', 'Reset'))) {
        return
      }
    }
  }
  store.reset()
}

// Open allocation dialog for an item
const openAllocation = (itemId: string) => {
  selectedItemId.value = itemId
  isAllocationOpen.value = true
}

// Bulk Allocation State & Handlers
const isBulkMode = ref(false)
const bulkSelectedItems = ref<string[]>([])
const isBulkAssignOpen = ref(false)
const bulkSelectedParticipants = ref<string[]>([])

let longPressTimer: ReturnType<typeof setTimeout> | null = null
let longPressTriggered = false
let startX = 0
let startY = 0

const onItemPointerDown = (event: PointerEvent, itemId: string) => {
  startX = event.clientX
  startY = event.clientY
  longPressTriggered = false
  
  longPressTimer = setTimeout(() => {
    longPressTriggered = true
    enterBulkMode(itemId)
  }, 600) // 600ms hold triggers bulk selection mode
}

const onItemPointerUp = () => {
  if (longPressTimer) {
    clearTimeout(longPressTimer)
    longPressTimer = null
  }
}

const onItemClick = (event: Event, itemId: string) => {
  if (longPressTriggered) {
    event.preventDefault()
    event.stopPropagation()
    return
  }
  
  if (isBulkMode.value) {
    toggleBulkItem(itemId)
  } else {
    openAllocation(itemId)
  }
}

const onItemPointerMove = (event: PointerEvent) => {
  if (longPressTimer) {
    const dx = Math.abs(event.clientX - startX)
    const dy = Math.abs(event.clientY - startY)
    if (dx > 8 || dy > 8) {
      clearTimeout(longPressTimer)
      longPressTimer = null
    }
  }
}

const onItemPointerLeave = () => {
  if (longPressTimer) {
    clearTimeout(longPressTimer)
    longPressTimer = null
  }
}

const enterBulkMode = (itemId: string) => {
  isBulkMode.value = true
  bulkSelectedItems.value = [itemId]
  if (navigator.vibrate) {
    navigator.vibrate(50)
  }
}

const toggleBulkItem = (itemId: string) => {
  const idx = bulkSelectedItems.value.indexOf(itemId)
  if (idx > -1) {
    bulkSelectedItems.value.splice(idx, 1)
  } else {
    bulkSelectedItems.value.push(itemId)
  }
  
  if (bulkSelectedItems.value.length === 0) {
    exitBulkMode()
  }
}

const exitBulkMode = () => {
  isBulkMode.value = false
  bulkSelectedItems.value = []
}

const selectAllItems = () => {
  bulkSelectedItems.value = store.items.map(item => item.id)
}

const toggleBulkParticipant = (pId: string) => {
  const idx = bulkSelectedParticipants.value.indexOf(pId)
  if (idx > -1) {
    bulkSelectedParticipants.value.splice(idx, 1)
  } else {
    bulkSelectedParticipants.value.push(pId)
  }
}

const bulkSelectEveryone = () => {
  bulkSelectedParticipants.value = store.participants.map(p => p.id)
}

const bulkClearEveryone = () => {
  bulkSelectedParticipants.value = []
}

const openBulkAssignDialog = () => {
  bulkSelectedParticipants.value = []
  isBulkAssignOpen.value = true
}

const applyBulkAssignment = () => {
  bulkSelectedItems.value.forEach(itemId => {
    const item = store.items.find(i => i.id === itemId)
    if (item) {
      item.assignedTo = [...bulkSelectedParticipants.value]
    }
  })
  store.saveToLocalStorage()
  isBulkAssignOpen.value = false
  exitBulkMode()
}

const clearBulkAssignments = () => {
  bulkSelectedItems.value.forEach(itemId => {
    const item = store.items.find(i => i.id === itemId)
    if (item) {
      item.assignedTo = []
    }
  })
  store.saveToLocalStorage()
  exitBulkMode()
}

// Format participant initials for circular badges
const getInitials = (name: string) => {
  return name.trim().split(' ').map(n => n[0]).join('').substring(0, 2).toUpperCase()
}

const getCategoryIcon = (category: string) => {
  switch (category) {
    case 'food_drink': return 'pi pi-utensils'
    case 'groceries': return 'pi pi-shopping-cart'
    case 'transport_fuel': return 'pi pi-car'
    case 'lodging': return 'pi pi-home'
    case 'tickets_entertainment': return 'pi pi-ticket'
    case 'shopping': return 'pi pi-shopping-bag'
    case 'activities': return 'pi pi-compass'
    default: return 'pi pi-cog'
  }
}

// Copy full summary to clipboard
const copyToClipboard = async () => {
  const text = shareTextSummary.value
  try {
    if (Capacitor.isNativePlatform()) {
      await Clipboard.write({ string: text })
    } else {
      await navigator.clipboard.writeText(text)
    }
    copySuccess.value = true
    setTimeout(() => {
      copySuccess.value = false
    }, 2000)
  } catch (e) {
    console.error('Failed to copy', e)
  }
}

// Share full summary via native share sheet
const shareToNative = async () => {
  const text = shareTextSummary.value
  try {
    if (Capacitor.isNativePlatform()) {
      await Share.share({
        title: store.billName,
        text: text,
        dialogTitle: 'Share Split Summary'
      })
    } else if (navigator.share) {
      await navigator.share({ title: store.billName, text })
    } else {
      // Fallback: just copy
      await copyToClipboard()
    }
  } catch (e) {
    console.error('Failed to share', e)
  }
}

// Copy single person's breakdown to clipboard
const copyPersonToClipboard = async () => {
  const text = personShareText.value
  if (!text) return
  try {
    if (Capacitor.isNativePlatform()) {
      await Clipboard.write({ string: text })
    } else {
      await navigator.clipboard.writeText(text)
    }
    copySuccess.value = true
    setTimeout(() => {
      copySuccess.value = false
    }, 2000)
  } catch (e) {
    console.error('Failed to copy', e)
  }
}

// Share single person's breakdown via native share sheet
const sharePersonToNative = async () => {
  const text = personShareText.value
  const p = selectedBreakdownPerson.value
  if (!text || !p) return
  try {
    if (Capacitor.isNativePlatform()) {
      await Share.share({
        title: `${p.name}'s split`,
        text: text,
        dialogTitle: `Share ${p.name}'s Split`
      })
    } else if (navigator.share) {
      await navigator.share({ title: `${p.name}'s split`, text })
    } else {
      await copyPersonToClipboard()
    }
  } catch (e) {
    console.error('Failed to share', e)
  }
}

// Scan Issue Report Modal State
const isReportModalOpen = ref(false)
const reportTrigger = ref<ScanIssueTrigger>('ocr_error')
const reportNote = ref('')
const reportIncludePhoto = ref(false)
const reportWebsite = ref('')
const isSubmittingReport = ref(false)
const reportError = ref<string | null>(null)

const hasReportableBillPhoto = computed(() =>
  Boolean(store.receiptImage && store.receiptImage.startsWith('data:image/'))
)
const reportButtonLabel = computed(() => (store.scanIssueReported ? 'Reported ✓' : 'Report Issue'))
const reportButtonIcon = computed(() => (store.scanIssueReported ? 'pi pi-check' : 'pi pi-flag'))

const openScanIssueReportModal = (trigger: ScanIssueTrigger) => {
  if (store.scanIssueReported) return
  reportTrigger.value = trigger
  reportNote.value = ''
  reportIncludePhoto.value = false
  reportWebsite.value = ''
  reportError.value = null
  isReportModalOpen.value = true
}

const handleSubmitScanIssueReport = async () => {
  if (isSubmittingReport.value || store.scanIssueReported) return
  isSubmittingReport.value = true
  reportError.value = null
  try {
    const result = await store.submitScanIssueReport({
      trigger: reportTrigger.value,
      note: reportNote.value,
      includePhoto: reportIncludePhoto.value,
      appVersion: appVersion.value,
      website: reportWebsite.value
    })
    if (result.ok) {
      isReportModalOpen.value = false
      reportNote.value = ''
      reportIncludePhoto.value = false
      reportWebsite.value = ''
    } else {
      reportError.value = result.error || 'Unable to send report right now. Please try again later.'
    }
  } finally {
    isSubmittingReport.value = false
  }
}

// Select all text in an input on focus
const selectAllText = (event: Event) => {
  const target = event.target as HTMLInputElement
  if (target) {
    target.select()
  }
}
</script>

<template>
  <!-- 1. Web Advertising Landing Page (shown when web version is NOT unlocked and NOT running in native app) -->
  <div v-if="!isWebUnlocked" class="web-landing-page min-h-screen bg-slate-950 text-slate-100 flex flex-col font-sans selection:bg-emerald-500 selection:text-white relative overflow-hidden">
    <!-- Ambient Radial Glow Spotlights -->
    <div class="absolute -top-40 -left-40 w-[30rem] h-[30rem] bg-emerald-500/15 rounded-full blur-[140px] pointer-events-none"></div>
    <div class="absolute top-1/3 -right-40 w-[30rem] h-[30rem] bg-purple-500/15 rounded-full blur-[140px] pointer-events-none"></div>
    <div class="absolute -bottom-40 left-1/3 w-[30rem] h-[30rem] bg-teal-500/15 rounded-full blur-[140px] pointer-events-none"></div>

    <!-- Floating Glassmorphic Nav Bar -->
    <header class="w-full max-w-6xl mx-auto px-4 sm:px-6 py-5 sticky top-0 z-50">
      <div class="w-full px-6 py-3.5 rounded-2xl bg-slate-900/75 border border-slate-800/80 backdrop-blur-md shadow-2xl flex justify-between items-center">
        <div class="flex items-center gap-3">
          <img src="/store_icon_512.png" alt="Splat Logo" class="w-10 h-10 rounded-xl shadow-lg border border-slate-700/60" />
          <span class="font-black text-2xl tracking-tight text-white">Splat</span>
        </div>
      </div>
    </header>

    <!-- Main Hero Section: Split Grid on Desktop (lg:grid lg:grid-cols-12) -->
    <main class="flex-1 w-full max-w-6xl mx-auto px-6 py-10 lg:py-16 flex flex-col items-center gap-16 z-10">
      
      <!-- Responsive Hero Grid -->
      <div class="w-full grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-center text-center lg:text-left">
        
        <!-- Hero Left Column: Copy & CTAs (col-span-7) -->
        <div class="lg:col-span-7 flex flex-col items-center lg:items-start gap-6">
          <!-- Headline -->
          <h1 class="text-4xl sm:text-6xl lg:text-6xl xl:text-7xl font-black tracking-tight text-white leading-[1.08]">
            Snap Receipts. <br />
            <span class="bg-gradient-to-r from-emerald-400 via-teal-300 to-purple-400 bg-clip-text text-transparent">Split Bills. Zero Math.</span>
          </h1>

          <!-- Value Prop Subtitle -->
          <p class="text-slate-400 text-base sm:text-lg lg:text-xl max-w-2xl leading-relaxed font-normal">
            The mobile bill splitter. Take a photo of any receipt to itemize, split by exact quantities, and share breakdown totals with friends instantly.
          </p>

          <!-- Download Action Buttons -->
          <div class="flex justify-center lg:justify-start w-full mt-2">
            <!-- Google Play -->
            <a 
              href="https://play.google.com/store/apps/details?id=com.mickrheault.splat" 
              target="_blank"
              rel="noopener noreferrer"
              class="w-full max-w-md sm:w-auto sm:min-w-[220px] flex items-center justify-center gap-3 bg-gradient-to-b from-slate-900 to-slate-950 hover:from-slate-800 hover:to-slate-900 border border-slate-800 hover:border-emerald-500/50 text-white px-6 py-4 rounded-2xl shadow-2xl transition-all duration-300 hover:-translate-y-0.5 group cursor-pointer"
            >
              <i class="pi pi-google text-2xl text-emerald-400 group-hover:scale-110 transition-transform"></i>
              <div class="flex flex-col text-left">
                <span class="text-[10px] font-bold text-slate-400 uppercase tracking-widest">Get it on</span>
                <span class="font-extrabold text-sm tracking-wide text-white">Google Play</span>
              </div>
            </a>
          </div>
        </div>

        <!-- Hero Right Column: Device Graphic Mockup Showcase (col-span-5) -->
        <div class="lg:col-span-5 relative w-full flex justify-center">
          <div class="w-full max-w-md lg:max-w-none p-3 sm:p-4 rounded-3xl bg-slate-900/50 border border-slate-800/80 shadow-2xl shadow-emerald-950/40 backdrop-blur-md relative overflow-hidden group transform lg:-rotate-1 lg:hover:rotate-0 transition-transform duration-500">
            <!-- Floating Stat Badges overlay -->
            <div class="absolute top-6 left-6 z-20 flex items-center gap-2 px-3.5 py-2 rounded-xl bg-slate-950/90 border border-slate-800 text-xs font-bold text-emerald-400 shadow-xl backdrop-blur-md">
              <i class="pi pi-bolt text-emerald-400"></i>
              <span>Instant OCR</span>
            </div>
            <div class="absolute bottom-6 right-6 z-20 flex items-center gap-2 px-3.5 py-2 rounded-xl bg-slate-950/90 border border-slate-800 text-xs font-bold text-purple-400 shadow-xl backdrop-blur-md">
              <i class="pi pi-users text-purple-400"></i>
              <span>Itemized Totals</span>
            </div>

            <img 
              src="/store_feature_1024x500.png" 
              alt="Splat Bill Splitter App Showcase" 
              class="w-full h-auto rounded-2xl border border-slate-800/80 object-cover shadow-2xl transition-transform duration-700 group-hover:scale-[1.02]"
            />
          </div>
        </div>
      </div>
    </main>

    <!-- Sleek Glass Footer -->
    <footer class="w-full max-w-6xl mx-auto px-6 py-8 border-t border-slate-900/80 text-center flex flex-col sm:flex-row justify-between items-center gap-4 text-xs text-slate-500 z-10">
      <div class="flex items-center gap-2">
        <span>© 2026 Splat App. Built for iOS & Android.</span>
      </div>
      <div class="flex items-center gap-5">
        <a href="/terms.html" target="_blank" class="hover:text-slate-300 transition-colors">Terms of Use</a>
        <a href="/privacy.html" target="_blank" class="hover:text-slate-300 transition-colors">Privacy Policy</a>
        <a href="mailto:michael.rheault@gmail.com?subject=Splat%20Support" class="hover:text-slate-300 transition-colors">Support</a>
      </div>
    </footer>
  </div>

  <!-- 2. Full Splat Web App Interface (shown when unlocked or in native mobile app) -->
  <div v-else>
    <!-- Main Header Stepper -->
    <header class="app-header">
    <div class="brand-logo-container" v-if="store.step === 'capture'">
      <img src="/splat_logo.png?v=2" alt="SPLAT Logo" class="brand-logo" />
    </div>
    
    <!-- Step indicator visualization -->
    <div class="stepper" v-else-if="!store.isParsing" aria-label="Progress Stepper">
      <div 
        class="step-node" 
        :class="{ 
          'active': store.step === 'edit', 
          'completed': store.step !== 'edit',
          'selectable': isStepSelectable('edit')
        }"
        :aria-current="store.step === 'edit' ? 'step' : undefined"
        title="Step 1: Receipt Items"
        @click="navigateToStep('edit')"
      >
        <i v-if="store.step !== 'edit'" class="pi pi-check text-xs"></i>
        <span v-else>1</span>
      </div>
      <div 
        class="step-node" 
        :class="{ 
          'active': store.step === 'participants', 
          'completed': store.step !== 'edit' && store.step !== 'participants',
          'selectable': isStepSelectable('participants')
        }"
        :aria-current="store.step === 'participants' ? 'step' : undefined"
        title="Step 2: Participants"
        @click="navigateToStep('participants')"
      >
        <i v-if="store.step === 'allocate' || store.step === 'share'" class="pi pi-check text-xs"></i>
        <span v-else>2</span>
      </div>
      <div 
        class="step-node" 
        :class="{ 
          'active': store.step === 'allocate', 
          'completed': store.step === 'share',
          'selectable': isStepSelectable('allocate')
        }"
        :aria-current="store.step === 'allocate' ? 'step' : undefined"
        title="Step 3: Assign Items"
        @click="navigateToStep('allocate')"
      >
        <i v-if="store.step === 'share'" class="pi pi-check text-xs"></i>
        <span v-else>3</span>
      </div>
      <div 
        class="step-node" 
        :class="{ 
          'active': store.step === 'share',
          'selectable': isStepSelectable('share')
        }"
        :aria-current="store.step === 'share' ? 'step' : undefined"
        title="Step 4: Summary & Breakdown"
        @click="navigateToStep('share')"
      >4</div>
    </div>
  </header>

  <!-- Application Content Section -->
  <main class="app-content">
    
    <!-- OCR Loading scanning Screen -->
    <div v-if="store.isParsing" class="parsing-overlay">
      <div class="ocr-scanner"></div>
      <h3>Parsing Receipt Image...</h3>
      <p class="text-secondary text-sm">Please ensure the photo is clear and well-lit.</p>
      <p class="text-secondary/80 text-xs mt-1">Scanning is limited to 45 seconds.</p>
    </div>

    <!-- Step 1: Image Capture -->
    <div v-else-if="store.step === 'capture'" class="step-view">
      <div class="text-center py-4">
        <h2 class="text-2xl font-extrabold mb-1">Split Bills Instantly</h2>
      </div>

      <!-- OCR Error Notice -->
      <div v-if="store.ocrError" data-testid="ocr-error-banner" class="error-banner mb-3">
        <div class="flex justify-between items-start">
          <div class="flex gap-2 items-start text-left">
            <i class="pi pi-exclamation-triangle text-rose-500 mt-0.5" style="font-size: 1.1rem;"></i>
            <div>
              <h5 class="font-extrabold text-sm text-slate-900 dark:text-slate-100">OCR Parsing Failed</h5>
              <p class="text-xs text-secondary mt-0.5">{{ store.ocrError }}</p>
            </div>
          </div>
          <Button 
            icon="pi pi-times" 
            class="p-button-text p-button-danger p-button-sm" 
            :style="{ height: 'auto', minWidth: 'auto', padding: '0 !important' }"
            @click="store.ocrError = null" 
          />
        </div>
        <div v-if="canReportOcrError(store.ocrError)" class="flex justify-end mt-2">
          <Button
            :label="reportButtonLabel"
            :icon="reportButtonIcon"
            class="p-button-outlined p-button-sm text-xs py-1 px-2.5"
            :class="store.scanIssueReported ? 'p-button-secondary' : 'p-button-danger'"
            :disabled="store.scanIssueReported"
            @click="openScanIssueReportModal('ocr_error')"
          />
        </div>
      </div>

      <!-- Pending Scan Interrupted Recovery Banner -->
      <div v-if="hasPendingScanRecovery && store.pendingScanImage && !store.isParsing" data-testid="pending-scan-banner" class="mb-3 p-3 bg-blue-950/80 border-2 border-blue-500 rounded-xl text-white shadow-[3px_3px_0px_rgba(59,130,246,0.6)]">
        <div class="flex items-start justify-between gap-2">
          <div class="flex gap-2.5 items-start text-left">
            <i class="pi pi-sync text-blue-400 mt-1" style="font-size: 1.2rem;"></i>
            <div>
              <h5 class="font-extrabold text-sm text-white">Resume Previous Scan?</h5>
              <p class="text-xs text-blue-200 mt-0.5">Your last scan was interrupted when the app closed.</p>
            </div>
          </div>
          <Button 
            icon="pi pi-times" 
            class="p-button-text p-button-sm text-blue-300 hover:text-white" 
            :style="{ height: 'auto', minWidth: 'auto', padding: '0 !important' }"
            @click="dismissPendingScan" 
          />
        </div>
        <div class="flex gap-2 mt-3 justify-end">
          <Button 
            label="Discard" 
            class="p-button-text p-button-sm text-xs text-slate-300 hover:text-white px-2 py-1" 
            @click="dismissPendingScan" 
          />
          <Button 
            label="Resume Scan" 
            icon="pi pi-play" 
            class="p-button-primary p-button-sm text-xs font-bold px-3 py-1 bg-blue-600 hover:bg-blue-500 border-none" 
            @click="retryPendingScan" 
          />
        </div>
      </div>

      <div class="flex flex-col gap-4">
        <!-- Option 1: Live Camera -->
        <div 
          data-testid="capture-camera-card"
          class="capture-option-card" 
          :class="{ 'locked-option': isScanLimitReached || !isOnline }"
          @click="triggerCamera"
        >
          <i :class="!isOnline ? 'pi pi-wifi text-amber-500/80 capture-icon-sm' : (isScanLimitReached ? 'pi pi-lock text-rose-500/80 capture-icon-sm' : 'pi pi-camera capture-icon-sm')" style="font-size: 48px !important;"></i>
          <div>
            <h4 class="font-bold text-lg flex items-center gap-1.5 justify-center xs:justify-start">
              Scan Receipt with Camera
              <span v-if="!isOnline" class="text-xs text-amber-500 font-black uppercase tracking-wider">(Offline)</span>
              <span v-else-if="isScanLimitReached" class="text-xs text-rose-500/90 font-black uppercase tracking-wider">(Locked)</span>
            </h4>
            <p class="text-secondary text-sm">
              {{ !isOnline ? 'Network Connection Required to Scan. Tap "Manual" instead.' : (isScanLimitReached ? 'Upgrade to scan physical receipts' : 'Snap a photo of your receipt') }}
            </p>
          </div>
          <input 
            type="file" 
            ref="cameraInput" 
            data-testid="camera-file-input"
            accept="image/*" 
            capture="environment" 
            class="hidden" 
            @change="onFileCaptured" 
          />
        </div>

        <!-- Option 2: Upload Receipt Image from Gallery -->
        <div 
          data-testid="capture-gallery-card"
          class="capture-option-card" 
          :class="{ 'locked-option': isScanLimitReached || !isOnline }"
          @click="triggerGallery"
        >
          <i :class="!isOnline ? 'pi pi-wifi text-amber-500/80 capture-icon-sm' : (isScanLimitReached ? 'pi pi-lock text-rose-500/80 capture-icon-sm' : 'pi pi-images capture-icon-sm')" style="font-size: 48px !important;"></i>
          <div>
            <h4 class="font-bold text-lg flex items-center gap-1.5 justify-center xs:justify-start">
              Upload Receipt Image from Gallery
              <span v-if="!isOnline" class="text-xs text-amber-500 font-black uppercase tracking-wider">(Offline)</span>
              <span v-else-if="isScanLimitReached" class="text-xs text-rose-500/90 font-black uppercase tracking-wider">(Locked)</span>
            </h4>
            <p class="text-secondary text-sm">
              {{ !isOnline ? 'Network Connection Required to Scan. Tap "Manual" instead.' : (isScanLimitReached ? 'Upgrade to upload images' : 'Upload an existing photo or screenshot') }}
            </p>
          </div>
          <input 
            type="file" 
            ref="galleryInput" 
            data-testid="gallery-file-input"
            accept="image/*" 
            class="hidden" 
            @change="onFileCaptured" 
          />
        </div>
      </div>



      <div class="text-center mt-4">
        <p class="text-secondary text-xs mb-2 font-semibold uppercase tracking-wider">Or start splitting manually</p>
        <div class="flex gap-2 justify-center flex-wrap">
          <Button 
            v-if="store.usageInfo && store.usageInfo.passType === 'dev_unlimited'"
            label="🥞 Brunch" 
            class="p-button-outlined p-button-sm" 
            @click="loadDemoReceipt(0)" 
          />
          <Button 
            v-if="store.usageInfo && store.usageInfo.passType === 'dev_unlimited'"
            label="🍷 Dinner" 
            class="p-button-outlined p-button-sm" 
            @click="loadDemoReceipt(1)" 
          />
          <Button 
            label="✍ Enter Receipt Items Manually" 
            class="p-button-outlined p-button-sm" 
            @click="startManualEntry" 
          />
        </div>
      </div>

      <!-- Usage Limit / Plan Info Indicator -->
      <div v-if="store.usageInfo" class="text-center mt-5 p-3 rounded-xl border border-dashed border-slate-800 bg-slate-950/20">
        <p v-if="store.usageInfo.passType === 'trip'" class="text-xs text-primary font-extrabold flex justify-center items-center gap-1.5">
          <i class="pi pi-bolt"></i> 14-Day Pass Active <span v-if="store.usageInfo.expirationDate">&nbsp;(Until {{ formatPassDate(store.usageInfo.expirationDate) }})</span><span v-else>&nbsp;(Unlimited Scans)</span>
        </p>
        <p v-else-if="store.usageInfo.passType === 'yearly'" class="text-xs text-emerald-400 font-extrabold flex justify-center items-center gap-1.5">
          <i class="pi pi-star-fill"></i> Yearly Pro Active
        </p>
        <p v-else-if="store.usageInfo.passType === 'dev_unlimited'" class="text-xs text-secondary font-bold italic">
          🛠️ Dev Mode (Bypassed / Unlimited)
        </p>
        <div v-else class="flex flex-col items-center gap-1.5">
          <p class="text-xs text-secondary font-semibold">
            Free scans left this month: 
            <span class="text-primary font-black">{{ store.usageInfo.freeScansRemaining }} / {{ store.usageInfo.freeScansLimit }}</span>
          </p>
          <div class="w-24 bg-slate-800 h-1.5 rounded-full overflow-hidden">
            <div 
              class="bg-primary h-full transition-all duration-300"
              :style="{ width: `${(store.usageInfo.freeScansRemaining / store.usageInfo.freeScansLimit) * 100}%` }"
            ></div>
          </div>
          <button 
            @click="store.showPaywall = true"
            class="mt-1 text-xs bg-primary/20 hover:bg-primary/30 text-primary border border-primary/30 font-bold px-3 py-1 rounded-full transition-all flex items-center gap-1.5 active:scale-95 cursor-pointer"
          >
            <i class="pi pi-sparkles text-[10px]"></i> Upgrade / Get Unlimited
          </button>
        </div>
      </div>

      <!-- Saved Splits History Section -->
      <Transition name="fade" appear>
        <div v-if="savedSplits.length > 0" class="mt-6 flex flex-col gap-2">
          <div class="flex justify-between items-center px-1">
            <label class="text-xs font-semibold text-secondary uppercase tracking-wider">Saved Splits / History</label>
            <Button 
              icon="pi pi-trash" 
              label="Clear" 
              class="p-button-text p-button-sm text-[10px] text-rose-500" 
              :style="{ height: 'auto', padding: '0 !important' }"
              @click="clearHistory"
            />
          </div>
          
          <TransitionGroup 
            name="list" 
            tag="div" 
            class="flex flex-col gap-2 max-h-[220px] overflow-y-auto pr-1"
          >
            <div 
              v-for="split in visibleSplits" 
              :key="split.splitId" 
              data-testid="history-card"
              class="history-card flex items-center"
              @click="loadSavedSplit(split)"
            >
              <div class="shrink-0 mr-3 flex items-center justify-center text-slate-600 dark:text-slate-400" style="width: 32px; height: 32px; font-size: 16px;">
                <i :class="getCategoryIcon(split.category || 'food_drink')"></i>
              </div>
              <div class="flex-1 min-w-0 pr-2">
                <!-- Clear, white Bill Title -->
                <h5 class="font-bold text-base text-white truncate text-left m-0">{{ split.billName || 'Untitled Bill' }}</h5>
                <div class="flex items-center gap-1.5 text-[10px] text-slate-500 mt-0.5 font-semibold">
                  <span>{{ formatDate(split.timestamp) }}</span>
                </div>
              </div>
              
              <div class="flex items-center gap-1.5 shrink-0">
                <span class="font-bold text-primary text-sm font-black">{{ split.currencySymbol || '$' }}{{ split.totalBill.toFixed(2) }}</span>
                <i class="pi pi-chevron-right text-xs text-slate-500"></i>
              </div>
            </div>
          </TransitionGroup>

          <!-- Show More / Less button -->
          <Button 
            v-if="savedSplits.length > 3"
            :label="showAllHistory ? 'Show Less' : `Show More (${savedSplits.length - 3} more)`" 
            :icon="showAllHistory ? 'pi pi-chevron-up' : 'pi pi-chevron-down'"
            class="p-button-text p-button-sm w-full mt-1 text-slate-400 hover:text-slate-200 text-xs font-bold" 
            @click="showAllHistory = !showAllHistory"
          />
        </div>
      </Transition>

      <!-- Version Footer -->
      <div class="app-version" @click="handleVersionTap">
        VERSION: v{{ appVersion }}
      </div>
    </div>

    <!-- Step 2: Edit Items -->
    <div v-else-if="store.step === 'edit'" class="step-view">
      <!-- Bill Title Editor -->
      <div class="flex flex-col gap-1.5 px-1 mb-3">
        <label class="text-xs font-semibold text-secondary uppercase tracking-wider">Bill / Event Title</label>
        <input 
          v-model="store.billName" 
          type="text"
          placeholder="e.g. 2026-06-27 - Pizza Express" 
          class="p-2 border-3 border-black rounded-lg font-bold bg-white text-black shadow-[3px_3px_0px_rgba(0,0,0,1)] text-sm focus:outline-none focus:border-primary" 
          @change="store.saveToLocalStorage()"
          @focus="selectAllText"
        />
      </div>

      <!-- Bill Settings Grid -->
      <div class="grid grid-cols-2 gap-3 px-1 mb-4">
        <!-- Category Selector -->
        <div class="flex flex-col gap-1 text-left">
          <label class="text-[10px] font-extrabold text-secondary uppercase tracking-wider">Category</label>
          <div 
            @click="openCategorySelector"
            class="custom-select-trigger text-xs"
          >
            <span>{{ getCategoryLabel(store.category) }}</span>
            <i class="pi pi-chevron-down text-[10px] text-slate-400"></i>
          </div>
        </div>

        <!-- Currency Selector -->
        <div class="flex flex-col gap-1 text-left">
          <label class="text-[10px] font-extrabold text-secondary uppercase tracking-wider">Currency</label>
          <div 
            @click="openCurrencySelector"
            class="custom-select-trigger text-xs"
          >
            <span>{{ getCurrencyLabel(store.currencySymbol) }}</span>
            <i class="pi pi-chevron-down text-[10px] text-slate-400"></i>
          </div>
        </div>
      </div>

      <div class="bill-card">
        <div class="flex justify-between items-center mb-2">
          <h3 class="font-bold">Review Items</h3>
          <Button 
            icon="pi pi-plus" 
            label="Add Row" 
            class="p-button-text p-button-sm" 
            @click="store.addItem()" 
          />
        </div>

        <!-- Editable Item Rows -->
        <div class="flex flex-col gap-2 max-h-[300px] overflow-y-auto pr-1">
          <div 
            v-for="item in store.items" 
            :key="item.id" 
            data-testid="item-row"
            class="item-row flex gap-2 items-center"
          >
            <InputText 
              v-model="item.name" 
              placeholder="Item name" 
              class="item-name-input p-inputtext-sm" 
              @focus="selectAllText"
            />
            <InputNumber 
              v-model="item.price" 
              mode="decimal" 
              :min="0"
              :minFractionDigits="2" 
              :maxFractionDigits="2" 
              inputMode="decimal"
              placeholder="0.00" 
              class="item-price-input" 
              @focus="selectAllText"
            />
            <Button 
              icon="pi pi-cog" 
              data-testid="item-edit-btn"
              class="p-button-text p-button-secondary p-button-sm shrink-0" 
              :style="{ width: '32px', minWidth: '32px', height: '32px', padding: '0' }"
              @click="openEditItemModal(item.id)" 
            />
            <Button 
              icon="pi pi-trash" 
              class="item-delete-btn" 
              @click="store.removeItem(item.id)" 
            />
          </div>
        </div>

        <hr class="border-t border-slate-200 dark:border-slate-700 my-2" />

        <!-- Tip Input panel (Full Width) -->
        <div class="flex flex-col gap-1 mt-1">
          <div class="flex justify-between items-center">
            <label class="text-xs font-semibold text-secondary">Add Tip?</label>
            <!-- Switch flat vs percentage -->
            <span 
              class="text-[10px] cursor-pointer font-bold" 
              :class="store.tipType === 'percentage' ? 'text-primary' : 'text-secondary'"
              @click="store.toggleTipType()"
            >
              {{ store.tipType === 'percentage' ? '%' : 'Cash' }}
            </span>
          </div>
          <InputNumber 
            v-model="store.tipInput" 
            mode="decimal" 
            :minFractionDigits="store.tipType === 'flat' ? 2 : 0" 
            :maxFractionDigits="store.tipType === 'flat' ? 2 : 0" 
            class="p-inputtext-sm w-full" 
            :inputStyle="{ width: '100%' }"
            @focus="selectAllText"
            @update:modelValue="store.markTipManual()"
          />
        </div>

        <!-- Quick Tip Suggester -->
        <div class="flex gap-1 justify-end items-center mt-1">
          <span class="text-[10px] font-bold text-secondary uppercase mr-1">Quick Tip:</span>
          <Button 
            v-for="pct in [15, 18, 20]" 
            :key="pct"
            :label="`${pct}%`" 
            class="p-button-outlined tip-tag-btn" 
            :class="{ 'p-button-primary': store.tipType === 'percentage' && store.tipInput === pct }"
            @click="store.setQuickTip(pct)" 
          />
          <Button 
            label="0%" 
            class="p-button-outlined tip-tag-btn" 
            :class="{ 'p-button-primary': store.tipInput === 0 }"
            @click="store.clearTip()" 
          />
        </div>

        <!-- Fees & Taxes Subtotal Adjustments List -->
        <div class="flex flex-col gap-1.5 mt-3">
          <div class="flex justify-between items-center px-1">
            <label class="text-xs font-semibold text-secondary uppercase tracking-wider">Fees & Taxes</label>
            <Button 
              icon="pi pi-plus" 
              label="Add Line" 
              class="p-button-text p-button-sm text-[10px]" 
              @click="store.addAdjustment('Service Charge', 0)"
            />
          </div>
          
          <div class="flex flex-col gap-2 max-h-[160px] overflow-y-auto pr-1">
            <div 
              v-for="adj in store.adjustments" 
              :key="adj.id" 
              data-testid="adjustment-row"
              class="item-row adjustment-row"
            >
               <InputText 
                 v-model="adj.name" 
                 placeholder="Fee / Tax / Rounding" 
                 class="item-name-input p-inputtext-sm" 
                 @focus="selectAllText"
               />
               <InputNumber 
                 v-model="adj.value" 
                 mode="decimal" 
                 :minFractionDigits="2" 
                 :maxFractionDigits="2" 
                 inputMode="decimal"
                 placeholder="0.00" 
                 class="item-price-input" 
                 @focus="selectAllText"
               />
               <button
                 type="button"
                 data-testid="adj-included-toggle"
                 class="adj-included-toggle"
                 :class="{ 'is-included': adj.included }"
                 :aria-pressed="Boolean(adj.included)"
                 :title="adj.included ? 'Already included in item prices (tap to add on top)' : 'Added on top of subtotal (tap if already included in prices)'"
                 @click="store.toggleAdjustmentIncluded(adj.id)"
               >
                 {{ adj.included ? 'Incl.' : '+ Add' }}
               </button>
               <Button 
                 icon="pi pi-trash" 
                 class="item-delete-btn" 
                 @click="store.removeAdjustment(adj.id)" 
               />
            </div>
            
            <!-- Empty state if no adjustments are configured -->
            <div v-if="store.adjustments.length === 0" class="text-center py-2 border-2 border-dashed border-slate-700 rounded-lg">
              <span class="text-xs text-secondary italic">No fees or taxes. Tap Add Line to add any.</span>
            </div>
          </div>
        </div>

        <!-- Totals Preview card (Receipt Sticker style) -->
        <div data-testid="receipt-totals-sticker" class="receipt-totals-sticker">
          <div class="flex justify-between">
            <span>SUBTOTAL:</span>
            <span class="font-bold">{{ store.currencySymbol }}{{ itemsSubtotal.toFixed(2) }}</span>
          </div>
          
          <!-- Dynamic Adjustments display list -->
          <div 
            v-for="adj in store.adjustments" 
            :key="adj.id" 
            class="flex justify-between text-xs text-secondary/90"
            :class="{ 'receipt-adj-included': adj.included }"
          >
            <span>{{ (adj.name || '').toUpperCase() }}{{ adj.included ? ' (INCL.)' : '' }}:</span>
            <span>{{ store.currencySymbol }}{{ (Number(adj.value) || 0).toFixed(2) }}</span>
          </div>
          
          <div class="flex justify-between">
            <span>TIP:</span>
            <span class="font-bold">{{ store.currencySymbol }}{{ tipAmount.toFixed(2) }}</span>
          </div>
          <div class="flex justify-between font-bold text-base mt-1">
            <span>TOTAL BILL:</span>
            <span data-testid="bill-total-amount" class="text-primary-pink">{{ store.currencySymbol }}{{ totalBill.toFixed(2) }}</span>
          </div>

          <!-- Expected Receipt Total Reconciliation Banner -->
          <div 
            v-if="hasTotalMismatch && store.expectedTotal !== null" 
            data-testid="total-mismatch-banner"
            class="mt-2.5 p-2 bg-amber-500/10 border border-amber-500/30 rounded-lg flex flex-col gap-1.5 text-[11px] text-amber-200"
          >
            <div class="flex items-center justify-between font-bold">
              <span class="flex items-center gap-1.5">
                <i class="pi pi-exclamation-triangle text-amber-400 text-xs"></i>
                Receipt Total: {{ store.currencySymbol }}{{ store.expectedTotal.toFixed(2) }}
              </span>
              <span class="text-[10px] text-amber-300">Diff: {{ store.currencySymbol }}{{ totalMismatchDiff.toFixed(2) }}</span>
            </div>
            <div class="flex items-center justify-between gap-2">
              <div class="text-[10px] text-slate-300">
                The AI scan may have misread a number. Check item prices, fees/taxes, or rounding lines.
              </div>
              <Button
                :label="reportButtonLabel"
                :icon="reportButtonIcon"
                class="p-button-outlined p-button-sm text-[11px] py-1 px-2 shrink-0"
                :class="store.scanIssueReported ? 'p-button-secondary' : 'text-amber-300 border-amber-500/50'"
                :disabled="store.scanIssueReported"
                @click="openScanIssueReportModal('total_mismatch')"
              />
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Step 3: Participants -->
    <div v-else-if="store.step === 'participants'" class="step-view">
      <div class="bill-card">
        <h3 class="font-bold mb-1">How many people are splitting?</h3>
        <p class="text-secondary text-[11px] mb-3 italic">Select participant count or add custom names below:</p>
        
        <!-- Quick Split buttons -->
        <div class="mb-2 py-2">
          <div class="flex gap-1 flex-wrap">
            <Button 
              v-for="n in [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]" 
              :key="n"
              :label="String(n)" 
              class="quick-add-btn"
              :class="store.participants.length === n ? 'p-button-primary' : 'p-button-outlined p-button-secondary'"
              @click="store.setParticipantCount(n)" 
            />
          </div>
        </div>

        <!-- Added Participants List -->
        <div class="flex flex-col gap-2 mt-2 max-h-[250px] overflow-y-auto">
          <div 
            v-for="(p, pIdx) in store.participants" 
            :key="p.id" 
            data-testid="participant-row"
            class="participant-badge-row"
          >
            <div class="flex items-center gap-3 flex-1 mr-2">
              <div 
                class="avatar-badge cursor-pointer hover:scale-105 transition-transform" 
                title="Quick Pick Name"
                @click="openQuickPicker(p.id)"
              >
                {{ getInitials(p.name || `Person ${pIdx + 1}`) }}
              </div>
              <input 
                v-model="p.name" 
                type="text" 
                class="participant-name-input"
                :placeholder="`Person ${pIdx + 1}`"
                @blur="onParticipantBlur(p, pIdx)"
                @change="onParticipantNameChanged(p.name, pIdx)"
                @focus="selectAllText"
              />
            </div>
            <Button 
              icon="pi pi-times" 
              class="participant-delete-btn" 
              @click="store.removeParticipant(p.id)" 
            />
          </div>
          <p 
            v-if="store.participants.length === 0" 
            class="text-secondary text-sm text-center py-6"
          >
            Add at least one participant to proceed.
          </p>
        </div>

      </div>
    </div>

    <!-- Step 4: Cost Allocation -->
    <div v-else-if="store.step === 'allocate'" class="step-view">
      <!-- Validation warning banner -->
      <div v-if="hasAllocationErrors" data-testid="allocation-error-banner" class="bg-amber-500/10 border-2 border-amber-500 text-amber-500 p-2.5 rounded-lg text-xs font-bold flex items-center gap-2 mb-3">
        <i class="pi pi-exclamation-triangle"></i>
        <span>Some items are not fully allocated. Tap them to assign quantities.</span>
      </div>

      <div class="mb-2 flex justify-between items-center px-1">
        <div class="text-left">
          <h3 class="font-extrabold text-lg">Assign Items</h3>
          <p class="text-secondary text-xs">Tap an item to select who shares it.</p>
        </div>
      </div>

      <!-- Scrollable list of items for allocation -->
      <div class="flex flex-col gap-3 max-h-[350px] overflow-y-auto pr-1">
        <div 
          v-for="item in store.items" 
          :key="item.id" 
          data-testid="alloc-item-card"
          class="alloc-item-card" 
          :class="{ 'bulk-selected': bulkSelectedItems.includes(item.id), 'bulk-mode-item': isBulkMode }"
          @pointerdown="onItemPointerDown($event, item.id)"
          @pointerup="onItemPointerUp"
          @pointermove="onItemPointerMove($event)"
          @pointerleave="onItemPointerLeave"
          @click="onItemClick($event, item.id)"
        >
          <div class="flex items-center gap-3 w-full">
            <i 
              v-if="isBulkMode" 
              class="pi shrink-0 text-xl" 
              :class="bulkSelectedItems.includes(item.id) ? 'pi-check-circle text-primary' : 'pi-circle text-secondary'"
            ></i>
            <div class="flex-1 min-w-0">
              <div class="alloc-item-header">
                <span>{{ item.name }} <span v-if="item.quantity > 1" class="text-xs text-slate-400 font-normal">(x{{ item.quantity }})</span></span>
                <span class="text-primary">{{ store.currencySymbol }}{{ item.price.toFixed(2) }}</span>
              </div>
              
              <div class="alloc-badges mt-1">
                <!-- Case 0: Multi-Quantity Item Allocation Displays -->
                <template v-if="item.quantity > 1 && !item.isSplitEvenly">
                  <div class="flex flex-wrap gap-1.5">
                    <span 
                      v-for="(count, pId) in item.assignedQuantities" 
                      :key="pId"
                      v-show="count > 0"
                      class="avatar-badge"
                      :class="{ 'full-name': showFullNames }"
                    >
                      {{ showFullNames ? (store.participants.find(p => p.id === pId)?.name || '??') : getInitials(store.participants.find(p => p.id === pId)?.name || '??') }} ({{ count }})
                    </span>
                  </div>
                </template>

                <template v-else>
                  <!-- Case 1: Everyone -->
                  <span 
                    v-if="store.participants.length > 0 && item.assignedTo.length === store.participants.length" 
                    class="avatar-badge everyone"
                  >
                    Everyone
                  </span>
                  
                  <!-- Case 2: Everyone minus the excluded (only for 4+ participants and strict majority assigned) -->
                  <template v-else-if="store.participants.length >= 4 && item.assignedTo.length > store.participants.length / 2">
                    <span class="avatar-badge everyone">Everyone</span>
                    <span 
                      v-for="p in store.participants.filter(p => !item.assignedTo.includes(p.id))" 
                      :key="p.id" 
                      class="avatar-badge excluded"
                      :class="{ 'full-name': showFullNames }"
                      :title="`Excluded: ${p.name}`"
                    >
                      -{{ showFullNames ? p.name : getInitials(p.name) }}
                    </span>
                  </template>
                  
                  <!-- Case 3: Minority assigned (<50%) (List assigned participants in cyan) -->
                  <template v-else-if="item.assignedTo.length > 0">
                    <!-- Included (Assigned) Participants -->
                    <span 
                      v-for="pId in item.assignedTo" 
                      :key="pId" 
                      class="avatar-badge"
                      :class="{ 'full-name': showFullNames }"
                      :title="store.participants.find(p => p.id === pId)?.name"
                    >
                      {{ showFullNames ? (store.participants.find(p => p.id === pId)?.name || '??') : getInitials(store.participants.find(p => p.id === pId)?.name || '??') }}
                    </span>
                  </template>
                </template>
              </div>

              <!-- Validation badge -->
              <div v-if="!isItemFullyAllocated(item)" class="text-amber-500 text-[10px] font-black uppercase flex items-center gap-1 mt-1">
                <i class="pi pi-exclamation-circle"></i>
                <span>
                  {{ item.quantity > 1 ? `${getRemainingQuantity(item)} unassigned` : 'unassigned' }}
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- Quick totals visual reference at bottom of allocation -->
      <div v-if="!isBulkMode" class="bill-card mt-2">
        <h4 class="font-bold text-xs uppercase tracking-wider text-secondary">Split Preview</h4>
        <div class="flex flex-col gap-1 text-sm mt-1">
          <div 
            v-for="p in billBreakdown" 
            :key="p.id" 
            class="flex justify-between py-1 border-b border-slate-100 dark:border-slate-800 last:border-b-0"
          >
            <span class="font-medium">{{ p.name }}</span>
            <span class="font-bold text-indigo-500">{{ store.currencySymbol }}{{ p.total.toFixed(2) }}</span>
          </div>
        </div>
      </div>

      <!-- Bulk Action Bar -->
      <div v-else class="bill-card border-2 border-primary mt-2 p-3 bg-pink-500/10">
        <div class="flex justify-between items-center mb-2">
          <span class="text-xs font-black uppercase text-pink-500">
            ⚡ {{ bulkSelectedItems.length }} selected
          </span>
          <div class="flex gap-2">
            <Button 
              label="Select All" 
              class="p-button-text p-button-sm text-[10px]" 
              @click="selectAllItems" 
            />
            <Button 
              label="Cancel" 
              class="p-button-text p-button-danger p-button-sm text-[10px]" 
              @click="exitBulkMode" 
            />
          </div>
        </div>
        
        <div class="flex gap-2">
          <Button 
            label="Assign Selected" 
            icon="pi pi-user-edit" 
            class="flex-1 p-button-sm" 
            @click="openBulkAssignDialog" 
          />
          <Button 
            label="Clear" 
            icon="pi pi-trash" 
            class="p-button-outlined p-button-danger p-button-sm" 
            @click="clearBulkAssignments" 
          />
        </div>
      </div>
    </div>

    <!-- Step 5: Final Breakdown and Share -->
    <div v-else-if="store.step === 'share'" class="step-view">
      <div class="text-center">
        <h2 class="text-2xl font-black text-indigo-500">All Splatted! 💸</h2>
        <p v-if="store.billName" class="text-sm font-bold text-slate-200 mt-0.5">{{ store.billName }}</p>
        <p class="text-secondary text-xs mt-0.5">Tap a person to see their breakdown.</p>
      </div>

      <!-- Compact person cards -->
      <div class="bill-card">
        <div class="flex justify-between items-center border-b border-slate-200 dark:border-slate-700 pb-2 mb-2">
          <h3 class="font-bold">Final Splits</h3>
          <span v-if="store.billName" class="text-secondary font-medium text-xs truncate max-w-[160px]" :title="store.billName">
            {{ store.billName }}
          </span>
        </div>

        <div class="flex justify-between items-center mb-4 border-b border-dashed border-slate-200 dark:border-slate-700 pb-3 text-xs">
          <!-- Category Indicator -->
          <div class="flex items-center gap-2 font-bold text-sm">
            <i :class="getCategoryIcon(store.category)" class="text-base text-slate-300"></i>
            <span class="capitalize text-white font-extrabold">
              {{ store.category.replace('_', ' & ') }}
            </span>
          </div>
        </div>
        
        <div class="flex flex-col gap-5">
          <div 
            v-for="p in billBreakdown" 
            :key="p.id" 
            data-testid="share-participant-card"
            class="person-split-card"
            @click="openPersonDetail(p)"
          >
            <span class="flex items-center gap-2">
              <span class="avatar-badge">{{ getInitials(p.name) }}</span>
              <span class="font-semibold text-sm">{{ p.name }}</span>
            </span>
            <span class="flex items-center gap-2">
              <span class="text-lg font-bold text-primary">{{ store.currencySymbol }}{{ p.total.toFixed(2) }}</span>
              <i class="pi pi-chevron-right text-xs text-secondary"></i>
            </span>
          </div>
        </div>
      </div>

      <!-- View Original Bill Button -->
      <Button 
        v-if="store.receiptImage"
        label="View Original Bill" 
        icon="pi pi-image" 
        class="w-full p-button-outlined p-button-secondary mb-2"
        @click="showOriginalBill = true" 
      />

      <!-- Buttons -->
      <div class="flex gap-2">
        <Button 
          :label="copySuccess ? 'Copied! ✓' : 'Copy'" 
          :icon="copySuccess ? 'pi pi-check' : 'pi pi-copy'" 
          class="flex-1 p-button-lg"
          :class="copySuccess ? 'p-button-success' : 'p-button-outlined'"
          @click="copyToClipboard" 
        />
        <Button 
          label="Share" 
          icon="pi pi-share-alt" 
          class="flex-1 p-button-lg p-button-primary"
          @click="shareToNative" 
        />
      </div>
    </div>

    <!-- Original Bill View Dialog -->
    <Dialog 
      v-model:visible="showOriginalBill" 
      modal 
      header="Original Bill" 
      :style="{ width: '95%', maxWidth: '500px' }"
      :draggable="false"
      class="dark:bg-slate-900"
    >
      <div v-if="store.receiptImage" class="flex flex-col gap-4 items-center">
        <template v-if="store.receiptImage.startsWith('demo_image_uri_')">
          <div class="p-8 bg-slate-100 dark:bg-slate-800 rounded-lg text-center w-full border border-dashed border-slate-300">
            <i class="pi pi-info-circle text-4xl text-slate-400 mb-2"></i>
            <p class="text-sm font-bold text-slate-700 dark:text-slate-300">Demo Bill</p>
            <p class="text-xs text-slate-500 mt-1">No scanned image available for demo templates.</p>
          </div>
        </template>
        <template v-else>
          <div 
            class="bill-viewer-container"
            @pointerdown="onPointerDown"
            @pointermove="onPointerMove"
            @pointerup="onPointerUp"
            @pointercancel="onPointerUp"
          >
            <!-- Image Wrapper for Transforms -->
            <div 
              class="bill-viewer-img-wrapper"
              :style="{ 
                transform: `translate(${panX}px, ${panY}px) scale(${zoomScale})`
              }"
            >
              <img 
                :src="store.receiptImage" 
                alt="Original Scanned Bill" 
              />
            </div>

            <!-- Floating Zoom Controls at Bottom-Center -->
            <div class="bill-viewer-controls">
              <button 
                class="bill-zoom-btn"
                @click.stop="zoomOut" 
              >
                <i class="pi pi-minus"></i>
              </button>
              <span>{{ Math.round(zoomScale * 100) }}%</span>
              <button 
                class="bill-zoom-btn"
                @click.stop="zoomIn" 
              >
                <i class="pi pi-plus"></i>
              </button>
              <button 
                class="bill-zoom-btn"
                @click.stop="resetZoom" 
              >
                <i class="pi pi-refresh"></i>
              </button>
            </div>
          </div>
        </template>
        <Button 
          label="Close" 
          class="p-button-outlined p-button-secondary w-full" 
          @click="showOriginalBill = false" 
        />
      </div>
    </Dialog>


    <!-- Person detail popup -->
    <Dialog 
      v-model:visible="isPersonDetailOpen" 
      modal 
      :header="selectedBreakdownPerson ? `${selectedBreakdownPerson.name}'s Split` : 'Details'" 
      :style="{ width: '90%', maxWidth: '400px' }"
      :draggable="false"
    >
      <template v-if="selectedBreakdownPerson">
        <div class="flex flex-col gap-3">
          <!-- Total highlight -->
          <div class="text-center py-2">
            <span class="text-3xl font-black text-primary">{{ store.currencySymbol }}{{ selectedBreakdownPerson.total.toFixed(2) }}</span>
            <p class="text-xs text-secondary mt-1">Total owed</p>
          </div>

          <!-- Itemized breakdown -->
          <div class="flex flex-col gap-1 border-t border-slate-200 dark:border-slate-700 pt-3">
            <div v-for="item in selectedBreakdownPerson.items" :key="item.name" class="flex justify-between text-sm py-0.5">
              <span>{{ item.name }}</span>
              <span class="font-semibold">{{ store.currencySymbol }}{{ item.sharePrice.toFixed(2) }}</span>
            </div>
            <div class="flex justify-between text-sm text-secondary border-t border-slate-100 dark:border-slate-800 pt-1 mt-1">
              <span>Subtotal</span>
              <span>{{ store.currencySymbol }}{{ selectedBreakdownPerson.subtotal.toFixed(2) }}</span>
            </div>
            <div v-if="selectedBreakdownPerson.tax !== 0" class="flex justify-between text-sm text-secondary">
              <span>Adjustments / Fees</span>
              <span>{{ store.currencySymbol }}{{ selectedBreakdownPerson.tax.toFixed(2) }}</span>
            </div>
            <div v-if="selectedBreakdownPerson.tip > 0" class="flex justify-between text-sm text-secondary">
              <span>Tip</span>
              <span>{{ store.currencySymbol }}{{ selectedBreakdownPerson.tip.toFixed(2) }}</span>
            </div>
            <div v-if="selectedBreakdownPerson.rounding && selectedBreakdownPerson.rounding !== 0" class="flex justify-between text-sm text-secondary">
              <span>Rounding adjustment</span>
              <span>{{ selectedBreakdownPerson.rounding > 0 ? '+' : '-' }}{{ store.currencySymbol }}{{ Math.abs(selectedBreakdownPerson.rounding).toFixed(2) }}</span>
            </div>
          </div>

          <!-- Popup buttons -->
          <div class="flex gap-2 pt-2">
            <Button 
              :label="copySuccess ? 'Copied! ✓' : 'Copy'" 
              :icon="copySuccess ? 'pi pi-check' : 'pi pi-copy'" 
              class="flex-1"
              :class="copySuccess ? 'p-button-success' : 'p-button-outlined'"
              @click="copyPersonToClipboard" 
            />
            <Button 
              label="Share" 
              icon="pi pi-share-alt" 
              class="flex-1 p-button-primary"
              @click="sharePersonToNative" 
            />
          </div>
        </div>
      </template>
    </Dialog>



    <!-- Modal dialogue for assignment selection -->
    <Dialog 
      v-model:visible="isAllocationOpen" 
      modal 
      :header="selectedItem ? `Split: ${selectedItem.name}` : 'Assign Item'" 
      :style="{ width: '90%', maxWidth: '400px' }"
      :draggable="false"
      class="dark:bg-slate-900"
    >
      <div v-if="selectedItem" class="flex flex-col gap-4">
        <!-- Case 1: Multi-Quantity Item -->
        <template v-if="selectedItem.quantity > 1">
          <!-- Split mode switcher -->
          <div class="flex justify-between items-center bg-slate-50 dark:bg-slate-800/60 p-2.5 rounded-lg">
            <span class="text-xs font-bold text-slate-700 dark:text-slate-300">Split Evenly</span>
            <Button 
              data-testid="split-evenly-toggle"
              :icon="selectedItem.isSplitEvenly ? 'pi pi-check-circle' : 'pi pi-circle'" 
              :label="selectedItem.isSplitEvenly ? 'Enabled' : 'Disabled'"
              class="p-button-sm py-1 px-2 text-xs shrink-0"
              :class="selectedItem.isSplitEvenly ? 'p-button-success' : 'p-button-outlined p-button-secondary'"
              @click="toggleSplitEvenly(selectedItem)"
            />
          </div>

          <!-- Split Evenly Mode ON (Checkboxes) -->
          <div v-if="selectedItem.isSplitEvenly" class="flex flex-col gap-3">
            <div class="flex justify-between items-center bg-slate-50 dark:bg-slate-800 p-3 rounded-lg">
              <span class="text-sm font-semibold">Price per share:</span>
              <span class="text-lg font-black text-indigo-500">
                {{ store.currencySymbol }}{{ 
                  (selectedItem.price / (selectedItem.assignedTo.length || store.participants.length)).toFixed(2) 
                }}
              </span>
            </div>

            <p class="text-xs text-secondary">Toggle participants assigned to this item:</p>
            
            <!-- Toggle List -->
            <div class="flex flex-col gap-2 max-h-[220px] overflow-y-auto pr-1">
              <div 
                v-for="p in store.participants" 
                :key="p.id" 
                class="selection-row"
                :class="{ 'selected': selectedItem.assignedTo.includes(p.id) }"
                @click="store.toggleItemAssignment(selectedItem.id, p.id)"
              >
                <div class="flex items-center gap-3">
                  <div class="avatar-badge">{{ getInitials(p.name) }}</div>
                  <span class="text-sm font-bold">{{ p.name }}</span>
                </div>
                <div class="custom-checkbox" :class="{ 'checked': selectedItem.assignedTo.includes(p.id) }">
                  <i class="pi pi-check" v-if="selectedItem.assignedTo.includes(p.id)"></i>
                </div>
              </div>
            </div>

            <div class="flex gap-2 mt-2">
              <Button 
                label="Select Everyone" 
                class="p-button-outlined p-button-sm flex-1" 
                @click="store.assignAllToItem(selectedItem.id)" 
              />
              <Button 
                label="Clear All" 
                class="p-button-outlined p-button-danger p-button-sm flex-1" 
                @click="store.clearAllFromItem(selectedItem.id)" 
              />
            </div>
          </div>

          <!-- Split Evenly Mode OFF (Counters) -->
          <div v-else class="flex flex-col gap-3">
            <div class="flex justify-between items-center bg-slate-50 dark:bg-slate-800 p-3 rounded-lg">
              <div class="flex flex-col text-left">
                <span class="text-[10px] font-semibold text-secondary uppercase">Unit Price</span>
                <span class="text-sm font-bold">{{ store.currencySymbol }}{{ (selectedItem.price / selectedItem.quantity).toFixed(2) }} each</span>
              </div>
              <div class="flex flex-col text-right">
                <span class="text-[10px] font-semibold text-secondary uppercase">Unassigned</span>
                <span class="text-sm font-bold" :class="getRemainingQuantity(selectedItem) > 0 ? 'text-amber-500' : 'text-emerald-500'">
                  {{ getRemainingQuantity(selectedItem) }} / {{ selectedItem.quantity }} left
                </span>
              </div>
            </div>

            <p class="text-xs text-secondary">Allocate item quantities to participants:</p>

            <!-- Counters List -->
            <div class="flex flex-col gap-2 max-h-[220px] overflow-y-auto pr-1">
              <div 
                v-for="p in store.participants" 
                :key="p.id" 
                data-testid="alloc-qty-row"
                class="flex justify-between items-center p-2 rounded-lg border border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900"
              >
                <div class="flex items-center gap-3">
                  <div class="avatar-badge">{{ getInitials(p.name) }}</div>
                  <span class="text-sm font-bold">{{ p.name }}</span>
                </div>
                
                <div class="flex items-center gap-2">
                  <Button 
                    icon="pi pi-minus" 
                    data-testid="alloc-qty-dec"
                    class="p-button-rounded p-button-text p-button-sm" 
                    :disabled="!(selectedItem.assignedQuantities && selectedItem.assignedQuantities[p.id] > 0)"
                    @click="decrementAssignment(selectedItem.id, p.id)" 
                  />
                  <input 
                    type="number" 
                    step="any"
                    min="0"
                    data-testid="alloc-qty-input"
                    :value="(selectedItem.assignedQuantities && selectedItem.assignedQuantities[p.id]) || 0"
                    @input="onAllocationValueInput(selectedItem.id, p.id, $event)"
                    class="w-12 text-center font-bold border-2 border-black rounded bg-white text-black p-0.5 text-xs focus:outline-none focus:border-primary"
                  />
                  <Button 
                    icon="pi pi-plus" 
                    data-testid="alloc-qty-inc"
                    class="p-button-rounded p-button-text p-button-sm" 
                    :disabled="getRemainingQuantity(selectedItem) <= 0"
                    @click="incrementAssignment(selectedItem.id, p.id)" 
                  />
                </div>
              </div>
            </div>

            <div class="flex gap-2 mt-2">
              <Button 
                label="Clear All" 
                class="p-button-outlined p-button-danger p-button-sm w-full" 
                @click="store.clearAllFromItem(selectedItem.id)" 
              />
            </div>
          </div>
        </template>

        <!-- Case 2: Single-Quantity Item (Existing flow) -->
        <template v-else>
          <div class="flex justify-between items-center bg-slate-50 dark:bg-slate-800 p-3 rounded-lg">
            <span class="text-sm font-semibold">Price per share:</span>
            <span class="text-lg font-black text-indigo-500">
              {{ store.currencySymbol }}{{ 
                (selectedItem.price / (selectedItem.assignedTo.length || store.participants.length)).toFixed(2) 
              }}
            </span>
          </div>

          <p class="text-xs text-secondary">Toggle participants assigned to this item:</p>
          
          <!-- Toggle List -->
          <div class="flex flex-col gap-2 max-h-[220px] overflow-y-auto pr-1">
            <div 
              v-for="p in store.participants" 
              :key="p.id" 
              data-testid="alloc-selection-row"
              class="selection-row"
              :class="{ 'selected': selectedItem.assignedTo.includes(p.id) }"
              @click="store.toggleItemAssignment(selectedItem.id, p.id)"
            >
              <div class="flex items-center gap-3">
                <div class="avatar-badge">{{ getInitials(p.name) }}</div>
                <span class="text-sm font-bold">{{ p.name }}</span>
              </div>
              <div class="custom-checkbox" :class="{ 'checked': selectedItem.assignedTo.includes(p.id) }">
                <i class="pi pi-check" v-if="selectedItem.assignedTo.includes(p.id)"></i>
              </div>
            </div>
          </div>

          <div class="flex gap-2 mt-2">
            <Button 
              label="Select Everyone" 
              class="p-button-outlined p-button-sm flex-1" 
              @click="store.assignAllToItem(selectedItem.id)" 
            />
            <Button 
              label="Clear All" 
              class="p-button-outlined p-button-danger p-button-sm flex-1" 
              @click="store.clearAllFromItem(selectedItem.id)" 
            />
          </div>
        </template>

        <Button 
          label="Submit" 
          class="p-button-primary w-full mt-1" 
          @click="isAllocationOpen = false" 
        />
      </div>
    </Dialog>

    <!-- Edit Item Details Modal Dialog -->
    <Dialog 
      v-model:visible="isEditItemOpen" 
      modal 
      header="Edit Item Details" 
      :style="{ width: '90%', maxWidth: '350px' }"
      :draggable="false"
      class="dark:bg-slate-900"
    >
      <div class="flex flex-col gap-4">
        <div class="flex flex-col gap-1">
          <label class="text-xs font-bold text-secondary uppercase">Item Name</label>
          <InputText v-model="editingItemName" data-testid="edit-item-name" class="p-inputtext-sm w-full" />
        </div>
        <div class="flex flex-col gap-1">
          <label class="text-xs font-bold text-secondary uppercase">Total Price</label>
          <InputNumber 
            v-model="editingItemPrice" 
            data-testid="edit-item-price"
            mode="decimal" 
            :min="0"
            :minFractionDigits="2" 
            :maxFractionDigits="2" 
            inputMode="decimal"
            class="w-full p-inputtext-sm" 
          />
        </div>
        <div class="flex flex-col gap-1">
          <label class="text-xs font-bold text-secondary uppercase">Quantity</label>
          <div class="flex items-center justify-between p-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50">
            <Button 
              icon="pi pi-minus" 
              data-testid="edit-item-qty-dec"
              class="p-button-rounded p-button-text p-button-sm" 
              :disabled="editingItemQuantity <= 1"
              @click="editingItemQuantity = Math.max(1, editingItemQuantity - 1)" 
            />
            <span data-testid="edit-item-qty-value" class="text-lg font-black w-12 text-center text-slate-800 dark:text-slate-200">
              {{ editingItemQuantity }}
            </span>
            <Button 
              icon="pi pi-plus" 
              data-testid="edit-item-qty-inc"
              class="p-button-rounded p-button-text p-button-sm" 
              @click="editingItemQuantity = editingItemQuantity + 1" 
            />
          </div>
        </div>
        <div class="flex gap-2 mt-2">
          <Button 
            label="Cancel" 
            class="p-button-outlined p-button-secondary flex-1" 
            @click="isEditItemOpen = false" 
          />
          <Button 
            label="Save" 
            class="p-button-primary flex-1" 
            @click="saveEditItem" 
          />
        </div>
      </div>
    </Dialog>

    <!-- Bulk Assignment Modal Dialog -->
    <Dialog 
      v-model:visible="isBulkAssignOpen" 
      modal 
      header="Bulk Assign Items" 
      :style="{ width: '90%', maxWidth: '400px' }"
      :draggable="false"
      class="dark:bg-slate-900"
    >
      <div class="flex flex-col gap-4">
        <p class="text-xs text-secondary">
          Select participants to assign to the {{ bulkSelectedItems.length }} selected items:
        </p>

        <!-- Toggle List of Participants -->
        <div class="flex flex-col gap-2 max-h-[220px] overflow-y-auto pr-1">
          <div 
            v-for="p in store.participants" 
            :key="p.id" 
            class="selection-row"
            :class="{ 'selected': bulkSelectedParticipants.includes(p.id) }"
            @click="toggleBulkParticipant(p.id)"
          >
            <div class="flex items-center gap-3">
              <div class="avatar-badge">{{ getInitials(p.name) }}</div>
              <span class="text-sm font-bold">{{ p.name }}</span>
            </div>
            <div class="custom-checkbox" :class="{ 'checked': bulkSelectedParticipants.includes(p.id) }">
              <i class="pi pi-check" v-if="bulkSelectedParticipants.includes(p.id)"></i>
            </div>
          </div>
        </div>

        <div class="flex gap-2 mt-2">
          <Button 
            label="Select Everyone" 
            class="p-button-outlined p-button-sm flex-1" 
            @click="bulkSelectEveryone" 
          />
          <Button 
            label="Clear All" 
            class="p-button-outlined p-button-danger p-button-sm flex-1" 
            @click="bulkClearEveryone" 
          />
        </div>

        <!-- Bulk Action Buttons -->
        <div class="flex flex-col gap-2 mt-1">
          <Button 
            label="Set Assignees" 
            class="p-button-primary w-full" 
            :disabled="bulkSelectedParticipants.length === 0"
            @click="applyBulkAssignment" 
          />
        </div>
      </div>
    </Dialog>

    <!-- Quick Select Participant Name Picker Dialogue -->
    <Dialog 
      v-model:visible="isQuickPickerOpen" 
      modal 
      header="Quick Select Name" 
      :style="{ width: '90%', maxWidth: '340px' }"
      :draggable="false"
      class="dark:bg-slate-900"
    >
      <div class="flex flex-col gap-3">
        <p class="text-xs text-secondary mb-1">Select from your saved custom names:</p>
        <div class="flex flex-col gap-2 max-h-[220px] overflow-y-auto pr-1">
          <div 
            v-for="name in savedCustomNames" 
            :key="name"
            class="quick-name-row"
            @click="applyQuickName(name)"
          >
            <span class="font-bold text-sm text-slate-800 dark:text-slate-100">{{ name }}</span>
            <i class="pi pi-plus text-xs text-primary"></i>
          </div>
          <div v-if="savedCustomNames.length === 0" class="text-center py-6 text-xs text-secondary italic border-2 border-dashed border-slate-700 rounded-lg">
            No saved names yet. Type a name to save it automatically!
          </div>
        </div>
      </div>
    </Dialog>

    <!-- Paywall / Premium Upgrade Dialogue -->
    <Dialog 
      v-model:visible="store.showPaywall" 
      modal 
      header="Unlock Splat Pro ⚡" 
      :style="{ width: '92%', maxWidth: '380px' }"
      :draggable="false"
      class="dark:bg-slate-900"
    >
      <div class="flex flex-col gap-3.5">
        <p class="text-xs text-secondary text-center leading-relaxed">
          <template v-if="store.usageInfo && !store.usageInfo.passType && store.usageInfo.freeScansRemaining <= 0">
            You've used all your free scans for this month. Upgrade to continue splitting bills instantly!
          </template>
          <template v-else>
            Upgrade to Splat Pro for unlimited AI receipt scans, custom splits, and all premium features!
          </template>
        </p>

        <!-- Concise Pro Features List -->
        <div class="grid grid-cols-3 gap-1.5 p-2 bg-slate-950/40 border border-slate-800 rounded-xl text-center">
          <div class="flex flex-col items-center gap-0.5">
            <span class="text-xs">⚡</span>
            <span class="text-[10px] font-bold text-slate-200">AI Scanning</span>
          </div>
          <div class="flex flex-col items-center gap-0.5 border-x border-slate-800">
            <span class="text-xs">👥</span>
            <span class="text-[10px] font-bold text-slate-200">Unlimited People</span>
          </div>
          <div class="flex flex-col items-center gap-0.5">
            <span class="text-xs">🎯</span>
            <span class="text-[10px] font-bold text-slate-200">Custom Splits</span>
          </div>
        </div>

        <!-- Pricing Cards -->
        <div class="flex flex-col gap-2.5 mt-1">
          <!-- Option 1: Yearly Subscription (Recommended) -->
          <div 
            class="relative p-3.5 rounded-xl border-2 cursor-pointer transition-all duration-200 flex items-center justify-between gap-3"
            :class="selectedPaywallOption === 'yearly' ? 'border-primary bg-primary/10 shadow-lg shadow-primary/10' : 'border-slate-800 bg-slate-900/60 hover:border-slate-700'"
            @click="selectedPaywallOption = 'yearly'"
          >
            <!-- Badge -->
            <div class="absolute -top-2.5 right-3 bg-emerald-500 text-slate-950 font-black text-[9px] px-2 py-0.5 rounded-full uppercase tracking-wider shadow-sm">
              SAVE 60% • BEST VALUE
            </div>

            <!-- Radio circle icon -->
            <i 
              class="pi text-lg shrink-0"
              :class="selectedPaywallOption === 'yearly' ? 'pi-check-circle text-primary font-bold' : 'pi-circle text-slate-600'"
            ></i>

            <!-- Plan details -->
            <div class="flex-1 min-w-0">
              <div class="flex items-center gap-1.5">
                <span class="font-extrabold text-sm text-slate-100">Yearly Pro Pass</span>
              </div>
              <p class="text-[10px] text-secondary mt-0.5">
                Full 1 year access • auto-renews yearly
              </p>
            </div>

            <!-- Price -->
            <div class="flex flex-col items-end shrink-0">
              <span class="font-black text-primary text-base">{{ yearlyPriceLabel }}</span>
              <span class="text-[9px] font-semibold text-secondary">/ year</span>
            </div>
          </div>
          <p v-if="selectedPaywallOption === 'yearly'" class="text-[9px] text-slate-500 leading-snug px-1">
            Yearly Pro Pass is an auto-renewing subscription. Payment is charged to your {{ paymentProviderLabel }} account at confirmation of purchase. It renews automatically for the same price each year unless cancelled at least 24 hours before the end of the current period. Manage or cancel anytime in your store account settings.
          </p>

          <!-- Option 2: 14-Day Trip Pass -->
          <div 
            class="relative p-3.5 rounded-xl border-2 cursor-pointer transition-all duration-200 flex items-center justify-between gap-3"
            :class="selectedPaywallOption === 'trip' ? 'border-primary bg-primary/10 shadow-lg shadow-primary/10' : 'border-slate-800 bg-slate-900/60 hover:border-slate-700'"
            @click="selectedPaywallOption = 'trip'"
          >
            <!-- Radio circle icon -->
            <i 
              class="pi text-lg shrink-0"
              :class="selectedPaywallOption === 'trip' ? 'pi-check-circle text-primary font-bold' : 'pi-circle text-slate-600'"
            ></i>

            <!-- Plan details -->
            <div class="flex-1 min-w-0">
              <div class="flex items-center gap-1.5">
                <span class="font-extrabold text-sm text-slate-100">14-Day Trip Pass</span>
              </div>
              <p class="text-[10px] text-secondary mt-0.5">
                One-time payment • No subscription
              </p>
            </div>

            <!-- Price -->
            <div class="flex flex-col items-end shrink-0">
              <span class="font-black text-primary text-base">{{ tripPriceLabel }}</span>
              <span class="text-[9px] font-semibold text-secondary">14 days</span>
            </div>
          </div>
        </div>

        <!-- Call to Action button -->
        <Button 
          :label="isPurchasing ? 'Processing...' : (selectedPaywallOption === 'yearly' ? `Unlock Yearly Pro — ${yearlyPriceLabel}` : `Get 14-Day Pass — ${tripPriceLabel}`)" 
          icon="pi pi-bolt" 
          class="w-full p-button-lg mt-1 font-extrabold" 
          :loading="isPurchasing"
          @click="handlePaywallPurchase" 
        />

        <!-- Restore Purchases button for App Store compliance -->
        <Button 
          v-if="Capacitor.isNativePlatform()"
          label="Restore Purchases" 
          icon="pi pi-refresh" 
          class="w-full p-button-outlined p-button-secondary p-button-sm" 
          :loading="isPurchasing"
          @click="handleRestorePurchases" 
        />

        <p class="text-[10px] text-slate-500 text-center leading-normal">
          By upgrading, you agree to our 
          <a 
            :href="termsUrl" 
            target="_blank" 
            rel="noopener noreferrer" 
            class="underline text-slate-400 hover:text-slate-200"
            @click.prevent="openExternalUrl(termsUrl)"
          >Terms of Use</a>
          and
          <a 
            :href="privacyUrl" 
            target="_blank" 
            rel="noopener noreferrer" 
            class="underline text-slate-400 hover:text-slate-200"
            @click.prevent="openExternalUrl(privacyUrl)"
          >Privacy Policy</a>.
          <template v-if="Capacitor.getPlatform() === 'ios'">
            Apple's Standard EULA also applies:
            <a
              :href="appleEulaUrl"
              target="_blank"
              rel="noopener noreferrer"
              class="underline text-slate-400 hover:text-slate-200"
              @click.prevent="openExternalUrl(appleEulaUrl)"
            >Apple Standard EULA</a>.
          </template>
          Secure payment processed by {{ paymentProviderLabel }}.
        </p>
      </div>
    </Dialog>

    <!-- Developer Menu Dialog -->
    <Dialog 
      v-if="isDevMenuEnabled"
      v-model:visible="isDevMenuOpen" 
      modal 
      header="🛠️ Developer Options" 
      :style="{ width: '90%', maxWidth: '360px' }"
      :draggable="false"
      class="dark:bg-slate-900"
    >
      <div class="flex flex-col gap-4">
        <div>
          <label class="text-[10px] font-semibold text-secondary uppercase tracking-wider">Device ID</label>
          <div class="bg-slate-950 p-2 rounded-lg text-slate-300 font-mono text-[9px] break-all select-all border border-slate-800">
            {{ localDeviceId }}
          </div>
        </div>

        <div class="flex flex-col gap-3">
          <!-- Force Show UI option -->
          <Button 
            label="Force Show Paywall" 
            icon="pi pi-exclamation-circle" 
            class="p-button-outlined p-button-sm w-full" 
            @click="store.showPaywall = true; isDevMenuOpen = false" 
          />

          <Button 
            v-if="!Capacitor.isNativePlatform()"
            label="Lock Web (Preview Landing Page)" 
            icon="pi pi-lock" 
            class="p-button-outlined p-button-danger p-button-sm w-full" 
            @click="lockWebAccess(); isDevMenuOpen = false" 
          />

          <!-- Client-Side Simulation Mode -->
          <div class="flex flex-col gap-1.5 border-t border-slate-800 pt-3">
            <label class="text-[10px] font-semibold text-secondary uppercase tracking-wider">Simulate Scan Limits</label>
            <div class="grid grid-cols-3 gap-1.5">
              <Button 
                :label="`${store.usageInfo?.freeScansLimit || 12} Left`" 
                class="p-button-outlined p-button-sm text-xs py-1 px-0" 
                :class="{ 'p-button-primary': store.simulatedUsage && store.simulatedUsage.freeScansRemaining === (store.usageInfo?.freeScansLimit || 12) && !store.simulatedUsage.passType }"
                @click="store.setSimulatedUsage(null, 0); isDevMenuOpen = false" 
              />
              <Button 
                label="1 Left" 
                class="p-button-outlined p-button-sm text-xs py-1 px-0" 
                :class="{ 'p-button-primary': store.simulatedUsage && store.simulatedUsage.freeScansRemaining === 1 && !store.simulatedUsage.passType }"
                @click="store.setSimulatedUsage(null, (store.usageInfo?.freeScansLimit || 12) - 1); isDevMenuOpen = false" 
              />
              <Button 
                label="0 Left" 
                class="p-button-outlined p-button-sm text-xs py-1 px-0" 
                :class="{ 'p-button-primary': store.simulatedUsage && store.simulatedUsage.freeScansRemaining === 0 && !store.simulatedUsage.passType }"
                @click="store.setSimulatedUsage(null, store.usageInfo?.freeScansLimit || 12); isDevMenuOpen = false" 
              />
            </div>
          </div>

          <!-- Purchase Pass Simulation -->
          <div class="flex flex-col gap-2 border-t border-slate-800 pt-3">
            <label class="text-[10px] font-semibold text-secondary uppercase tracking-wider">Simulate Purchases</label>
            <Button 
              label="Simulate 14-Day Pass" 
              icon="pi pi-bolt" 
              class="p-button-outlined p-button-success p-button-sm w-full" 
              :class="{ 'p-button-primary': store.simulatedUsage && store.simulatedUsage.passType === 'trip' }"
              :loading="isPerformingDevAction"
              @click="handleDevAction('trip')" 
            />
            <Button 
              label="Simulate Yearly Subscription" 
              icon="pi pi-star" 
              class="p-button-outlined p-button-success p-button-sm w-full" 
              :class="{ 'p-button-primary': store.simulatedUsage && store.simulatedUsage.passType === 'yearly' }"
              :loading="isPerformingDevAction"
              @click="handleDevAction('yearly')" 
            />
          </div>

          <!-- Reset / Remove Mode -->
          <div class="flex flex-col gap-2 border-t border-slate-800 pt-3">
            <Button 
              label="Reset Usage & Remove Passes" 
              icon="pi pi-trash" 
              class="p-button-outlined p-button-danger p-button-sm w-full" 
              :loading="isPerformingDevAction"
              @click="handleDevAction('reset')" 
            />
            <Button 
              v-if="store.simulatedUsage"
              label="Exit Simulation (Dev Mode)" 
              icon="pi pi-refresh" 
              class="p-button-text p-button-sm w-full text-slate-400 hover:text-slate-100" 
              @click="store.clearSimulatedUsage(); isDevMenuOpen = false" 
            />
          </div>
        </div>
      </div>
    </Dialog>

    <!-- Saved Split History Detail Dialog -->
    <Dialog 
      v-model:visible="isHistoryDetailOpen" 
      modal 
      :header="selectedHistorySplit?.billName || 'Saved Split Details'" 
      :style="{ width: '95%', maxWidth: '420px' }"
      :closable="true"
      class="neobrutalist-dialog"
    >
      <div v-if="selectedHistorySplit" class="flex flex-col gap-4 text-left">
        <!-- Overview -->
        <div class="border-b border-slate-800 pb-3 flex justify-between items-end">
          <div>
            <div class="text-[9px] text-secondary font-extrabold uppercase tracking-wider">Total Bill</div>
            <div class="text-xl font-black text-primary leading-tight mt-0.5">
              {{ selectedHistorySplit.currencySymbol || '$' }}{{ selectedHistorySplit.totalBill.toFixed(2) }}
            </div>
          </div>
          <div class="text-right">
            <div class="text-[9px] text-slate-500 font-semibold">
              📅 {{ formatDate(selectedHistorySplit.timestamp) }}
            </div>
          </div>
        </div>

        <!-- Items Breakdown -->
        <div class="flex flex-col gap-1">
          <label class="text-[9px] font-bold text-secondary uppercase tracking-wider">Receipt Items</label>
          <div class="max-h-[110px] overflow-y-auto pr-1 flex flex-col gap-1 border-2 border-slate-800 rounded-xl p-2 bg-slate-950/30">
            <div 
              v-for="item in selectedHistorySplit.items" 
              :key="item.id"
              class="flex justify-between items-center text-xs py-0.5"
            >
              <span class="text-white truncate max-w-[75%] font-bold">
                <span v-if="item.quantity > 1" class="font-black text-primary mr-1">{{ item.quantity }}x</span>
                {{ item.name }}
              </span>
              <span class="font-bold text-white">
                {{ selectedHistorySplit.currencySymbol || '$' }}{{ item.price.toFixed(2) }}
              </span>
            </div>
          </div>
        </div>

        <!-- Participant Totals -->
        <div class="flex flex-col gap-1">
          <label class="text-[9px] font-bold text-secondary uppercase tracking-wider">Participant Shares</label>
          <div class="max-h-[150px] overflow-y-auto pr-1 flex flex-col gap-2">
            <div 
              v-for="p in historyDetailBreakdown" 
              :key="p.id"
              class="flex flex-col gap-1 border-2 border-slate-800 rounded-xl p-2.5 bg-slate-900/30"
            >
              <div class="flex justify-between items-center text-xs font-bold">
                <span class="text-white font-extrabold">{{ p.name }}</span>
                <span class="text-primary font-black">{{ selectedHistorySplit.currencySymbol || '$' }}{{ p.total.toFixed(2) }}</span>
              </div>
              <!-- Mini items list for each participant -->
              <div class="flex flex-wrap gap-1 mt-1">
                <span 
                  v-for="itm in p.items" 
                  :key="itm.name"
                  class="text-[9px] text-white bg-slate-950/80 border border-slate-700 px-1.5 py-0.5 rounded-lg font-bold"
                >
                  {{ itm.name }}
                </span>
              </div>
            </div>
          </div>
        </div>

        <!-- Action Buttons -->
        <div class="flex flex-col gap-2 border-t border-slate-800 pt-3">
          <div class="flex gap-2">
            <Button 
              label="Edit Split" 
              icon="pi pi-pencil" 
              class="p-button-outlined p-button-secondary p-button-sm flex-1 font-bold" 
              @click="confirmRestoreSplit('edit')"
            />
            <Button 
              label="Share Summary" 
              icon="pi pi-share-alt" 
              class="p-button-primary p-button-sm flex-1 font-bold" 
              @click="confirmRestoreSplit('share')"
            />
          </div>
        </div>
      </div>
    </Dialog>

  </main>

  <!-- Stepper Navigation bar -->
  <nav class="app-nav" v-if="!store.isParsing && store.step !== 'capture'">
    <!-- Left: Back Button -->
    <Button 
      label="Back" 
      icon="pi pi-chevron-left" 
      class="p-button-text p-button-sm text-secondary min-w-[70px]" 
      @click="goBack" 
    />

    <!-- Center: Reset Button -->
    <Button 
      v-if="store.step !== 'share'" 
      label="Reset" 
      icon="pi pi-refresh" 
      class="p-button-text p-button-sm text-rose-500/80 hover:text-rose-500" 
      @click="handleReset" 
    />
    <div v-else></div> <!-- spacer -->

    <!-- Right: Next Button -->
    <Button 
      v-if="store.step !== 'share'" 
      :label="store.step === 'edit' ? 'Add Participants' : (store.step === 'participants' ? 'Assign Items' : 'Calculate Split')" 
      :icon="store.step === 'allocate' ? 'pi pi-check' : 'pi pi-chevron-right'" 
      iconPos="right" 
      class="p-button-sm min-w-[120px] font-bold" 
      :disabled="!canGoNext" 
      @click="goNext" 
    />
    <Button 
      v-else
      label="Start New Split" 
      icon="pi pi-refresh" 
      class="p-button-sm p-button-primary min-w-[140px]" 
      @click="store.reset()" 
    />
  </nav>

  <!-- Custom Touch Selector Sheet Dialog -->
  <Dialog 
    v-model:visible="isSelectorOpen" 
    modal 
    :header="selectorTitle" 
    :style="{ width: '90%', maxWidth: '380px' }"
    :closable="true"
    class="neobrutalist-dialog"
  >
    <div class="flex flex-col gap-2.5 py-1 max-h-[300px] overflow-y-auto pr-1">
      <div 
        v-for="opt in selectorOptions" 
        :key="String(opt.value)"
        @click="selectOption(opt.value)"
        class="selection-row w-full font-bold active:translate-x-[2px] active:translate-y-[2px]"
      >
        <div class="flex items-center gap-3">
          <span v-if="opt.icon" class="text-lg leading-none">{{ opt.icon }}</span>
          <span class="text-sm font-extrabold">{{ opt.label }}</span>
        </div>
      </div>
    </div>
  </Dialog>

  <!-- Custom Currency Dialog -->
  <Dialog 
    v-model:visible="isCustomCurrencyOpen" 
    modal 
    header="Custom Currency Symbol" 
    :style="{ width: '90%', maxWidth: '340px' }"
    :draggable="false"
    class="dark:bg-slate-900"
  >
    <div class="flex flex-col gap-3">
      <p class="text-xs text-secondary">Type any currency symbol or code (e.g. CAD, ₹, CHF, R$, ₫, AED):</p>
      
      <InputText 
        v-model="customCurrencyInput" 
        placeholder="e.g. CAD, CHF, ₹, R$" 
        class="w-full text-base font-bold" 
        maxlength="8"
        @keyup.enter="applyCustomCurrency"
      />

      <!-- Quick suggestion chips -->
      <div class="flex flex-wrap gap-1.5 mt-1">
        <button 
          v-for="chip in ['CLP$', 'COP$', 'PEN', 'EGP', 'ILS', 'HUF', 'Ksh', '₡', 'RSD', 'GHS']" 
          :key="chip"
          type="button"
          class="text-[11px] font-semibold px-2 py-1 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-md border border-slate-700 transition-colors"
          @click="customCurrencyInput = chip"
        >
          {{ chip }}
        </button>
      </div>

      <div class="flex gap-2 mt-2">
        <Button 
          label="Cancel" 
          class="p-button-outlined p-button-secondary flex-1 p-button-sm" 
          @click="isCustomCurrencyOpen = false" 
        />
        <Button 
          label="Set Currency" 
          class="p-button-primary flex-1 p-button-sm font-bold" 
          :disabled="!customCurrencyInput.trim()"
          @click="applyCustomCurrency"
        />
      </div>
    </div>
  </Dialog>

  <!-- Admin Passcode Unlock Dialog -->
  <Dialog 
    v-model:visible="isAdminPasscodeOpen" 
    modal 
    header="🔒 Admin Access Passcode" 
    :style="{ width: '90%', maxWidth: '340px' }"
    :draggable="false"
    class="neobrutalist-dialog"
  >
    <div class="flex flex-col gap-3 py-1">
      <p class="text-xs text-secondary">Enter admin passcode to access full web app:</p>
      
      <InputText 
        v-model="adminPasscodeInput" 
        type="password"
        placeholder="Enter passcode" 
        class="w-full text-base font-bold" 
        :class="{ 'p-invalid': !!adminPasscodeError }"
        @keyup.enter="submitAdminPasscode"
      />

      <p v-if="adminPasscodeError" class="text-xs text-rose-400 font-semibold">{{ adminPasscodeError }}</p>

      <div class="flex gap-2 mt-2">
        <Button 
          label="Cancel" 
          class="p-button-outlined p-button-secondary flex-1 p-button-sm" 
          @click="isAdminPasscodeOpen = false" 
        />
        <Button 
          label="Unlock" 
          class="p-button-primary flex-1 p-button-sm font-bold" 
          :disabled="!adminPasscodeInput.trim()"
          @click="submitAdminPasscode" 
        />
      </div>
    </div>
  </Dialog>

  <!-- Scan Issue Report Dialog -->
  <Dialog
    v-model:visible="isReportModalOpen"
    modal
    header="Report Scan Issue"
    :style="{ width: '90%', maxWidth: '380px' }"
    :draggable="false"
    class="dark:bg-slate-900"
  >
    <div class="flex flex-col gap-3">
      <p class="text-xs text-secondary leading-relaxed">
        Send diagnostic details to help improve Bill scanning. Participant names and Allocations are never sent.
      </p>

      <!-- Hidden honeypot field -->
      <input
        v-model="reportWebsite"
        type="text"
        name="website"
        autocomplete="off"
        tabindex="-1"
        aria-hidden="true"
        style="position: absolute; left: -9999px; width: 1px; height: 1px; opacity: 0; pointer-events: none;"
      />

      <!-- Optional Note -->
      <div class="flex flex-col gap-1">
        <div class="flex justify-between items-center">
          <label for="scan-issue-note" class="text-xs font-bold text-secondary uppercase tracking-wider">Note (Optional)</label>
          <span class="text-[10px] text-secondary font-semibold">{{ reportNote.length }}/500</span>
        </div>
        <textarea
          id="scan-issue-note"
          v-model="reportNote"
          rows="3"
          maxlength="500"
          placeholder="Optional: what was misread? (e.g. missed an Item or Adjustment)"
          class="w-full p-2.5 text-xs rounded-lg border-2 border-slate-700 bg-slate-950/70 text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-primary resize-none"
          :disabled="isSubmittingReport"
        ></textarea>
      </div>

      <!-- Opt-in Bill Photo Checkbox (unchecked by default) -->
      <label
        v-if="hasReportableBillPhoto"
        class="flex items-start gap-2.5 p-2.5 rounded-lg border border-slate-800 bg-slate-950/40 cursor-pointer"
      >
        <input
          v-model="reportIncludePhoto"
          type="checkbox"
          class="mt-0.5 shrink-0 accent-pink-500"
          :disabled="isSubmittingReport"
        />
        <span class="text-xs text-slate-200 leading-snug">
          Attach scanned Bill photo to help fix this issue (used only for debugging and deleted once resolved)
        </span>
      </label>

      <!-- Inline non-blocking error alert -->
      <div
        v-if="reportError"
        role="alert"
        class="p-2.5 rounded-lg bg-rose-500/15 border border-rose-500/40 text-xs text-rose-300 font-semibold"
      >
        {{ reportError }}
      </div>

      <div class="flex gap-2 mt-1">
        <Button
          label="Cancel"
          class="p-button-outlined p-button-secondary flex-1 p-button-sm"
          :disabled="isSubmittingReport"
          @click="isReportModalOpen = false"
        />
        <Button
          :label="isSubmittingReport ? 'Sending...' : 'Send Report'"
          icon="pi pi-send"
          class="p-button-primary flex-1 p-button-sm font-bold"
          :loading="isSubmittingReport"
          :disabled="isSubmittingReport || store.scanIssueReported"
          @click="handleSubmitScanIssueReport"
        />
      </div>
    </div>
  </Dialog>

    <!-- In-app notice / confirm dialog -->
    <Dialog
      :visible="appNotice !== null"
      modal
      :header="appNotice?.title || 'Splat'"
      :style="{ width: '88%', maxWidth: '340px' }"
      :draggable="false"
      class="dark:bg-slate-900"
      @update:visible="(visible: boolean) => { if (!visible) handleNoticeDecision(false) }"
    >
      <p class="text-sm text-slate-200 leading-relaxed">{{ appNotice?.message }}</p>
      <div class="flex gap-2 mt-4">
        <Button
          v-if="appNotice?.cancelText"
          :label="appNotice?.cancelText"
          class="p-button-outlined p-button-secondary flex-1 p-button-sm"
          @click="handleNoticeDecision(false)"
        />
        <Button
          :label="appNotice?.confirmText || 'OK'"
          class="p-button-primary flex-1 p-button-sm font-bold"
          @click="handleNoticeDecision(true)"
        />
      </div>
    </Dialog>
  </div>
</template>
