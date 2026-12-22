import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { pipeline } from 'node:stream/promises';
import type { DownloadProgress } from '../shared/update-protocol.ts';

// Squirrel owns verification and installation. Relay its single ZIP request so
// we can count bytes without buffering the archive or downloading it twice.
export async function openUpdateFeed(
  release: { version: string; assetUrl: string },
  report: (progress: DownloadProgress) => void,
  fetchAsset: (url: string, options: RequestInit) => Promise<Response>,
) {
  const path = '/' + randomUUID();
  const archive = path + '/update.zip';
  const { version, assetUrl } = release;
  let origin: string;
  let started = false;
  const server = createServer(async (request, response) => {
    if (request.method !== 'GET' || request.headers.host !== origin.slice(7)) {
      response.writeHead(404).end();
      return;
    }
    if (request.url === path) {
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ currentRelease: version, releases: [
        { version, updateTo: { name: `Y-Term ${version}`, url: origin + archive } },
      ] }));
      return;
    }
    if (request.url !== archive || started) {
      response.writeHead(404).end();
      return;
    }
    started = true;
    const controller = new AbortController();
    response.on('close', () => controller.abort());
    response.setTimeout(90_000, () => response.destroy());
    try {
      const source = await fetchAsset(assetUrl, { signal: controller.signal });
      if (source.status !== 200 || !source.body) throw new Error('Missing update archive');
      const length = Number(source.headers.get('content-length'));
      const total = Number.isSafeInteger(length) && length > 0 && !source.headers.has('content-encoding') ? length : undefined;
      response.setHeader('Content-Type', 'application/zip');
      if (total) response.setHeader('Content-Length', total);
      let received = 0;
      let last = Date.now();
      report({ received, total });
      await pipeline(async function* () {
        const reader = source.body!.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          received += value.byteLength;
          if (Date.now() - last >= 100) {
            report({ received, total });
            last = Date.now();
          }
          yield value;
        }
        if (!received || (total && received !== total)) throw new Error('Incomplete archive');
        report({ received, total: received, complete: true });
      }, response);
    } catch {
      // A failed HTTP transfer triggers the native updater's error event.
      if (!response.headersSent) response.writeHead(502).end();
      else response.destroy();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing update port');
  origin = `http://127.0.0.1:${address.port}`;
  return {
    url: origin + path,
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}
