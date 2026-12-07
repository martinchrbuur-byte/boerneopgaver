export const SCREENSAVER_SCENES = [
  'eight-bit-hero-quest',
  'tiny-heroes-adventure',
  'kid-heroes-comic',
  'cave-quest',
  'wizard-dragon',
  'slime-forest',
  'monster-friend',
  'dragon-boat',
  'space-rescue'
];

export const TOY_DAY_SCENE = 'toy-day';

export function isFirstMondayOfMonth(date = new Date()) {
  return date.getDay() === 1 && date.getDate() <= 7;
}
