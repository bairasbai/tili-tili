import { key } from './i18n'
/* 10 сценариев приглашений — каждый со своим характером */
export interface InviteTheme {
  id: string
  name: string
  desc: string
  emoji: string
  opening: 'curtains' | 'doors' | 'lift' | 'fade'
  overlay: string          // фон стартового экрана
  overlayInk: string       // текст стартового экрана
  openingScrim?: number    // затемнение стартового градиента для читаемости
  openingButtonInk: string // текст кнопки на фоне overlayInk
  bg: string               // фон истории
  card: string             // карточки
  ink: string              // основной текст
  soft: string             // декоративные линии и рамки
  softInk: string          // вторичный текст на bg/card
  accent: string           // декоративный акцент
  accentInk: string        // акцентный текст на bg/card
  accentGrad: string       // декоративный градиент
  actionInk: string        // текст поверх градиента интерактивных состояний
  actionScrim?: number     // затемнение только интерактивного фона при необходимости
  serif: boolean           // серифы или гротеск
  deco: string[]           // парящие элементы параллакса
}

export const inviteThemes: InviteTheme[] = [
  {
    id: 'teatro', name: key('Театро'), desc: key('Бархатный занавес и премьера вашей истории'), emoji: '🎭',
    opening: 'curtains',
    overlay: 'repeating-linear-gradient(90deg,#8E3B3B 0 14px,#7C3232 14px 28px,#964242 28px 42px)',
    overlayInk: '#FFF7F0',
    openingButtonInk: '#3A2E28',
    bg: '#F6EDE7', card: '#FFFFFF', ink: '#3A2E28', soft: '#A98A80', softInk: '#745E56',
    accent: '#B57171', accentInk: '#855755', accentGrad: 'linear-gradient(120deg,#D9A8A0,#C98A8A 45%,#A9BCA0)',
    actionInk: '#15120F',
    serif: true, deco: ['🎭', '🌹', '🕯'],
  },
  {
    id: 'bloom', name: 'Bloom', desc: key('Воздушные цветы и мягкая романтика'), emoji: '🌸',
    opening: 'fade',
    overlay: 'linear-gradient(160deg,#F2DFDC,#FBF6F1)',
    overlayInk: '#774747',
    openingButtonInk: '#FFF7F0',
    bg: '#FBF3F1', card: '#FFFFFF', ink: '#43303A', soft: '#B08F97', softInk: '#785F68',
    accent: '#C98A8A', accentInk: '#835B60', accentGrad: 'linear-gradient(120deg,#E5B8B4,#C98A8A)',
    actionInk: '#15120F',
    serif: true, deco: ['🌸', '🌷', '🌺'],
  },
  {
    id: 'sage', name: key('Шалфей'), desc: key('Природная спокойная элегантность'), emoji: '🌿',
    opening: 'lift',
    overlay: 'linear-gradient(160deg,#7E9A74,#A9BCA0)',
    overlayInk: '#172018',
    openingButtonInk: '#FFF7F0',
    bg: '#F2F6EE', card: '#FFFFFF', ink: '#2F3A2B', soft: '#8FA086', softInk: '#5C6A56',
    accent: '#7E9A74', accentInk: '#586C51', accentGrad: 'linear-gradient(120deg,#A9BCA0,#7E9A74)',
    actionInk: '#15120F',
    serif: true, deco: ['🌿', '🍃', '🕊'],
  },
  {
    id: 'editorial', name: 'Editorial', desc: key('Журнальная типографика, строгая композиция'), emoji: '◻️',
    opening: 'lift',
    overlay: 'linear-gradient(180deg,#1E1A16,#3A322B)',
    overlayInk: '#EFE9DF',
    openingButtonInk: '#1E1B16',
    bg: '#F7F5F1', card: '#FFFFFF', ink: '#1E1B16', soft: '#8A837A', softInk: '#6C665E',
    accent: '#1E1B16', accentInk: '#1E1B16', accentGrad: 'linear-gradient(120deg,#2E2A26,#5C554B)',
    actionInk: '#FFF7F0',
    serif: false, deco: ['◻️', '◼️', '—'],
  },
  {
    id: 'dolce', name: 'Dolce Vita', desc: key('Итальянское лето и кинематографичный свет'), emoji: '🍋',
    opening: 'fade',
    overlay: 'linear-gradient(160deg,#E3A86A,#C4705A)',
    overlayInk: '#15120F',
    openingButtonInk: '#FFF7F0',
    bg: '#FBF1E4', card: '#FFFFFF', ink: '#4A3423', soft: '#B08C66', softInk: '#7C5F44',
    accent: '#C4705A', accentInk: '#905642', accentGrad: 'linear-gradient(120deg,#E8B478,#C4705A)',
    actionInk: '#15120F',
    serif: true, deco: ['🍋', '🫒', '🌻'],
  },
  {
    id: 'boho', name: 'Boho', desc: key('Тёплая богемная палитра и свободная композиция'), emoji: '🌾',
    opening: 'doors',
    overlay: 'linear-gradient(90deg,#B98A5A 0 50%,#A87A4C 50% 100%)',
    overlayInk: '#FBF1E2',
    openingButtonInk: '#4C3A28', openingScrim: 0.3,
    bg: '#F7EEE1', card: '#FFFDF8', ink: '#4C3A28', soft: '#A98F72', softInk: '#755F49',
    accent: '#A87A4C', accentInk: '#7D5C3B', accentGrad: 'linear-gradient(120deg,#D9B98A,#A87A4C)',
    actionInk: '#15120F',
    serif: true, deco: ['🌾', '🪶', '🌙'],
  },
  {
    id: 'garden', name: 'Secret Garden', desc: key('Таинственный сад и камерная романтика'), emoji: '🗝',
    opening: 'doors',
    overlay: 'linear-gradient(90deg,#2E4638 0 50%,#243A2D 50% 100%)',
    overlayInk: '#E6EEE2',
    openingButtonInk: '#24352A',
    bg: '#EEF3EA', card: '#FFFFFF', ink: '#24352A', soft: '#7E9284', softInk: '#56695C',
    accent: '#4A6B52', accentInk: '#4A6B52', accentGrad: 'linear-gradient(120deg,#6E9478,#3E5C46)',
    actionInk: '#FFF7F0', actionScrim: 0.25,
    serif: true, deco: ['🗝', '🌹', '🍄'],
  },
  {
    id: 'maestoso', name: key('Маджестик'), desc: key('Жемчуг, золото и вышивка ручной работы'), emoji: '👑',
    opening: 'curtains',
    overlay: 'repeating-linear-gradient(90deg,#2A3140 0 14px,#232B38 14px 28px,#313A4C 28px 42px)',
    overlayInk: '#F0DCB8',
    openingButtonInk: '#2A2E38',
    bg: '#F4F1EA', card: '#FFFFFF', ink: '#2A2E38', soft: '#9A9484', softInk: '#656460',
    accent: '#B98A2F', accentInk: '#796133', accentGrad: 'linear-gradient(120deg,#E3C892,#B98A2F)',
    actionInk: '#15120F',
    serif: true, deco: ['👑', '⚜️', '🕯'],
  },
  {
    id: 'minimal', name: 'Minimal Fun', desc: key('Современная типографика с лёгким характером'), emoji: '✌️',
    opening: 'lift',
    overlay: 'linear-gradient(160deg,#F0DCB8,#F7ECD9)',
    overlayInk: '#4A3A22',
    openingButtonInk: '#FFF7F0',
    bg: '#FCFAF4', card: '#FFFFFF', ink: '#232018', soft: '#A09A8C', softInk: '#6E695E',
    accent: '#D9A13B', accentInk: '#83642B', accentGrad: 'linear-gradient(120deg,#E8BE6A,#D9A13B)',
    actionInk: '#15120F',
    serif: false, deco: ['✌️', '⚡️', '💛'],
  },
  {
    id: 'nautical', name: 'Nautical', desc: key('Морская графика и свежий синий акцент'), emoji: '⚓️',
    opening: 'fade',
    overlay: 'linear-gradient(160deg,#5B7A99,#3E5872)',
    overlayInk: '#EDF3F8',
    openingButtonInk: '#22303E', openingScrim: 0.15,
    bg: '#F0F4F8', card: '#FFFFFF', ink: '#22303E', soft: '#7E93A6', softInk: '#566879',
    accent: '#4A6E94', accentInk: '#4A6E94', accentGrad: 'linear-gradient(120deg,#7FA3C4,#4A6E94)',
    actionInk: '#FFF7F0', actionScrim: 0.35,
    serif: false, deco: ['⚓️', '🌊', '🐚'],
  },
]

/** Цвет текста и фон только явно оформленных акцентных действий.
 * Декоративный accentGrad остаётся без затемнения. */
export function inviteActionStyle(theme: InviteTheme): { background: string; color: string } {
  const scrim = theme.actionScrim
  const background = scrim === undefined
    ? theme.accentGrad
    : `linear-gradient(rgba(0,0,0,${scrim}),rgba(0,0,0,${scrim})),${theme.accentGrad}`
  return { background, color: theme.actionInk }
}

/** Стартовая сцена сохраняет цветовые стопы, затемнение — только для читаемости. */
export function inviteOpeningBackground(theme: InviteTheme): string {
  const scrim = theme.openingScrim
  return scrim === undefined
    ? theme.overlay
    : `linear-gradient(rgba(0,0,0,${scrim}),rgba(0,0,0,${scrim})),${theme.overlay}`
}

export function inviteOpeningButtonStyle(theme: InviteTheme): { background: string; color: string } {
  return { background: theme.overlayInk, color: theme.openingButtonInk }
}
