import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { getDesktopState, getInventoryCatalog, exportSelectedInventory, saveAccountAnalysisPreferences } from './desktop-service.mjs';

// Local-only browser view: no server outside 127.0.0.1 and no AI API calls.
const root = process.cwd();
const html = await readFile(join(process.cwd(), 'public', 'index.html'), 'utf8');

async function receiveJson(request, maximum = 524288) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maximum) throw new Error('요청 크기 제한을 초과했습니다.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

const server = createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(html);
    return;
  }
  if (req.method === 'GET' && req.url === '/purpose.mjs') {
    res.writeHead(200, { 'Content-Type':'text/javascript' });
    res.end(await readFile(join(root,'public','purpose.mjs')));
    return;
  }
  try {
    if (req.method === 'GET' && req.url === '/api/state') {
      res.writeHead(200, { 'Content-Type':'application/json', 'Cache-Control':'no-store' });
      res.end(JSON.stringify(await getDesktopState(root)));
      return;
    }
    if (req.method === 'GET' && req.url === '/api/inventory/catalog') {
      const catalog = await getInventoryCatalog(root);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(catalog));
      return;
    }
    if (req.method === 'POST' && req.url === '/api/inventory/export') {
      const options = await receiveJson(req);
      const result = await exportSelectedInventory(root, options);
      res.writeHead(200, {
        'Content-Type': (options.format === 'html' ? 'text/html' : 'text/plain') + '; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(result.text);
      return;
    }
    if (req.method === 'POST' && req.url === '/api/preferences') {
      const body = await receiveJson(req, 16384);
      const prefs = await saveAccountAnalysisPreferences(root, body.text);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(prefs));
      return;
    }
  } catch (error) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(error.message);
    return;
  }
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not found');
});

server.listen(8765, '127.0.0.1', () => {
  console.log('HSR-CHA-Optimizer GUI: http://127.0.0.1:8765');
  console.log('종료: Ctrl+C');
});
