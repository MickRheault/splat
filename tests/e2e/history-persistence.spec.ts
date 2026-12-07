import { test, expect, uploadBillImage } from './fixtures/splat'

test.describe('Journey 5: History Persistence', () => {
  test('persists a completed Bill across full page reload and reopens with Items, Adjustments, Participants, and Allocations intact', async ({
    page,
    mockApi,
  }) => {
    mockApi.setOcrSuccess({
      restaurant: 'Kyoto Ramen House',
      date: '2026-05-04',
      currencySymbol: '฿',
      category: 'food_drink',
      items: [
        { name: 'Matcha Latte', price: 300, quantity: 3 },
        { name: 'Tonkotsu Ramen', price: 200, quantity: 1 },
      ],
      adjustments: [
        { name: 'Service Charge', value: 50, included: false },
        { name: 'VAT 7%', value: 35, included: true },
      ],
      tip: 0,
      total: 550,
    })

    await page.goto('/')
    await uploadBillImage(page)
    await expect(page.getByRole('heading', { name: 'Review Items' })).toBeVisible()
    await expect(page.getByTestId('bill-total-amount')).toHaveText('฿550.00')

    // Add Participants: Nadia and Omar
    await page.getByRole('button', { name: 'Add Participants' }).click()
    await page.getByRole('button', { name: '2', exact: true }).click()

    const nadiaInput = page.getByPlaceholder('Person 1')
    await nadiaInput.fill('Nadia')
    await nadiaInput.blur()

    const omarInput = page.getByPlaceholder('Person 2')
    await omarInput.fill('Omar')
    await omarInput.blur()

    // Allocate Items: Matcha Latte (Nadia x1, Omar x2), Tonkotsu Ramen (Nadia only)
    await page.getByRole('button', { name: 'Assign Items' }).click()

    const latteCard = page.getByTestId('alloc-item-card').filter({ hasText: 'Matcha Latte' })
    await latteCard.click()
    const latteDialog = page.getByRole('dialog', { name: 'Split: Matcha Latte' })
    await expect(latteDialog).toBeVisible()
    await latteDialog.getByTestId('split-evenly-toggle').click()
    await latteDialog.getByTestId('alloc-qty-row').filter({ hasText: 'Nadia' }).getByTestId('alloc-qty-inc').click()
    const omarInc = latteDialog.getByTestId('alloc-qty-row').filter({ hasText: 'Omar' }).getByTestId('alloc-qty-inc')
    await omarInc.click()
    await omarInc.click()
    await latteDialog.getByRole('button', { name: 'Submit' }).click()
    await expect(latteDialog).toBeHidden()

    const ramenCard = page.getByTestId('alloc-item-card').filter({ hasText: 'Tonkotsu Ramen' })
    await ramenCard.click()
    const ramenDialog = page.getByRole('dialog', { name: 'Split: Tonkotsu Ramen' })
    await expect(ramenDialog).toBeVisible()
    await ramenDialog.getByRole('button', { name: 'Clear All' }).click()
    await ramenDialog.getByTestId('alloc-selection-row').filter({ hasText: 'Nadia' }).click()
    await ramenDialog.getByRole('button', { name: 'Submit' }).click()
    await expect(ramenDialog).toBeHidden()

    // Reach Share screen (auto-saves completed Bill to localStorage history)
    // Nadia: 100 + 200 = 300 subtotal + 30 Service Charge = ฿330.00
    // Omar: 200 subtotal + 20 Service Charge = ฿220.00
    await page.getByRole('button', { name: 'Calculate Split' }).click()
    await expect(page.getByRole('heading', { name: /All Splatted!/ })).toBeVisible()
    await expect(page.getByTestId('share-participant-card').filter({ hasText: 'Nadia' })).toContainText('฿330.00')
    await expect(page.getByTestId('share-participant-card').filter({ hasText: 'Omar' })).toContainText('฿220.00')

    // Ensure history has been persisted to localStorage before reloading
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const raw = window.localStorage.getItem('splat_history')
          return raw ? JSON.parse(raw).length : 0
        }),
      )
      .toBe(1)

    // Full page reload
    await page.reload()
    await expect(page.getByText('Split Bills Instantly')).toBeVisible()

    // Verify saved Bill appears in Saved Splits / History
    const historyCards = page.getByTestId('history-card')
    await expect(historyCards).toHaveCount(1)
    await expect(historyCards.first()).toContainText('2026-05-04 - Kyoto Ramen House')
    await expect(historyCards.first()).toContainText('฿550.00')

    // Open history detail dialog and verify Items & Participant Shares
    await historyCards.first().click()
    const historyDialog = page.getByRole('dialog', { name: '2026-05-04 - Kyoto Ramen House' })
    await expect(historyDialog).toBeVisible()
    await expect(historyDialog).toContainText('฿550.00')
    await expect(historyDialog).toContainText('3x Matcha Latte')
    await expect(historyDialog).toContainText('Tonkotsu Ramen')
    await expect(historyDialog).toContainText('Nadia')
    await expect(historyDialog).toContainText('฿330.00')
    await expect(historyDialog).toContainText('Omar')
    await expect(historyDialog).toContainText('฿220.00')

    // Reopen Bill on Share screen
    await historyDialog.getByRole('button', { name: 'Share Summary' }).click()
    await expect(historyDialog).toBeHidden()
    await expect(page.getByRole('heading', { name: /All Splatted!/ })).toBeVisible()
    await expect(page.getByTestId('share-participant-card').filter({ hasText: 'Nadia' })).toContainText('฿330.00')
    await expect(page.getByTestId('share-participant-card').filter({ hasText: 'Omar' })).toContainText('฿220.00')

    // Verify Items and Adjustments (including Inclusive Adjustment) are intact on Step 1
    await page.locator('[title="Step 1: Receipt Items"]').click()
    await expect(page.getByRole('heading', { name: 'Review Items' })).toBeVisible()
    await expect(page.getByTestId('item-row')).toHaveCount(2)
    await expect(page.getByTestId('adjustment-row')).toHaveCount(2)
    const totalsSticker = page.getByTestId('receipt-totals-sticker')
    await expect(totalsSticker).toContainText('SERVICE CHARGE:')
    await expect(totalsSticker).toContainText('VAT 7% (INCL.):')
    await expect(page.getByTestId('bill-total-amount')).toHaveText('฿550.00')

    // Verify Participants are intact on Step 2
    await page.locator('[title="Step 2: Participants"]').click()
    const restoredParticipants = page.getByTestId('participant-row')
    await expect(restoredParticipants).toHaveCount(2)
    await expect(restoredParticipants.nth(0).locator('input')).toHaveValue('Nadia')
    await expect(restoredParticipants.nth(1).locator('input')).toHaveValue('Omar')

    // Verify Allocations and Assigned Quantities are intact on Step 3
    await page.locator('[title="Step 3: Assign Items"]').click()
    const restoredLatte = page.getByTestId('alloc-item-card').filter({ hasText: 'Matcha Latte' })
    const restoredRamen = page.getByTestId('alloc-item-card').filter({ hasText: 'Tonkotsu Ramen' })
    await expect(restoredLatte).toContainText('Nadia (1)')
    await expect(restoredLatte).toContainText('Omar (2)')
    await expect(restoredRamen).toContainText('Nadia')
    await expect(restoredRamen).not.toContainText('Everyone')
  })
})
