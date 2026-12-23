import { Capacitor } from '@capacitor/core';
import { Preferences } from '@capacitor/preferences';
import { CapacitorUpdater } from '@capgo/capacitor-updater';
import { Purchases, LOG_LEVEL, PRODUCT_CATEGORY } from '@revenuecat/purchases-capacitor';
import { API_BASE_URL } from '../config';

const setNativeItem = async (key: string, value: string): Promise<void> => {
  try {
    if (Capacitor.isNativePlatform()) {
      await Preferences.set({ key, value });
    } else {
      localStorage.setItem(key, value);
    }
  } catch (err) {
    console.warn('Failed to save to Preferences', err);
  }
};

export interface UsageInfo {
  passType: 'trip' | 'yearly' | null;
  freeScansUsed: number;
  freeScansLimit: number;
  freeScansRemaining: number;
  expirationDate?: string | null;
}

export const DEFAULT_FREE_SCANS_LIMIT =
  (typeof import.meta !== 'undefined' && import.meta.env && import.meta.env.VITE_FREE_SCANS_LIMIT)
    ? parseInt(import.meta.env.VITE_FREE_SCANS_LIMIT, 10)
    : 3;

export interface StorePrices {
  trip?: string;
  yearly?: string;
}

const PRODUCT_IDS: Record<'trip' | 'yearly', string> = {
  trip: 'splat_14day_trip',
  yearly: 'splat_yearly_pro',
};

function isUsablePublicKey(key: string | undefined): key is string {
  return !!key && !key.startsWith('rc_') && !key.startsWith('sk_');
}

export function createDefaultUsage(): UsageInfo {
  return {
    passType: null,
    freeScansUsed: 0,
    freeScansLimit: DEFAULT_FREE_SCANS_LIMIT,
    freeScansRemaining: DEFAULT_FREE_SCANS_LIMIT
  };
}

export const getDeviceId = async (): Promise<string> => {
  try {
    if (Capacitor.isNativePlatform()) {
      const res = await CapacitorUpdater.getDeviceId();
      if (res && res.deviceId) {
        return res.deviceId;
      }
    }
  } catch (err) {
    console.warn('Failed to get Capacitor Device ID', err);
  }
  
  // Fallback to localStorage uuid for local web development
  let devId = localStorage.getItem('splat_dev_device_id');
  if (!devId) {
    devId = `web_${Date.now()}_${Math.random().toString(36).substring(2, 11)}`;
    localStorage.setItem('splat_dev_device_id', devId);
  }
  return devId;
};

export class BillingManager {
  private static instance: BillingManager;
  private initialized = false;
  private simulatedUsage: UsageInfo | null = null;
  private fetchUsageCount = 0;

  private constructor() {}

  public static getInstance(): BillingManager {
    if (!BillingManager.instance) {
      BillingManager.instance = new BillingManager();
    }
    return BillingManager.instance;
  }

  public async initialize(): Promise<void> {
    if (this.initialized) return;

    if (Capacitor.isNativePlatform()) {
      const iosKey = import.meta.env.VITE_REVENUECAT_IOS_API_KEY;
      const androidKey = import.meta.env.VITE_REVENUECAT_ANDROID_API_KEY;
      const apiKey = Capacitor.getPlatform() === 'ios' ? iosKey : androidKey;
      if (!isUsablePublicKey(apiKey)) {
        throw new Error('RevenueCat public SDK key is not configured for this platform.');
      }

      try {
        const deviceId = await getDeviceId();
        await Purchases.setLogLevel({ level: import.meta.env.DEV ? LOG_LEVEL.DEBUG : LOG_LEVEL.WARN });
        await Purchases.configure({
          apiKey,
          appUserID: deviceId
        });
        this.initialized = true;

        // Keep the existing appUserID and store association. Startup verifies the
        // server-side record only — restorePurchases() is reserved for the explicit
        // Restore Purchases button because it can prompt for store sign-in on iOS.
        try {
          await this.syncPurchase();
        } catch {
          console.warn('Purchase verification unavailable on startup; retry Restore purchases.');
        }
      } catch (err) {
        console.warn('RevenueCat initialization failed:', err);
        throw err;
      }
    } else {
      this.initialized = true;
    }
  }

  public async fetchStatus(currentUsage?: UsageInfo): Promise<UsageInfo> {
    const count = ++this.fetchUsageCount;
    try {
      const deviceId = await getDeviceId();
      const apiBase = Capacitor.isNativePlatform() ? API_BASE_URL : '';
      const response = await fetch(`${apiBase}/api/usage?deviceId=${encodeURIComponent(deviceId)}`);
      if (!response.ok) throw new Error('Billing status unavailable');
      const usage: UsageInfo = await response.json();
      if (count !== this.fetchUsageCount) return currentUsage || createDefaultUsage();
      return usage;
    } catch {
      // Cached UI status never authorizes OCR; the server still verifies every scan.
      const usage = currentUsage || createDefaultUsage();
      if (usage.passType && (!usage.expirationDate || !(Date.parse(usage.expirationDate) > Date.now()))) {
        return { ...usage, passType: null, expirationDate: null };
      }
      return usage;
    }
  }

  public isAlreadyOwnedError(err: any): boolean {
    if (!err) return false;
    const msg = String(err.message || err.underlyingErrorMessage || err).toLowerCase();
    const code = err.code || err.readableErrorCode;
    return (
      code === 6 ||
      code === 'PRODUCT_ALREADY_PURCHASED' ||
      code === 'ITEM_ALREADY_OWNED' ||
      msg.includes('already owned') ||
      msg.includes('already_purchased') ||
      msg.includes('already purchased')
    );
  }

