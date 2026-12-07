import { test, expect, uploadBillImage } from './fixtures/splat'

test.describe('Journey 1: Full Bill Split', () => {
  test('splits a Thai Baht Bill with multi-quantity Items, regular and Inclusive Adjustments, Under-allocation guard, and proportional totals', async ({
    page,
    mockApi,
  }) => {
    mockApi.setOcrSuccess({
      restaurant: 'Siam Street Kitchen',
      date: '2026-05-01',
      currencySymbol: '฿',
      category: 'food_drink',
      items: [
        { name: 'Pad Thai', price: 200, quantity: 1 },
        { name: 'Singha Beer', price: 300, quantity: 3 },
        { name: 'Mango Sticky Rice', price: 90, quantity: 1 },
      ],
      adjustments: [
        { name: 'Service Charge', value: 60, included: false },
        { name: 'VAT 7%', value: 43.18, included: true },
      ],
      tip: 0,
      total: 650,
    })

    await page.goto('/')
    await expect(page.getByText('Split Bills Instantly')).toBeVisible()

    // Upload Bill image and verify production bundle hits /api/ocr
    await uploadBillImage(page)
    await expect(page.getByRole('heading', { name: 'Review Items' })).toBeVisible()
    expect(mockApi.ocrRequests).toHaveLength(1)

    // Verify Thai Baht currency, Items subtotal, additive Adjustment, and Inclusive Adjustment exclusion
    const totalsSticker = page.getByTestId('receipt-totals-sticker')
    await expect(totalsSticker).toContainText('฿590.00')
    await expect(totalsSticker).toContainText('SERVICE CHARGE:')
    await expect(totalsSticker).toContainText('฿60.00')
    await expect(totalsSticker).toContainText('VAT 7% (INCL.):')
    await expect(totalsSticker).toContainText('฿43.18')
    await expect(page.getByTestId('bill-total-amount')).toHaveText('฿650.00')

    // Toggle Inclusive Adjustment (VAT 7%) from Incl. -> + Add -> Incl.
    const adjustmentRows = page.getByTestId('adjustment-row')
    await expect(adjustmentRows).toHaveCount(2)
    const vatToggle = adjustmentRows.nth(1).getByTestId('adj-included-toggle')
    await expect(vatToggle).toHaveText('Incl.')
    await expect(vatToggle).toHaveAttribute('aria-pressed', 'true')

    await vatToggle.click()
    await expect(vatToggle).toHaveText('+ Add')
    await expect(vatToggle).toHaveAttribute('aria-pressed', 'false')
    await expect(totalsSticker).not.toContainText('VAT 7% (INCL.):')
    await expect(page.getByTestId('bill-total-amount')).toHaveText('฿693.18')

    await vatToggle.click()
    await expect(vatToggle).toHaveText('Incl.')
    await expect(vatToggle).toHaveAttribute('aria-pressed', 'true')
    await expect(totalsSticker).toContainText('VAT 7% (INCL.):')
    await expect(page.getByTestId('bill-total-amount')).toHaveText('฿650.00')

    // Edit an Item (Mango Sticky Rice -> Mango Sticky Rice Large, ฿90 -> ฿100)
    const itemRows = page.getByTestId('item-row')
    await expect(itemRows).toHaveCount(3)
    await itemRows.nth(2).getByTestId('item-edit-btn').click()

    const editDialog = page.getByRole('dialog', { name: 'Edit Item Details' })
    await expect(editDialog).toBeVisible()
    await editDialog.getByTestId('edit-item-name').fill('Mango Sticky Rice Large')

    const editPriceInput = editDialog.getByTestId('edit-item-price').locator('input')
    await editPriceInput.click()
    await editPriceInput.fill('100')
    await editPriceInput.blur()

    await editDialog.getByRole('button', { name: 'Save' }).click()
    await expect(editDialog).toBeHidden()

    // Subtotal: 200 + 300 + 100 = 600; additive Service Charge: 60; Inclusive VAT excluded -> Total ฿660.00
    await expect(totalsSticker).toContainText('฿600.00')
    await expect(page.getByTestId('bill-total-amount')).toHaveText('฿660.00')

    // Step 2: Add Participants
    await page.getByRole('button', { name: 'Add Participants' }).click()
    await expect(page.getByText('How many people are splitting?')).toBeVisible()

    await page.getByRole('button', { name: '2', exact: true }).click()
    const participantRows = page.getByTestId('participant-row')
    await expect(participantRows).toHaveCount(2)

    const aliceInput = page.getByPlaceholder('Person 1')
    await aliceInput.fill('Alice')
    await aliceInput.blur()

    const bobInput = page.getByPlaceholder('Person 2')
    await bobInput.fill('Bob')
    await bobInput.blur()

    // Step 3: Allocations & Assigned Quantities with Under-allocation guard
    await page.getByRole('button', { name: 'Assign Items' }).click()
    await expect(page.getByRole('heading', { name: 'Assign Items' })).toBeVisible()

    const calculateBtn = page.getByRole('button', { name: 'Calculate Split' })
    const allocCards = page.getByTestId('alloc-item-card')
    await expect(allocCards).toHaveCount(3)

    // Switch multi-quantity Item (Singha Beer x3) off Split Evenly to trigger Under-allocation guard
    const beerCard = allocCards.filter({ hasText: 'Singha Beer' })
    await beerCard.click()

    const beerDialog = page.getByRole('dialog', { name: 'Split: Singha Beer' })
    await expect(beerDialog).toBeVisible()
    await beerDialog.getByTestId('split-evenly-toggle').click()
    await expect(beerDialog).toContainText('3 / 3 left')
    await beerDialog.getByRole('button', { name: 'Submit' }).click()
    await expect(beerDialog).toBeHidden()

    // Under-allocation guard #1: 0 of 3 units assigned blocks progression
    await expect(page.getByTestId('allocation-error-banner')).toBeVisible()
    await expect(beerCard).toContainText('3 unassigned')
    await expect(calculateBtn).toBeDisabled()

    // Under-allocation guard #2: partial allocation (2 of 3 units assigned) still blocks progression
    await beerCard.click()
    await expect(beerDialog).toBeVisible()
    const aliceQtyRow = beerDialog.getByTestId('alloc-qty-row').filter({ hasText: 'Alice' })
    const bobQtyRow = beerDialog.getByTestId('alloc-qty-row').filter({ hasText: 'Bob' })

    await aliceQtyRow.getByTestId('alloc-qty-inc').click()
    await bobQtyRow.getByTestId('alloc-qty-inc').click()
    await expect(beerDialog).toContainText('1 / 3 left')
    await beerDialog.getByRole('button', { name: 'Submit' }).click()

    await expect(page.getByTestId('allocation-error-banner')).toBeVisible()
    await expect(beerCard).toContainText('1 unassigned')
    await expect(calculateBtn).toBeDisabled()

    // Complete Allocation: Alice x1, Bob x2 (sum of Assigned Quantities = 3)
    await beerCard.click()
    await expect(beerDialog).toBeVisible()
    await bobQtyRow.getByTestId('alloc-qty-inc').click()
    await expect(beerDialog).toContainText('0 / 3 left')
    await expect(aliceQtyRow.getByTestId('alloc-qty-input')).toHaveValue('1')
    await expect(bobQtyRow.getByTestId('alloc-qty-input')).toHaveValue('2')
    await beerDialog.getByRole('button', { name: 'Submit' }).click()

    await expect(page.getByTestId('allocation-error-banner')).toBeHidden()
    await expect(beerCard).toContainText('Alice (1)')
    await expect(beerCard).toContainText('Bob (2)')
    await expect(calculateBtn).toBeEnabled()

    // Assign single-quantity Pad Thai exclusively to Alice
    const padThaiCard = allocCards.filter({ hasText: 'Pad Thai' })
    await padThaiCard.click()
    const padThaiDialog = page.getByRole('dialog', { name: 'Split: Pad Thai' })
    await expect(padThaiDialog).toBeVisible()
    await padThaiDialog.getByRole('button', { name: 'Clear All' }).click()
    await padThaiDialog.getByTestId('alloc-selection-row').filter({ hasText: 'Alice' }).click()
    await padThaiDialog.getByRole('button', { name: 'Submit' }).click()
    await expect(padThaiDialog).toBeHidden()
    await expect(padThaiCard).toContainText('Alice')

    // Step 4: Share screen totals & per-Participant breakdown
    // Math:
    // Alice: Pad Thai (200) + Singha Beer x1 (100) + Mango Sticky Rice Large half (50) = 350 subtotal
    //        + proportional Service Charge (60 * 350/600 = 35) = ฿385.00
    // Bob:   Singha Beer x2 (200) + Mango Sticky Rice Large half (50) = 250 subtotal
    //        + proportional Service Charge (60 * 250/600 = 25) = ฿275.00
    // Inclusive VAT 7% (฿43.18) is excluded from both totals (385 + 275 = ฿660.00).
    await calculateBtn.click()
    await expect(page.getByRole('heading', { name: /All Splatted!/ })).toBeVisible()
    await expect(page.getByText('2026-05-01 - Siam Street Kitchen').first()).toBeVisible()

    const shareCards = page.getByTestId('share-participant-card')
    await expect(shareCards).toHaveCount(2)
    const aliceCard = shareCards.filter({ hasText: 'Alice' })
    const bobCard = shareCards.filter({ hasText: 'Bob' })
    await expect(aliceCard).toContainText('฿385.00')
    await expect(bobCard).toContainText('฿275.00')

    // Inspect Alice's breakdown dialog
    await aliceCard.click()
    const aliceDetail = page.getByRole('dialog', { name: "Alice's Split" })
    await expect(aliceDetail).toBeVisible()
    await expect(aliceDetail).toContainText('฿385.00')
    await expect(aliceDetail).toContainText('Pad Thai')
    await expect(aliceDetail).toContainText('Singha Beer (x1)')
    await expect(aliceDetail).toContainText('Mango Sticky Rice Large')
    await expect(aliceDetail).toContainText('฿350.00')
    await expect(aliceDetail).toContainText('฿35.00')
    await page.keyboard.press('Escape')
    await expect(aliceDetail).toBeHidden()

    // Inspect Bob's breakdown dialog
    await bobCard.click()
    const bobDetail = page.getByRole('dialog', { name: "Bob's Split" })
    await expect(bobDetail).toBeVisible()
    await expect(bobDetail).toContainText('฿275.00')
    await expect(bobDetail).toContainText('Singha Beer (x2)')
    await expect(bobDetail).toContainText('Mango Sticky Rice Large')
    await expect(bobDetail).toContainText('฿250.00')
    await expect(bobDetail).toContainText('฿25.00')
  })
})
