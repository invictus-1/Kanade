// The highway measures song seconds. Below normal tempo, preserve the slow practice fall.
// At higher tempos a bar needs more song seconds to give the same real notice.
export function visibleSongSeconds(seconds: number, speed: number): number {
  return speed < 1 ? seconds / speed : seconds * speed;
}

// Use the same song clock as the key lights. No audio events or change to the start time.
export function countIn(first: number, now: number, speed: number): string {
  const remaining = (first - now) / speed;
  return speed > 0 && speed <= 0.5 && remaining > 0 && remaining <= 3 ? String(Math.ceil(remaining)) : "";
}
