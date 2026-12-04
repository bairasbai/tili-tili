import type { components } from '../contract/api.generated.js'

type HallPreset = components['schemas']['VenueHallPreset']
type HallTable = components['schemas']['VenueHallTable']

const head = (seats: number): HallTable => ({ x: 360, y: 100, seats, shape: 'long', head: true, rotation: 0 })
const round = (x: number, y: number, seats: number): HallTable => ({ x, y, seats, shape: 'round', head: false, rotation: 0 })
const long = (x: number, y: number, seats: number, rotation: 0 | 90 = 0): HallTable =>
  ({ x, y, seats, shape: 'long', head: false, rotation })

// Coordinates use the wedding seating map's 720-unit width and 20-unit grid.
export const venueHallTables: Readonly<Record<HallPreset, readonly HallTable[]>> = {
  round: [head(4), round(180, 200, 8), round(360, 200, 8), round(540, 200, 8), round(360, 300, 8)],
  u_shape: [head(6), long(240, 200, 24, 90), long(480, 200, 24, 90)],
  l_shape: [head(6), long(240, 200, 30, 90), long(380, 280, 18)],
  lines: [head(6), long(220, 200, 24), long(500, 200, 24)],
  tent: [head(4), round(160, 180, 10), round(360, 180, 10), round(560, 180, 10), round(260, 280, 10), round(460, 280, 10)],
}
