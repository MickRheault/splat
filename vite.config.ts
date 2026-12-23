import { defineConfig, type Plugin } from 'vite'
import vue from '@vitejs/plugin-vue'
import { readdirSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'

// The web deploy serves OTA zips from dist/updates, but iOS must not bundle
// them into App.app (Android already strips *.zip via ignoreAssetsPattern).
// Set CAP_IOS_BUILD=1 (see the build:ios script) before syncing to iOS.
function stripOtaZipsForIos(): Plugin {
  return {
    name: 'strip-ota-zips-for-ios',
    apply: 'build',
    closeBundle() {
      if (process.env.CAP_IOS_BUILD !== '1') return
      const updatesDir = join(process.cwd(), 'dist', 'updates')
      if (!existsSync(updatesDir)) return
      for (const name of readdirSync(updatesDir)) {
        if (name.endsWith('.zip')) rmSync(join(updatesDir, name))
      }
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [vue(), stripOtaZipsForIos()],
  base: './',
})
