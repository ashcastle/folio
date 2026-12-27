import { expect, it } from 'vitest'
import { studioMessage } from './feedback'
import { language, setLanguage } from '../ui-language'

// Rejections observed in the shipped command interface before a specific
// track, shape, path, nested component, etc. has been selected.
const responses = [
  "command `board.sticky` is not available right now: this is for boards: make one with File ▸ New board",
  "Asset Warp bends shapes and bitmaps; break a symbol or text apart first (Modify › Break Apart)",
  "`graph.function.node.info`: id must be a function node id",
  "`graph.node.info`: id is required",
  "bad parameters for `clip.inspect`: `clip` id required",
  "bad parameters for `track.inspect`: `track` required",
  "command `vector` is not available right now: not in vector edit mode",
  "frame 11 is not between two property keyframes",
  "invalid parameters for `addon.pathtools.inspect`: invalid object id null: expected a non-negative integer",
  "invalid parameters for `component.metadata`: `component` must be a component id or name",
  "invalid parameters for `image.info`: select one image or pass id",
  "invalid parameters for `keyword.info`: missing `keyword`",
  "invalid parameters for `layer.frame`: select a frame",
  "invalid parameters for `links.info`: select an image, or pass id",
  "invalid parameters for `livePaint.info`: missing group",
  "invalid parameters for `mask.featherPoint.list`: missing `mask`",
  "invalid parameters for `material.inspect`: `material` must be a material name",
  "invalid parameters for `media.info`: no audio or video on this slide",
  "invalid parameters for `shape.inspect`: missing `id`",
  "invalid parameters for `timeline.inspect`: `feature` must be an id or name",
  "layer 6 is an Adjustment layer, not a shape layer",
  "layer 6 is not a type layer",
  "no sketch is being edited",
  "no work path"
]
it.each(responses)('사용자가 조치할 수 있게 안내한다. %s',raw=>{
  const message=studioMessage(raw,'미분류')
  expect(message).not.toMatch(/미분류|[a-z]{3}|입력값의 형식과 범위/i)
  expect(message).toMatch(/[가-힣]/)
})
it('단계가 일부 완료된 경우와 기존 한국어 안내를 보존한다',()=>{
  expect(studioMessage('3단계에서 중단했습니다. 2개 단계가 적용됐습니다. layer 6 is not a type layer'))
    .toBe('3단계에서 중단했습니다. 2개 단계가 적용됐습니다. 글자 레이어를 선택하세요.')
  expect(studioMessage('3D 파일을 읽지 못했습니다.')).toBe('3D 파일을 읽지 못했습니다.')
  expect(studioMessage('Error: invalid parameters: 메모는 10,000문단까지 입력할 수 있습니다.'))
    .toBe('메모는 10,000문단까지 입력할 수 있습니다.')
})

it('복제 대상이 없을 때 잠긴 도면층으로 단정하지 않는다',()=>{
  expect(studioMessage('No objects to array (objects on locked layers are left out).'))
    .toBe('복제할 개체를 먼저 선택하세요. 잠긴 도면층의 개체는 제외됩니다.')
  expect(studioMessage('Layer 3 is locked')).toContain('잠긴 레이어')
})
it('사진의 촬영 정보와 프레임 배치 조건을 구체적으로 안내한다',()=>{
  expect(studioMessage('invalid parameters for `develop.matchExposure`: the active photo has no shutter / aperture / ISO'))
    .toContain('셔터 속도')
  expect(studioMessage('command `frame.addBeside` is not available right now: a layer reaching past its right edge is in the way'))
    .toContain('오른쪽')
})


it('빈 구간을 닫을 때 동기화를 막은 트랙과 해결 방법을 알려 준다',()=>{
  const message='edit failed: this edit would break sync: V2 is sync-locked and has a clip in the way (turn off its sync lock, or lock the track, to make this edit)'
  expect(studioMessage(message)).toBe('V2 트랙의 클립과 겹칩니다. 해당 트랙을 고정하거나 동기화 잠금을 해제하세요.')
  expect(studioMessage('edit failed: no gaps to close')).toBe('닫을 빈 구간이 없습니다.')
  expect(studioMessage('invalid parameters for `insert.pivotTable`: no field `항목` in the source data')).toBe('선택한 표의 첫 행에서 필드 이름을 확인하세요. 같은 이름이 여러 번 나오는지도 확인하세요.')
})

it('메모 문단 한도를 숫자로 알리고 완료된 단계도 함께 표시한다',()=>{
  const prefix='3단계에서 중단했습니다. 2개 단계가 적용됐습니다. '
  const message=studioMessage(new Error(prefix+'bad parameters: a comment can have at most 10000 paragraphs'))
  expect(message).toBe(prefix+'메모 하나에는 최대 10,000개 문단을 쓸 수 있습니다. 내용을 나눠서 입력하세요.')
})

it('explains the actual PNG dimension and pixel limits without pointing at a separate editor',()=>{
  expect(studioMessage('Unsupported: this PNG is 42,001 × 32 px; PhotoCraft opens PNGs up to 40,000 px a side'))
    .toBe('PNG 크기가 42,001 × 32 px입니다. 가로와 세로를 각각 40,000 px 이하로 줄여 주세요.')
  expect(studioMessage('this PNG is 24,000 × 16,000 px (384 MP); PhotoCraft opens PNGs up to 268,435,456 px (2^28)'))
    .toBe('PNG 크기가 24,000 × 16,000 px입니다. 전체 픽셀 수를 268,435,456 이하로 줄여 주세요.')
})

it('translates painting warnings in either editor language and keeps partial work counts',()=>{
  const initial=language()
  try{
    const progress='2단계에서 중단했습니다. 1개 단계가 적용됐습니다. '
    const busy='진행 중인 베이크가 끝나거나 취소한 뒤 다시 시도하세요.'
    setLanguage('en',false)
    expect(studioMessage(new Error(progress+busy))).toBe('Stopped at step 2. Steps applied: 1. Finish or cancel the current bake first.')
    expect(studioMessage('브러시로 그리기를 마친 뒤 베이크를 시작하세요.')).toBe('Finish the brush stroke before baking.')
    expect(studioMessage('파일 메뉴를 사용하거나 새 탭에서 모델을 여세요.')).toBe('Use the File menu or open the model in a new tab.')
    setLanguage('ko',false)
    expect(studioMessage(progress+'a bake is already running')).toBe(progress+'진행 중인 베이크가 끝날 때까지 기다리거나 취소하세요.')
    expect(studioMessage('Finish or cancel the current bake first.')).toBe(studioMessage(busy))
    expect(studioMessage('Finish the brush stroke before baking.')).toBe('브러시로 그리기를 마친 뒤 베이크를 시작하세요.')
    expect(studioMessage('Answer the project exit prompt before starting another bake')).toBe('프로젝트 닫기 창에서 먼저 선택하세요.')
  }finally{setLanguage(initial,false)}
})
