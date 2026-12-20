import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router'
import { appRoot } from '@/lib/i18n'
import './index.css'
import App from './App.tsx'
import { observeController, observeRegistration } from '@/lib/serviceWorkerUpdate'
import { sanitizeOfflineBootstrap } from '@/lib/offlineBootstrap'
import { restoreBootstrapLocation } from '@/lib/bootstrapLocation'

// PWA: офлайн-режим и «установить на экран»
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  observeController(navigator.serviceWorker)
  window.addEventListener('load', () => navigator.serviceWorker.register(appRoot() + 'sw.js').then(observeRegistration).catch(() => {}))
}

restoreBootstrapLocation(appRoot(), location, () => window.sessionStorage, (target) => {
  history.replaceState(null, '', target)
})

sanitizeOfflineBootstrap()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {/* basename от корня приложения: на статическом хостинге приложение может
        лежать в подпапке, и без него восстановленный deep-link не совпал бы
        ни с одним роутом и увёл бы пользователя из подпапки. */}
    <BrowserRouter basename={appRoot()}>
      <App />
    </BrowserRouter>
  </StrictMode>,
)
