/**
 * deploy.py's size-based delta must never skip a file whose name carries no content hash (#577): the
 * Release 3/5 staging deploy left the previous build's `build-info.json` live because every commit's
 * is exactly 107 bytes.
 */
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(__dirname, '..')

const SCRIPT = `
import io, json, pathlib, sys, tempfile, zipfile
sys.path.insert(0, ${JSON.stringify(ROOT)})
import deploy
d = pathlib.Path(tempfile.mkdtemp())
(d / 'assets').mkdir(); (d / 'assets' / 'a-HASH1.js').write_text('x' * 10)
(d / 'build-info.json').write_text('y' * 107)
(d / 'index.html').write_text('z' * 50)
(d / 'backbox').mkdir(); (d / 'backbox' / 'big.mp4').write_bytes(b'0' * (600 * 1024))
sizes = {'assets/a-HASH1.js': 10, 'build-info.json': 107, 'index.html': 50, 'backbox/big.mp4': 600 * 1024}
names = zipfile.ZipFile(io.BytesIO(deploy.build_zip(d, verbose=False, skip_sizes=sizes))).namelist()
print(json.dumps(sorted(names)))
`

describe('deploy.py delta upload', () => {
  it('re-sends same-size unhashed files, skips same-size hashed assets and bulky media', () => {
    let out: string
    try {
      out = execFileSync('python3', ['-I', '-c', SCRIPT], { encoding: 'utf8', env: { ...process.env, PYTHONPATH: '' } })
    } catch (err) {
      // `requests` (a deploy.py import) may be absent on a dev machine; CI installs it for the deploy job
      if (String((err as { stderr?: string }).stderr).includes("No module named 'requests'")) return
      throw err
    }
    expect(JSON.parse(out)).toEqual(['build-info.json', 'index.html'])
  })
})
