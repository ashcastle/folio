const MAX_BYTES = 32 * 1024 * 1024;
const protectedError = () => new Error('암호·배포용·서명·DRM으로 보호된 문서는 현재 편집 및 저장을 지원하지 않습니다.');
/** Read the real CFB FileHeader stream, including the standard mini-stream layout. */
function hwpFlags(data: Uint8Array): number {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const u32 = (offset: number) => { if (offset < 0 || offset + 4 > data.length) throw new Error('손상된 HWP 파일입니다.'); return view.getUint32(offset, true); };
  const shift = view.getUint16(30, true), miniShift = view.getUint16(32, true);
  if (![9, 12].includes(shift) || miniShift !== 6) throw new Error('지원하지 않는 HWP 저장 구조입니다.');
  const sectorSize = 2 ** shift;
  const sector = (id: number) => { const offset = (id + 1) * sectorSize; if (!Number.isSafeInteger(id) || id < 0 || id >= 0xfffffffa || offset + sectorSize > data.length) throw new Error('손상된 HWP 저장 구조입니다.'); return offset; };
  const fatSectors: number[] = [];
  const appendFat = (offset: number, count: number) => { for (let i = 0; i < count; i++) { const id = u32(offset + i * 4); if (id < 0xfffffffa) fatSectors.push(id); } };
  appendFat(76, 109);
  let difat = u32(68); const seenDifat = new Set<number>();
  for (let i = 0; i < u32(72); i++) {
    if (seenDifat.has(difat) || i > data.length / sectorSize) throw new Error('순환하는 HWP 저장 구조입니다.');
    seenDifat.add(difat); const offset = sector(difat); appendFat(offset, sectorSize / 4 - 1); difat = u32(offset + sectorSize - 4);
  }
  const next = (id: number) => u32(sector(fatSectors[Math.floor(id / (sectorSize / 4))]) + id % (sectorSize / 4) * 4);
  const chain = (start: number) => { const ids: number[] = [], seen = new Set<number>(); let id = start; while (id < 0xfffffffa) { if (seen.has(id) || ids.length > data.length / sectorSize) throw new Error('순환하는 HWP 저장 구조입니다.'); seen.add(id); sector(id); ids.push(id); id = next(id); } return ids; };
  let root = -1, header = -1;
  for (const id of chain(u32(48))) for (let entry = sector(id); entry < sector(id) + sectorSize; entry += 128) {
    const size = view.getUint16(entry + 64, true), type = data[entry + 66];
    if (type === 5) root = entry;
    if (type === 2 && size >= 2 && size <= 64) {
      const name = new TextDecoder('utf-16le').decode(data.subarray(entry, entry + size - 2));
      if (name === 'FileHeader') header = entry;
      if (/^(EncryptedPackage|EncryptionInfo|DigitalSignature)$/i.test(name)) throw protectedError();
    }
  }
  if (header < 0 || root < 0) throw new Error('HWP FileHeader를 찾지 못했습니다.');
  let offset: number;
  if (u32(header + 120) < u32(56)) {
    const miniOffset = u32(header + 116) * 64, rootSectors = chain(u32(root + 116));
    offset = sector(rootSectors[Math.floor(miniOffset / sectorSize)]) + miniOffset % sectorSize;
  } else offset = sector(u32(header + 116));
  if (new TextDecoder().decode(data.subarray(offset, offset + 17)) !== 'HWP Document File') throw new Error('HWP FileHeader 서명이 올바르지 않습니다.');
  return u32(offset + 36);
}

// Used by both the native command and the interactive importer. ZIP decoding
// stays with the host so the synchronous CLI never needs a DOM or JSZip.
export function hwpContainer(data: Uint8Array, name: string): 'hwp'|'hwpx' {
  if (!data.length || data.length > MAX_BYTES) throw new Error('HWP 파일은 32MB 이하여야 합니다.');
  const cfb = [208, 207, 17, 224, 161, 177, 26, 225].every((value, i) => data[i] === value);
  if (cfb) {
    if (data.length < 512) throw new Error('손상된 HWP 파일입니다.');
    // Never strip encryption, distribution, signatures, certificates or DRM by exporting.
    if (hwpFlags(data) & 0x796) throw protectedError();
    return 'hwp';
  }
  if (data[0] === 0x50 && data[1] === 0x4b) return 'hwpx';
  // Legacy HWP3 is validated by the engine; its password prompt is disabled in this bundle.
  if (/\.hwp$/i.test(name) && new TextDecoder().decode(data.subarray(0, 30)).startsWith('HWP Document File V3.00')) {
    if (data.length < 158) throw new Error('손상된 HWP3 파일입니다.');
    if (data[126] || data[127]) throw protectedError();
    return 'hwp';
  }
  throw new Error('HWP 또는 HWPX 파일이 아닙니다.');
}

export function hwpxMetadata(name:string, size:number):boolean {
  if (/(?:^|\/)(?:encryption|signatures?|rights|drm)[^/]*\.(?:xml|dat)$/i.test(name)) throw protectedError();
  if (/META-INF\/(?:manifest|container)\.xml$/i.test(name)) {
    if (size > 1024 * 1024) throw protectedError();
    return true;
  }
  return false;
}
export function checkHwpxMetadata(xml:string) {
  if (xml.length > 1024 * 1024 || /encryption-data|encrypted-key|EncryptedData|DigitalSignature|<[^>]*signature/i.test(xml)) throw protectedError();
}
