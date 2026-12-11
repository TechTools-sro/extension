// Uploads one file through the worker in chunks, the same way TechTools Mail does: a reservation that is safe to repeat,
// then chunks at the offset the server last confirmed. A lost reply re-reads the reservation and goes on from there.
export const CHUNK_BYTES = 2 * 1024 * 1024;
const RETRY_STATUS = new Set([0, 502, 503, 504]);
const MAX_FAILURES = 3;

export class UploadError extends Error {
  constructor(status, code) {
    super(code || 'HTTP_' + status);
    this.status = status;
    this.code = code || null;
  }
}

export function toBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

export function uploadKey() {
  return crypto.randomUUID();
}

// call(request) answers { status, code, file: { id, size, uploaded, complete } }.
export async function uploadFile(file, { account, call, key = uploadKey(), tier = null, folder = null, onProgress = () => {}, signal = null, chunkBytes = CHUNK_BYTES } = {}) {
  let row = null, failures = 0;
  while (!signal?.aborted) {
    let reply;
    if (!row) {
      reply = await call({ view: 'reserve', account, name: file.name, size: file.size, key, tier, folder });
    } else {
      const offset = row.uploaded;
      const data = toBase64(await file.slice(offset, offset + chunkBytes).arrayBuffer());
      if (signal?.aborted) break;
      reply = await call({ view: 'chunk', account, file: row.id, offset, data });
    }
    const ok = reply && (reply.status === 200 || reply.status === 201) && reply.file;
    if (!ok) {
      const status = reply?.status ?? 0;
      if (!RETRY_STATUS.has(status) && reply?.code !== 'OFFSET_MISMATCH') throw new UploadError(status, reply?.code);
      if (++failures >= MAX_FAILURES) throw new UploadError(status, reply?.code);
      row = null;
      continue;
    }
    failures = 0;
    row = reply.file;
    onProgress(Math.min(row.uploaded, file.size));
    if (row.complete) return row;
  }
  throw new UploadError(0, 'ABORTED');
}
