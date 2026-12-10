import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { REQUEST_SCHEMA } from './automation-research-github-relay-v2.mjs';

const root = 'runtime/automation-research-relay';
const valid = new RegExp('^' + root + '/requests/([a-z0-9][a-z0-9._-]{7,79})\\.json$');
const digest = raw => createHash('sha256').update(raw).digest('hex');
const kinds = new Set(['health','formal_blind_batch','market_snapshot','ohlc_1d_batch']);

/** Only tracked, create-only read requests. An unsafe individual request is
 * held without preventing unrelated valid work; immutable receipts never replay.
 * Unexpected filesystem failures still stop the scan globally. */
export async function scanRelayQueue(cwd, tracked) {
  const pending = [], held = [], completed = [];
  const hold = (file, reason) => held.push({file, reason});
  for (const file of [...new Set(tracked)].sort()) {
    if (!file.startsWith(root + '/requests/') || !file.endsWith('.json')) continue;
    const match = valid.exec(file);
    if (!match) { hold(file,'RELAY_QUEUE_INVALID_PATH'); continue; }
    const id = match[1];
    let raw, request;
    try { raw = await fs.readFile(path.join(cwd,file),'utf8'); }
    catch (e) { if (e?.code !== 'ENOENT') throw e; hold(file,'RELAY_QUEUE_REQUEST_MISSING'); continue; }
    try { request = JSON.parse(raw); }
    catch { hold(file,'RELAY_QUEUE_INVALID_JSON'); continue; }
    if (request?.schema !== REQUEST_SCHEMA || request?.request_id !== id) {
      hold(file,'RELAY_QUEUE_INVALID_REQUEST'); continue;
    }
    const dir = path.join(cwd, root, 'responses', id);
    let existing;
    try { existing = await fs.readFile(path.join(dir,'index.json'),'utf8'); }
    catch (error) {
      if (error?.code !== 'ENOENT') throw error;
      let partial = false;
      try { await fs.stat(dir); partial = true; }
      catch (e) { if (e?.code !== 'ENOENT') throw e; }
      if (partial) { hold(file,'RELAY_QUEUE_UNKNOWN_PARTIAL'); continue; }
      // Do not infer or migrate obsolete request_kind or invent a pinned revision.
      if (!kinds.has(request.kind)) { hold(file,'RELAY_QUEUE_INVALID_REQUEST_KIND'); continue; }
      pending.push(file);
      continue;
    }
    let receipt;
    try { receipt = JSON.parse(existing); }
    catch { hold(file,'RELAY_QUEUE_INVALID_RECEIPT_JSON'); continue; }
    if (receipt?.schema !== 'AUTOMATION_RESEARCH_RELAY_RESPONSE_V1' ||
        receipt?.request_id !== id || receipt?.request_sha256 !== digest(raw) ||
        receipt?.read_only !== true || receipt?.writer_routes !== false) {
      hold(file,'RELAY_QUEUE_RECEIPT_MISMATCH'); continue;
    }
    completed.push(file);
  }
  return {pending, held, completed};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cwd = process.cwd();
  const tracked = execFileSync('git', ['ls-files','-z','--',root + '/requests'], {cwd,encoding:'utf8'}).split('\0').filter(Boolean);
  const result = await scanRelayQueue(cwd, tracked);
  // Diagnostics go to stderr; only validated runnable paths reach the shell loop.
  console.error(JSON.stringify({schema:'DIAMOND_RELAY_QUEUE_SCAN_V1',pending:result.pending.length,completed:result.completed.length,held:result.held}));
  for (const file of result.pending) console.log(file);
}
