import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const fresh = () => ({ version: 1, secret: randomBytes(32).toString('hex'), sessions: {}, sessionQuotes: {}, challenges: {} });

// A local, single-process store for the MVP. Commit a complete snapshot atomically.
export function createStore(path = null) {
  let data = fresh();
  if (path) {
    try {
      data = JSON.parse(readFileSync(path, 'utf8'));
      if (data.version !== 1 || !/^[0-9a-f]{64}$/.test(data.secret) || !data.sessions || !data.sessionQuotes || !data.challenges) {
        throw new Error('Invalid Pulse402 state file.');
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  function save() {
    if (!path) return;
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
    renameSync(tmp, path);
  }
  return { data, save };
}
