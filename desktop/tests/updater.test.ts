import { expect, test, vi } from 'vitest'

vi.mock('electron-updater', () => ({ autoUpdater: { on: () => {}, off: () => {} } }))

import { notesText } from '../src/main/updater'

test('release notes: the HTML GitHub serves becomes plain lines', () => {
  const html = '<ul>\n<li>옛 형식 영상을 바로 재생합니다.</li>\n<li>자막 글꼴 &amp; 굵기 수정</li>\n</ul>\n<p>이미 설치했다면 <code>알아서</code> 받습니다.</p>'
  expect(notesText(html)).toBe('• 옛 형식 영상을 바로 재생합니다.\n• 자막 글꼴 & 굵기 수정\n이미 설치했다면 알아서 받습니다.')
  expect(notesText([{ version: '1.0.0', note: '<p>가</p>' }, { version: '0.9.0', note: null }])).toBe('가')
  expect(notesText(null)).toBe('')
})
