// The optional browser editors share sources with the Android/legacy host.
// Compile those branches out of a GPUI panel. Its only desktop operations
// go through the narrow interface in src/gpui.ts, never a generic IPC channel.
export function isTauri() { return false; }

function unavailable() {
  throw new Error('이 편집기에서는 해당 시스템 명령을 지원하지 않습니다.');
}

export {unavailable as getCurrentWindow, unavailable as Channel};
export async function invoke() { unavailable(); }
export async function listen() { unavailable(); }
