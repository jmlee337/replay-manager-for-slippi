import { EventEmitter } from 'events';
import { createWriteStream } from 'fs';
import { rename, rm } from 'fs/promises';
import { Readable } from 'stream';
import { text } from 'stream/consumers';
import { pipeline } from 'stream/promises';
import yauzl from 'yauzl-promise';
import { ZipFile } from 'yazl';

// Only called on Reporter-created, queue-owned ZIPs. The operator's copy stays intact.
export default async function patchOfflineContext(
  file: string,
  offlineId: string,
  setId: number,
) {
  const source = await yauzl.open(file);
  const target = new ZipFile();
  const temp = `${file}.tmp`;
  const zipStream = target.outputStream as Readable;
  if (target instanceof EventEmitter)
    target.on('error', (error: Error) => zipStream.destroy(error));
  const output = pipeline(zipStream, createWriteStream(temp, { mode: 0o600 }));
  output.catch(() => {});
  try {
    let patched = false;
    // eslint-disable-next-line no-restricted-syntax
    for await (const entry of source) {
      const stream = await entry.openReadStream();
      if (entry.filename === 'context.json') {
        const context = JSON.parse(await text(stream));
        if (String(context.startgg?.set?.internalId) !== offlineId)
          throw new Error('Offline set ID changed');
        context.startgg.set.id = setId;
        target.addBuffer(Buffer.from(JSON.stringify(context)), entry.filename);
        patched = true;
      } else {
        stream.on('error', (error) => zipStream.destroy(error));
        target.addReadStream(stream, entry.filename);
      }
    }
    if (!patched) throw new Error('Missing set context');
    target.end();
    await output;
    await source.close();
    await rename(temp, file);
  } finally {
    zipStream.destroy();
    await output.catch(() => {});
    if (source.isOpen) await source.close();
    await rm(temp, { force: true });
  }
}
