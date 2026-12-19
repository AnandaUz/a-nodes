import img00Svg from "@/assets/img00.svg?raw";

export interface IShapePreset {
  id: string;
  label: string;
  svg: string;
}

export const DEFAULT_SHAPE_ID = "wave";

export const SHAPE_SIZE = 100;

export const SHAPE_PRESETS: readonly IShapePreset[] = [
  {
    id: "wave",
    label: "Волна",
    svg: img00Svg,
  },
  {
    id: "plane",
    label: "Самолётик",
    svg: `<svg viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="shape-grad-plane" x1="15%" y1="15%" x2="85%" y2="85%">
      <stop offset="0%" stop-color="#38BDF8"/>
      <stop offset="55%" stop-color="#0284C7"/>
      <stop offset="100%" stop-color="#0369A1"/>
    </linearGradient>
  </defs>
  <path d="M88 14L12 45L42 57L54 87L88 14Z" fill="url(#shape-grad-plane)" stroke="#7DD3FC" stroke-width="3" stroke-linejoin="round"/>
  <path d="M88 14L42 57L47 75L54 62L88 14Z" fill="#075985" opacity="0.55"/>
</svg>`,
  },
  {
    id: "fire",
    label: "Огонь",
    svg: `<svg viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="shape-grad-fire" x1="50%" y1="0%" x2="50%" y2="100%">
      <stop offset="0%" stop-color="#FDE047"/>
      <stop offset="45%" stop-color="#F97316"/>
      <stop offset="100%" stop-color="#B91C1C"/>
    </linearGradient>
  </defs>
  <path d="M52 10C56 26 73 35 76 55C78 72 67 88 50 88C32 88 22 74 24 56C25 45 31 37 36 31C36 40 41 44 45 43C42 30 46 19 52 10Z" fill="url(#shape-grad-fire)" stroke="#FDBA74" stroke-width="3" stroke-linejoin="round"/>
  <path d="M51 47C57 54 62 61 61 70C60 78 55 83 49 83C42 83 38 77 39 69C40 62 45 55 51 47Z" fill="#FEF08A" opacity="0.8"/>
</svg>`,
  },
  {
    id: "star",
    label: "Звезда",
    svg: `<svg viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <radialGradient id="shape-grad-star" cx="50%" cy="45%" r="50%">
      <stop offset="0%" stop-color="#FEF08A"/>
      <stop offset="55%" stop-color="#F59E0B"/>
      <stop offset="100%" stop-color="#B45309"/>
    </radialGradient>
  </defs>
  <path d="M50 11L61.6 34.6L87.6 38.4L68.8 56.7L73.2 82.6L50 70.4L26.8 82.6L31.2 56.7L12.4 38.4L38.4 34.6L50 11Z" fill="url(#shape-grad-star)" stroke="#FDE68A" stroke-width="3" stroke-linejoin="round"/>
</svg>`,
  },
  {
    id: "crystal",
    label: "Кристалл",
    svg: `<svg viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="shape-grad-crystal" x1="20%" y1="10%" x2="80%" y2="90%">
      <stop offset="0%" stop-color="#C084FC"/>
      <stop offset="50%" stop-color="#7C3AED"/>
      <stop offset="100%" stop-color="#4338CA"/>
    </linearGradient>
  </defs>
  <path d="M50 10L82 36L68 88H32L18 36L50 10Z" fill="url(#shape-grad-crystal)" stroke="#DDD6FE" stroke-width="3" stroke-linejoin="round"/>
  <path d="M50 10L64 36L50 88L36 36L50 10Z" fill="#EDE9FE" opacity="0.22"/>
  <path d="M18 36H82" stroke="#DDD6FE" stroke-width="2" opacity="0.65"/>
</svg>`,
  },
];

export function getShapePreset(id?: string | null): IShapePreset {
  return (
    SHAPE_PRESETS.find((preset) => preset.id === id) ?? SHAPE_PRESETS[0]!
  );
}
