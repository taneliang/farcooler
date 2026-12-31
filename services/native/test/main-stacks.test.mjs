// The app's sampling of its own main thread (modules/fc-device/ios/MainStacks.m, ov-2287): plain C, so it is tried
// here with no Mac, on Linux's signals and stacks. What an iPhone's say of themselves only a Native run can.

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

const app = resolve(import.meta.dirname, '..')

test('a stretch is said by where the thread was in it', { skip: process.platform !== 'linux' && 'built as Linux builds it' }, () => {
  const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-stacks-'))
  try {
    const sources = join(app, 'test/stacks-check'), ios = join(app, 'modules/fc-device/ios')
    // The library is outside the program's folder, as a system's is outside the app's.
    mkdirSync(join(scratch, 'system'))
    mkdirSync(join(scratch, 'app'))
    const library = join(scratch, 'system/libdrawing.so'), check = join(scratch, 'app/check')
    const flags = ['-O1', '-fno-omit-frame-pointer', '-Wall', '-Wextra', '-Werror']
    execFileSync('cc', [...flags, '-shared', '-fPIC', '-o', library, join(sources, 'library.c')], { stdio: 'inherit' })
    execFileSync('cc', [...flags, '-rdynamic', '-pthread', `-I${ios}`, '-o', check, join(sources, 'main.c'), '-x', 'c', join(ios, 'MainStacks.m'), '-x', 'none', library, '-ldl'], { stdio: 'inherit' })
    const [own, library_, waiting, none, cut, after] = execFileSync(check, { encoding: 'utf8' }).split('\n')
    // Some 100 samples in 200 ms on an idle machine, and a handful on a loaded one: a thread that isn't running is
    // handed the signals that waited for it as one.
    const most = (line, place) => {
      const [, all, count] = new RegExp(`^(\\d+) samples; (\\d+) of ${place}`).exec(line) ?? []
      assert.ok(Number(all) >= 3 && Number(count) > all / 2, line)
    }
    most(own, 'lays_out_text \\(check\\)(;|$)')
    // A library's function is said with the app's own that it was called from.
    most(library_, 'in_library \\(libdrawing\\.so\\) in draws_a_paragraph \\(check\\)')
    assert.match(waiting, /^\d+ samples; \d+ of .*libc.*in waits|^\d+ samples; \d+ of .*libc.*in main/)
    assert.equal(none, '0 samples')
    assert.match(cut, /^\d+ samples; .{0,20}$/)
    assert.ok(cut.length < 24, cut)
    assert.equal(after, '0 samples')
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})
