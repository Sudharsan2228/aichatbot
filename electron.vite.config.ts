import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

const productId = process.env.DJIN_PRODUCT === 'sylphy' ? 'sylphy' : 'apollo'
const productConfig = JSON.parse(
  readFileSync(resolve('products', productId, 'product.json'), 'utf8')
)
const buildConstants = {
  __DJIN_PRODUCT_ID__: JSON.stringify(productId),
  __DJIN_PRODUCT_CONFIG__: JSON.stringify(productConfig)
}

export default defineConfig({
  main: { define: buildConstants },
  preload: {},
  renderer: {
    define: buildConstants,
    resolve: {
      alias: { '@renderer': resolve('src/renderer/src') }
    },
    plugins: [react()]
  }
})
