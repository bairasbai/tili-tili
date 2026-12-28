import { Component, createRef, type ReactNode } from 'react'
import { appRoot, t } from '@/lib/i18n'

/** Глобальный предохранитель: падение одного экрана не должно класть всё приложение. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null }
  private heading = createRef<HTMLHeadingElement>()

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  componentDidCatch(error: Error, info: unknown) {
    console.error('[tilitili] render crash:', error, info)
    this.heading.current?.focus()
  }

  /* Возврат — на корень приложения, а не на абсолютный '/': превью и статические
     хостинги живут в подпапке, и '/' увёл бы пользователя из приложения.
     Сохранённый редирект чистим, чтобы не вернуться на упавший экран. */
  private home = () => {
    try { sessionStorage.removeItem('tt_redirect') } catch { /* noop */ }
    location.replace(appRoot())
  }

  render() {
    if (this.state.error) {
      return (
        <main data-testid="app-render-error" className="app-shell min-h-dvh flex flex-col items-center justify-center px-8 text-center">
          <h1 ref={this.heading} tabIndex={-1} className="font-serif-d text-2xl">{t('Не удалось открыть страницу')}</h1>
          <p className="mt-3 max-w-sm text-sm leading-relaxed text-[var(--ink2)]">
            {t('Проверьте последние изменения после возвращения. Если вы открывали приглашение, вернитесь к личной ссылке.')}
          </p>
          <button
            type="button"
            onClick={this.home}
            className="press mt-6 min-h-11 rounded-full bg-[var(--primary-action)] px-8 py-3 text-sm font-semibold text-[var(--primary-action-ink)]"
          >
            {t('Открыть приложение')}
          </button>
        </main>
      )
    }
    return this.props.children
  }
}
