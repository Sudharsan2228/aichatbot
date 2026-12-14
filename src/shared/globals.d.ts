import type { ProductConfig } from './types'

declare global {
  const __DJIN_PRODUCT_ID__: 'apollo' | 'sylphy'
  const __DJIN_PRODUCT_CONFIG__: ProductConfig

  interface Window {
    djin: import('./types').DjinApi
  }
}

export {}
