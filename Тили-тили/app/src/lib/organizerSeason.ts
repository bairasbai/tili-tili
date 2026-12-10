import type { components } from './api/schema'
import type { MyWedding } from './api/wedding'

export function coordinatorWeddings(weddings: readonly MyWedding[]) {
  const dateKey = (date: string | null | undefined) => date || '9999-12-31'
  return weddings.filter((wedding): wedding is MyWedding & { id: string } => !!wedding.id && wedding.role === 'coordinator')
    .sort((a, b) => dateKey(a.date).localeCompare(dateKey(b.date)))
}

export function earliestSeasonTask(tasks: readonly components['schemas']['Task'][]) {
  const dueTasks = tasks.filter((task): task is typeof task & { id: string; title: string; due: string } =>
    task.done === false && !!task.due && !!task.id && !!task.title && !task.applicability?.reason)
  return dueTasks.sort((a, b) => a.due.localeCompare(b.due))[0] ?? null
}
