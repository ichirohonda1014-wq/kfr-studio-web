'use strict';
/*
 * できた映像を端末の中のファイルへ直接書く係（Worker）。
 * createWritable で書くと、iPad の Safari は別の一時ファイルに書いてから写し、終わった後もその一時ファイルを残す
 * （3GB の映像なら3GB。2026-12-27 に iPadOS 27.2 のまねで見つけた）。ここでは一時ファイルを使わない。
 */
let h = null;
self.onmessage = async ({ data: m }) => {
  try {
    if (m.dir) h = await (await (await (await navigator.storage.getDirectory()).getDirectoryHandle(m.dir)).getFileHandle(m.name)).createSyncAccessHandle();
    else if (m.data) { if (h.write(m.data, { at: m.at }) !== m.data.length) throw new DOMException('端末の空きが足りません', 'QuotaExceededError'); }
    else if (h) { h.flush(); h.close(); h = null; }
    self.postMessage({});
  } catch (e) { self.postMessage({ name: e.name, message: e.message }); }
};
