import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { REQUEST_SCHEMA } from './automation-research-github-relay-v2.mjs';

const root = 'runtime/automation-research-relay';
const valid = new RegExp('^' + root + '/requests/([a-z0-9][a-z0-9._-]{7,79})\\.json$');
const digest = raw => createHash('sha256').update(raw).digest('hex');

/** Only existing tracked, create-only read requests; immutable receipts are never retried. */
export async function pendingRelayRequests(cwd, tracked) {
  const pending = [];
  for (const file of [...new Set(tracked)].sort()) {
    if (!file.startsWith(root + '/requests/') || !file.endsWith('.json')) continue;
    const match = valid.exec(file);
    if (!match) throw new Error('RELAY_QUEUE_INVALID_PATH:' + file);
    const id = match[1];
    const raw = await fs.readFile(path.join(cwd, file), 'utf8');
    const request = JSON.parse(raw);
    if (request?.schema !== REQUEST_SCHEMA || request?.request_id !== id ||
        !['health','formal_blind_batch','market_snapshot','ohlc_1d_batch'].includes(request.kind)) {
      throw new Error('RELAY_QUEUE_INVALID_REQUEST:' + id);
    }
    const dir = path.join(cwd, root, 'responses', id);
    let existing;
    try { existing = await fs.readFile(path.join(dir, 'index.json'), 'utf8'); }
    catch (error) {
      if (error?.code !== 'ENOENT') throw error;
      // A partial directory without an immutable receipt is ambiguous. Never overwrite it.
      try { await fs.stat(dir); throw new Error('RELAY_QUEUE_UNKNOWN_PARTIAL:' + id); }
      catch (e) { if (e?.code !== 'ENOENT') throw e; }
      pending.push(file);
      continue;
    }
    const receipt = JSON.parse(existing);
    if (receipt?.schema !== 'AUTOMATION_RESEARCH_RELAY_RESPONSE_V1' ||
        receipt?.request_id !== id || receipt?.request_sha256 !== digest(raw) ||
        receipt?.read_only !== true || receipt?.writer_routes !== false) {
      throw new Error('RELAY_QUEUE_RECEIPT_MISMATCH:' + id);
    }
    // PASS and terminal ERROR/PARTIAL receipts are all immutable. Explicit new
    // requests are required for any further attempt; no infinite replay.
  }
  return pending;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cwd = process.cwd();
  const tracked = execFileSync('git', ['ls-files', '-z', '--', root + '/requests'], {cwd, encoding:'utf8'}).split('\0').filter(Boolean);
  const pending = await pendingRelayRequests(cwd, tracked);
  for (const file of pending) console.log(file);
}
