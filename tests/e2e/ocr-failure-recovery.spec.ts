import { test, expect, uploadBillImage } from './fixtures/splat'

test.describe('Journey 2: OCR Failure & Pending Scan Recovery', () => {
  test('displays a clear error without crashing when /api/ocr returns 503', async ({
    page,
    mockApi,
  }) => {
    const serviceUnavailableMsg =
      'Scan eligibility could not be verified. Please retry shortly. Manual splitting is still available.'

    mockApi.setOcrError(503, {
      error: 'BILLING_UNAVAILABLE',
      message: serviceUnavailableMsg,
    })

    await page.goto('/')
    await uploadBillImage(page)

    const errorBanner = page.getByTestId('ocr-error-banner')
    await expect(errorBanner).toBeVisible()
    await expect(errorBanner).toContainText('OCR Parsing Failed')
    await expect(errorBanner).toContainText(serviceUnavailableMsg)
    await expect(page.getByText('Split Bills Instantly')).toBeVisible()
  })

  test('displays a clear error without crashing when /api/ocr rejects a non-Bill image', async ({
    page,
    mockApi,
  }) => {
    const nonBillError = 'This image does not appear to be a valid bill or receipt.'
    mockApi.setOcrSuccess({ error: nonBillError })

    await page.goto('/')
    await uploadBillImage(page)

    const errorBanner = page.getByTestId('ocr-error-banner')
    await expect(errorBanner).toBeVisible()
    await expect(errorBanner).toContainText('OCR Parsing Failed')
    await expect(errorBanner).toContainText(nonBillError)
    await expect(page.getByText('Split Bills Instantly')).toBeVisible()
  })

  test('shows pending scan recovery banner across reload and supports both retry and dismiss', async ({
    page,
    mockApi,
  }) => {
    // 1. Trigger a failed scan so splat_pending_scan remains persisted in localStorage
    mockApi.setOcrError(503, {
      error: 'BILLING_UNAVAILABLE',
      message: 'Temporary outage during scan.',
    })

    await page.goto('/')
    await uploadBillImage(page)
    await expect(page.getByTestId('ocr-error-banner')).toBeVisible()

    // 2. Reload and verify pending scan recovery banner appears
    await page.reload()
    const recoveryBanner = page.getByTestId('pending-scan-banner')
    await expect(recoveryBanner).toBeVisible()
    await expect(recoveryBanner).toContainText('Resume Previous Scan?')

    // 3. Retry pending scan after /api/ocr recovers
    mockApi.setOcrSuccess({
      restaurant: 'Night Market Noodle',
      date: '2026-05-02',
      currencySymbol: '฿',
      category: 'food_drink',
      items: [{ name: 'Boat Noodles', price: 120, quantity: 1 }],
      adjustments: [],
      tip: 0,
      total: 120,
    })

    await recoveryBanner.getByRole('button', { name: 'Resume Scan' }).click()
    await expect(page.getByRole('heading', { name: 'Review Items' })).toBeVisible()
    await expect(page.getByTestId('bill-total-amount')).toHaveText('฿120.00')
    expect(mockApi.ocrRequests).toHaveLength(2)

    // Successful retry cleared pending scan; reload should not show banner again
    await page.reload()
    await expect(page.getByText('Split Bills Instantly')).toBeVisible()
    await expect(recoveryBanner).toBeHidden()

    // 4. Trigger another interrupted scan, reload, and verify Discard clears it permanently
    mockApi.setOcrError(503, {
      error: 'BILLING_UNAVAILABLE',
      message: 'Service busy.',
    })
    await uploadBillImage(page)
    await expect(page.getByTestId('ocr-error-banner')).toBeVisible()

    await page.reload()
    await expect(recoveryBanner).toBeVisible()
    await recoveryBanner.getByRole('button', { name: 'Discard' }).click()
    await expect(recoveryBanner).toBeHidden()

    const storedPending = await page.evaluate(() =>
      window.localStorage.getItem('splat_pending_scan'),
    )
    expect(storedPending).toBeNull()

    await page.reload()
    await expect(page.getByText('Split Bills Instantly')).toBeVisible()
    await expect(recoveryBanner).toBeHidden()
  })
})
