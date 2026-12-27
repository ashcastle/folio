import JSZip from 'jszip';
import { hwpContainer, hwpxMetadata, checkHwpxMetadata } from './officer-container';

export async function assertEditableHwp(data: Uint8Array, name: string): Promise<void> {
  if (hwpContainer(data,name) === 'hwpx') {
    const zip = await JSZip.loadAsync(data);
    const entries = Object.values(zip.files);
    if (entries.length > 20000) throw new Error('HWPX 내부 항목이 너무 많습니다.');
    for (const entry of entries) {
      const declaredSize = (entry as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0;
      if (hwpxMetadata(entry.name, declaredSize)) checkHwpxMetadata(await entry.async('string'));
    }
  }
}