  public isUserCancelledError(err: any): boolean {
    if (!err) return false;
    const code = err.code ?? err.readableErrorCode;
    const msg = String(err.message || err.underlyingErrorMessage || err).toLowerCase();
    return err.userCancelled === true ||
      code === 1 || code === '1' ||
      code === 'PURCHASE_CANCELLED_ERROR' || code === 'USER_CANCELLED' ||
      msg.includes('cancel');
  }

  public async getStorePrices(): Promise<StorePrices> {
    const prices: StorePrices = {};
    if (!Capacitor.isNativePlatform()) return prices;
    try {
      const offerings = await Purchases.getOfferings();
      const packages = offerings?.current?.availablePackages ?? [];
      for (const pkg of packages) {
        const productId = pkg?.product?.identifier;
        const priceString = pkg?.product?.priceString;
        if (!priceString) continue;
        if (productId === PRODUCT_IDS.trip) prices.trip = priceString;
        if (productId === PRODUCT_IDS.yearly) prices.yearly = priceString;
      }
    } catch (err) {
      console.warn('Failed to load store offerings for pricing:', err);
    }
    const missing = (['trip', 'yearly'] as const).filter(key => !prices[key]);
    for (const key of missing) {
      try {
        const type = key === 'trip' ? PRODUCT_CATEGORY.NON_SUBSCRIPTION : PRODUCT_CATEGORY.SUBSCRIPTION;
        const { products } = await Purchases.getProducts({ productIdentifiers: [PRODUCT_IDS[key]], type });
        const priceString = products?.[0]?.priceString;
        if (priceString) prices[key] = priceString;
      } catch (err) {
        console.warn(`Failed to load store product price for ${key}:`, err);
      }
    }
    return prices;
  }

  public async purchase(option: 'trip' | 'yearly'): Promise<void> {
    const isNative = Capacitor.isNativePlatform();
    
    if (isNative) {
      const productId = PRODUCT_IDS[option];
      let purchased = false;
      
      try {
        const offerings = await Purchases.getOfferings();
        if (offerings.current !== null && offerings.current.availablePackages.length > 0) {
          const pkg = offerings.current.availablePackages.find(
            p => p?.product?.identifier === productId || p.identifier === option
          );
          if (pkg) {
            await Purchases.purchasePackage({ aPackage: pkg });
            purchased = true;
          }
        }
      } catch (err: any) {
        if (this.isUserCancelledError(err)) throw err;
        console.warn('Failed to purchase package via offerings, trying direct product purchase:', err);
        if (this.isAlreadyOwnedError(err)) {
          console.log('Item already owned via offerings, activating pass...');
          purchased = true;
        }
      }
      
      if (!purchased) {
        try {
          const type = option === 'trip' 
            ? PRODUCT_CATEGORY.NON_SUBSCRIPTION 
            : PRODUCT_CATEGORY.SUBSCRIPTION;
            
          const { products } = await Purchases.getProducts({ 
            productIdentifiers: [productId],
            type
          });
          if (products && products.length > 0) {
            await Purchases.purchaseStoreProduct({ product: products[0] });
          } else {
            throw new Error(`Product not found: ${productId}`);
          }
        } catch (err: any) {
          if (this.isUserCancelledError(err)) throw err;
          if (this.isAlreadyOwnedError(err)) {
            console.log('Item already owned on store, activating pass...');
            purchased = true;
          } else {
            throw err;
          }
        }
      }

      this.clearSimulatedUsage();
      const usage = await this.syncPurchase();
      if (!usage.passType) throw new Error('Purchase verification is pending or the pass has expired. Please retry Restore purchases.');
    } else {
      throw new Error('Purchases are available in the iOS and Android apps.');
    }
  }

  private async syncPurchase(): Promise<UsageInfo> {
    const deviceId = await getDeviceId();
    const apiBase = Capacitor.isNativePlatform() ? API_BASE_URL : '';
    const response = await fetch(`${apiBase}/api/sync-purchase`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId })
    });
    if (!response.ok) throw new Error('Purchase verification is temporarily unavailable. Please retry Restore purchases shortly.');
    const usage: UsageInfo = await response.json();
    await setNativeItem('splat_usage_info', JSON.stringify(usage));
    return usage;
  }

  public async restore(): Promise<boolean> {
    if (!Capacitor.isNativePlatform()) throw new Error('Restore purchases is only available on native platforms.');
    await Purchases.restorePurchases();
    this.clearSimulatedUsage();
    const usage = await this.syncPurchase();
    return usage.passType !== null;
  }

  public formatError(e: any): string {
    if (!e) return 'Unknown error';
    if (typeof e === 'string') return e;
    const details = [];
    if (e.message) details.push(e.message);
    if (e.readableErrorCode) details.push(`Code: ${e.readableErrorCode}`);
    if (e.underlyingErrorMessage) details.push(`Detail: ${e.underlyingErrorMessage}`);
    
    if (details.length === 0) {
      try {
        return JSON.stringify(e);
      } catch {
        return String(e);
      }
    }
    return details.join('\n');
  }

  public setSimulatedUsage(passType: 'trip' | 'yearly' | null, freeScansUsed: number, freeScansLimit: number = DEFAULT_FREE_SCANS_LIMIT): UsageInfo {
    const usage: UsageInfo = {
      passType,
      freeScansUsed,
      freeScansLimit,
      freeScansRemaining: Math.max(0, freeScansLimit - freeScansUsed)
    };
    this.simulatedUsage = usage;
    return usage;
  }

  public getSimulatedUsage(): UsageInfo | null {
    return this.simulatedUsage;
  }

  public clearSimulatedUsage(): void {
    this.simulatedUsage = null;
  }

  public isInitialized(): boolean {
    return this.initialized;
  }
}

export const billingManager = BillingManager.getInstance();
