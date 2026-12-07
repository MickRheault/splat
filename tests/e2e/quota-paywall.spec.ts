import { test, expect } from './fixtures/splat'

test.describe('Journey 3: Quota Exhaustion -> Paywall', () => {
  test('locks scanning and opens the Paywall modal when free scans remaining is 0 with no pass', async ({
    page,
    mockApi,
  }) => {
    mockApi.setUsage({
      passType: null,
      freeScansUsed: 12,
      freeScansLimit: 12,
      freeScansRemaining: 0,
      expirationDate: null,
    })

    await page.goto('/')

    // Verify usage banner reflects 0 free scans remaining and capture options are locked
    await expect(page.getByText('0 / 12')).toBeVisible()
    const cameraCard = page.getByTestId('capture-camera-card')
    const galleryCard = page.getByTestId('capture-gallery-card')
    await expect(cameraCard).toContainText('(Locked)')
    await expect(galleryCard).toContainText('(Locked)')

    // Tapping camera card prevents scanning and opens Paywall modal
    await cameraCard.click()
    const paywallDialog = page.getByRole('dialog', { name: /Unlock Splat Pro/ })
    await expect(paywallDialog).toBeVisible()
    await expect(paywallDialog).toContainText(
      "You've used all your free scans for this month.",
    )
    expect(mockApi.ocrRequests).toHaveLength(0)

    // Close Paywall and verify gallery card also opens Paywall without calling /api/ocr
    await page.keyboard.press('Escape')
    await expect(paywallDialog).toBeHidden()

    await galleryCard.click()
    await expect(paywallDialog).toBeVisible()
    expect(mockApi.ocrRequests).toHaveLength(0)

    // Close Paywall and confirm manual Bill entry remains unblocked
    await page.keyboard.press('Escape')
    await expect(paywallDialog).toBeHidden()
    await page.getByRole('button', { name: /Enter Receipt Items Manually/ }).click()
    await expect(page.getByRole('heading', { name: 'Review Items' })).toBeVisible()
  })
})
