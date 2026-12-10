// Builds the mpv addon (native/mpv-addon) and puts libmpv's DLL beside it. See native/README.md.
import { execSync } from 'node:child_process'
import { copyFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const dll = join(here, 'libmpv', 'bin', 'libmpv-2.dll')
for (const needed of [dll, join(here, 'libmpv', 'lib', 'mpv.lib'), join(here, 'libmpv', 'include', 'mpv', 'client.h')]) {
  if (!existsSync(needed)) {
    console.error(`없음: ${needed}\nnative/README.md 의 순서대로 libmpv 를 먼저 준비하세요.`)
    process.exit(1)
  }
}
execSync('npx node-gyp rebuild', { cwd: join(here, 'mpv-addon'), stdio: 'inherit' })
copyFileSync(dll, join(here, 'mpv-addon', 'build', 'Release', 'libmpv-2.dll'))
console.log('mpv addon 빌드 완료')
