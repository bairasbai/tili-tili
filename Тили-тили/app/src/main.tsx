import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, MemoryRouter } from 'react-router'
import { appRoot } from '@/lib/i18n'
import './index.css'
import App from './App.tsx'
import { observeController, observeRegistration } from '@/lib/serviceWorkerUpdate'
import { sanitizeOfflineBootstrap } from '@/lib/offlineBootstrap'
import { canReplaceHistoryState, restoreBootstrapLocation } from '@/lib/bootstrapLocation'

// PWA: офлайн-режим и «установить на экран»
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  observeController(navigator.serviceWorker)
  window.addEventListener('load', () => navigator.serviceWorker.register(appRoot() + 'sw.js').then(observeRegistration).catch(() => {}))
}

// Оба маршрутизатора учитывают запуск PWA из подпапки.
const basename = appRoot()
restoreBootstrapLocation(basename, location, () => window.sessionStorage, (target) => {
  history.replaceState(null, '', target)
})

sanitizeOfflineBootstrap()

const app = <App />
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {canReplaceHistoryState(history) ? (
      <BrowserRouter basename={basename}>{app}</BrowserRouter>
    ) : (
      <MemoryRouter basename={basename} initialEntries={[location.pathname + location.search + location.hash]}>
        {app}
      </MemoryRouter>
    )}
  </StrictMode>,
)
