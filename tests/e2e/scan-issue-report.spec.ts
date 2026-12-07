import { test, expect, uploadBillImage } from './fixtures/splat'

test.describe('Journey 4: Scan Issue Report', () => {
  test('submits stripped diagnostics from Bill total mismatch without Participants, Allocations, or Bill photo by default', async ({
    page,
    mockApi,
  }) => {
    mockApi.setOcrSuccess({
      restaurant: 'Private Dinner Spot',
      date: '2026-05-03',
      currencySymbol: '฿',
      category: 'food_drink',
      items: [
        { name: 'Pad Thai', price: 200, quantity: 1 },
        { name: 'Tom Yum', price: 150, quantity: 1 },
      ],
      adjustments: [{ name: 'VAT 7%', value: 22.9, included: true }],
      tip: 0,
      total: 500, // Mismatches computed ฿350.00 (diff -150)
    })

    await page.goto('/')
    await uploadBillImage(page)

    await expect(page.getByRole('heading', { name: 'Review Items' })).toBeVisible()
    const mismatchBanner = page.getByTestId('total-mismatch-banner')
    await expect(mismatchBanner).toBeVisible()
    await expect(mismatchBanner).toContainText('Receipt Total: ฿500.00')
    await expect(mismatchBanner).toContainText('Diff: ฿-150.00')

    // Populate Participants and Allocations to verify they are stripped from the Scan Issue Report
    await page.getByRole('button', { name: 'Add Participants' }).click()
    await page.getByRole('button', { name: '2', exact: true }).click()
    const p1 = page.getByPlaceholder('Person 1')
    await p1.fill('Secret Alice')
    await p1.blur()
    const p2 = page.getByPlaceholder('Person 2')
    await p2.fill('Secret Bob')
    await p2.blur()

    await page.getByRole('button', { name: 'Assign Items' }).click()
    await expect(page.getByRole('heading', { name: 'Assign Items' })).toBeVisible()

    // Return to Step 1 (Edit Items) where the mismatch banner is displayed
    await page.locator('[title="Step 1: Receipt Items"]').click()
    await expect(mismatchBanner).toBeVisible()

    // Open Scan Issue Report modal
    await mismatchBanner.getByRole('button', { name: 'Report Issue' }).click()
    const reportDialog = page.getByRole('dialog', { name: 'Report Scan Issue' })
    await expect(reportDialog).toBeVisible()

    // Photo opt-in checkbox must be unchecked by default
    const photoCheckbox = reportDialog.getByRole('checkbox')
    await expect(photoCheckbox).toBeVisible()
    await expect(photoCheckbox).not.toBeChecked()

    await reportDialog.locator('#scan-issue-note').fill('Missed one appetizer item')
    await reportDialog.getByRole('button', { name: 'Send Report' }).click()

    await expect(reportDialog).toBeHidden()
    await expect(mismatchBanner.getByRole('button', { name: /Reported/ })).toBeDisabled()

    expect(mockApi.reportBugRequests).toHaveLength(1)
    const payload = mockApi.reportBugRequests[0]
    expect(payload.trigger).toBe('total_mismatch')
    expect(payload.note).toBe('Missed one appetizer item')
    expect(payload.image).toBeUndefined()
    expect(payload.participants).toBeUndefined()
    expect(payload.billName).toBeUndefined()

    const serialized = JSON.stringify(payload)
    expect(serialized).not.toContain('Secret Alice')
    expect(serialized).not.toContain('Secret Bob')
    expect(serialized).not.toContain('Private Dinner Spot')
    expect(serialized).not.toContain('assignedTo')
    expect(serialized).not.toContain('assignedQuantities')

    expect(payload.billDiagnostics).toMatchObject({
      category: 'food_drink',
      currencySymbol: '฿',
      computedTotal: 350,
      expectedTotal: 500,
      diff: -150,
      items: [
        { name: 'Pad Thai', price: 200, quantity: 1 },
        { name: 'Tom Yum', price: 150, quantity: 1 },
      ],
      adjustments: [{ name: 'VAT 7%', value: 22.9, included: true }],
    })
  })

  test('attaches compressed Bill photo when user explicitly opts in from an OCR error', async ({
    page,
    mockApi,
  }) => {
    mockApi.setOcrError(500, {
      error: 'OCR parser failed to decode receipt text.',
    })

    await page.goto('/')
    await uploadBillImage(page)

    const errorBanner = page.getByTestId('ocr-error-banner')
    await expect(errorBanner).toBeVisible()
    await errorBanner.getByRole('button', { name: 'Report Issue' }).click()

    const reportDialog = page.getByRole('dialog', { name: 'Report Scan Issue' })
    await expect(reportDialog).toBeVisible()

    // Photo opt-in starts unchecked, then user explicitly opts in
    const photoCheckbox = reportDialog.getByRole('checkbox')
    await expect(photoCheckbox).not.toBeChecked()
    await photoCheckbox.check()
    await expect(photoCheckbox).toBeChecked()

    await reportDialog.locator('#scan-issue-note').fill('Blurry receipt attached')
    await reportDialog.getByRole('button', { name: 'Send Report' }).click()

    await expect(reportDialog).toBeHidden()
    await expect(errorBanner.getByRole('button', { name: /Reported/ })).toBeDisabled()

    expect(mockApi.reportBugRequests).toHaveLength(1)
    const payload = mockApi.reportBugRequests[0]
    expect(payload.trigger).toBe('ocr_error')
    expect(payload.ocrError).toBe('OCR parser failed to decode receipt text.')
    expect(payload.note).toBe('Blurry receipt attached')
    expect(payload.billDiagnostics).toBeUndefined()
    expect(payload.participants).toBeUndefined()
    expect(typeof payload.image).toBe('string')
    expect(payload.image).toMatch(/^data:image\/(jpeg|png|webp);base64,/)
  })
})
