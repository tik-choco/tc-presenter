import type { PublicTalk } from './model'
import { SlideStage } from './SlideStage'
import { Timeline } from './Timeline'
import './chat.css'

/** What the audience sees, without any controls: for a projector, or as a picture in a stream (cli/engine/stage.tsx). */
export function Stage({ talk, error }: { talk: PublicTalk; error?: string }) {
  return (
    <div class="cp-stage">
      {error && <p class="cp-error" role="alert">{error}</p>}
      {talk.deck ? <SlideStage talk={talk} empty={talk.title} /> : <Timeline talk={talk} empty={talk.title} />}
    </div>
  )
}
