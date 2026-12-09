// The page that `preview` and `present` serve (cli/present.ts): the app's own
// view of a presentation, which is sent to it after every change.
import { render } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { assetSource } from '../../src/features/chat/assets'
import type { PublicTalk } from '../../src/features/chat/model'
import { SlideStage } from '../../src/features/chat/SlideStage'
import { Stage } from '../../src/features/chat/Stage'
import '../../src/styles/tokens.css'
import '../../src/styles/global.css'
import { fetchAsset } from './files'

export interface StageState { talk: PublicTalk; preview: boolean }

assetSource.get = fetchAsset
assetSource.subscribe = () => () => {}

const events = new EventSource('/events')
const audio = new Audio()
/** Browsers stay silent until the first click on a page; streams do not. */
const play = (media: HTMLMediaElement) => media.play().catch(() => addEventListener('pointerdown', () => void media.play().catch(() => {}), { once: true }))

events.addEventListener('sound', ({ data }) => {
  audio.pause()
  if (!data) return
  audio.src = `/sound/${data}`
  void play(audio)
})

function Page() {
  const [state, setState] = useState<StageState | null>(null)
  useEffect(() => { events.onmessage = ({ data }) => setState(JSON.parse(data)) }, [])
  const newest = state?.talk.items.at(-1)
  const video = state && !state.preview && newest?.kind === 'video' ? newest.id : null
  useEffect(() => {
    if (!video) return
    // It appears once its file is loaded.
    const start = () => {
      const media = document.querySelector<HTMLVideoElement>('.ct-item:last-child video')
      if (media) { observer.disconnect(); void play(media) }
    }
    const observer = new MutationObserver(start)
    observer.observe(document.body, { childList: true, subtree: true })
    start()
    return () => observer.disconnect()
  }, [video])
  useEffect(() => { if (state) document.title = state.talk.title }, [state?.talk.title])
  if (!state) return null
  return state.preview && state.talk.deck ? <div class="cp-audience"><SlideStage talk={state.talk} empty={state.talk.title} browse /></div> : <Stage talk={state.talk} />
}

render(<Page />, document.getElementById('app')!)
