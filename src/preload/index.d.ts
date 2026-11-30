import type { LabApi } from '@shared/api'

declare global {
  interface Window {
    api: LabApi
  }
}

export {}
