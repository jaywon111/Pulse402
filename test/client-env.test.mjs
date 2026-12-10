import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build, resolveConfig } from 'vite';

const configFile = fileURLToPath(new URL('../web/vite.config.mjs', import.meta.url));
const publicApi = 'https://api.example.test';
const privateNames = ['DEPLOYER_PRIVATE_KEY', 'OPERATOR_PRIVATE_KEY', 'DEMO_PRIVATE_KEY', 'VITE_DEMO_PRIVATE_KEY', 'VITE_OTHER_PRIVATE_KEY'];

function temporarilySet(t, entries) {
  for (const [name, value] of Object.entries(entries)) {
    const original = process.env[name];
    process.env[name] = value;
    t.after(() => { if (original === undefined) delete process.env[name]; else process.env[name] = original; });
  }
}

test('Vite dev and build expose only the public API origin, never wallet environment keys', async (t) => {
  const privateValues = privateNames.map((name, index) => [name, `0x${(index + 1).toString().repeat(64)}`]);
  temporarilySet(t, { VITE_API_URL: `${publicApi}/`, VITE_USE_LOCAL_DEMO_KEY: 'true', ...Object.fromEntries(privateValues) });
  for (const [command, mode] of [['serve', 'development'], ['build', 'production']]) {
    const resolved = await resolveConfig({ configFile, mode }, command, mode, mode);
    assert.equal(resolved.envDir, false);
    assert.equal(resolved.define.__PULSE_API_URL__, JSON.stringify(publicApi));
    const client = JSON.stringify({ define: resolved.define, env: resolved.env });
    assert.doesNotMatch(client, /(?:PRIVATE_KEY|LOCAL_DEMO_KEY)/);
    for (const [, value] of privateValues) assert.ok(!client.includes(value));
  }
});

test('Vite rejects credentials in the public API origin', async (t) => {
  temporarilySet(t, { VITE_API_URL: 'https://wallet:secret@api.example.test' });
  await assert.rejects(resolveConfig({ configFile }, 'build'), /must be a public HTTP\(S\) origin/);
});

test('the production client assets contain neither key names nor key values', async (t) => {
  const canaries = Object.fromEntries(privateNames.map((name, index) => [name, `0x${(index + 1).toString().repeat(64)}`]));
  temporarilySet(t, { ...canaries, VITE_API_URL: publicApi });
  const output = await build({ configFile, logLevel: 'silent', build: { write: false } });
  const assets = (Array.isArray(output) ? output : [output]).flatMap((bundle) => bundle.output);
  assert.ok(assets.some((asset) => asset.type === 'chunk'));
  for (const asset of assets) {
    const content = asset.type === 'chunk' ? asset.code : Buffer.from(asset.source).toString('utf8');
    for (const [name, value] of Object.entries(canaries)) {
      assert.ok(!content.includes(name) && !content.includes(value), `Private setting leaked into ${asset.fileName}`);
    }
  }
});
