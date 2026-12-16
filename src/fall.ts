// The highway measures song seconds. Below normal tempo, preserve the slow practice fall.
// At higher tempos a bar needs more song seconds to give the same real notice.
export function visibleSongSeconds(seconds: number, speed: number): number {
  return speed < 1 ? seconds / speed : seconds * speed;
}
