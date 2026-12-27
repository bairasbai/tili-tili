import { Landmark, Camera, Clapperboard, Mic, Flower2, CakeSlice, Sparkles, Disc3, Lamp, CarFront, Shirt, Gem, Armchair, BookHeart,
  CalendarCheck, CheckCheck, ConciergeBell, Film, Footprints, Gift, HandHeart, Hotel, LampCeiling, Martini,
  Palette, PartyPopper, Plane, Printer, ScanFace, Scissors, Theater, ToyBrick, Utensils, Wine,
  type LucideIcon } from 'lucide-react'

/** Единая иконка категории слота (Lucide) — вместо разнобойных эмодзи. */
export const catIcons: Record<string, LucideIcon> = {
  venue: Landmark,
  photo: Camera,
  video: Clapperboard,
  host: Mic,
  florist: Flower2,
  cake: CakeSlice,
  stylist: Sparkles,
  dj: Disc3,
  decor: Lamp,
  transport: CarFront,
  dress: Shirt,
  rings: Gem,
  catering: Utensils,
  light: LampCeiling,
  suit: Shirt,
  print: Printer,
  photobooth: ScanFace,
  firework: PartyPopper,
  reels: Film,
  painter: Palette,
  nanny: ToyBrick,
  bar: Martini,
  dance: Footprints,
  agency: CalendarCheck,
  rental: Armchair,
  ceremony: HandHeart,
  hair: Scissors,
  coordinator: CheckCheck,
  show: Theater,
  staff: Wine,
  accessories: Gift,
  hotel: Hotel,
  honeymoon: Plane,
  vykup: ConciergeBell,
  registrar: BookHeart,
}

export function catIcon(id: string): LucideIcon {
  return catIcons[id] ?? Sparkles
}
