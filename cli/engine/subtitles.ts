// The subtitles page of cli/present.ts: the line that is being said, from its
// feed, on a transparent page that a stream can lay over the picture.
const line = document.getElementById('line')!
const feed = new EventSource('/feed')
let shown: { itemId: string; index: number } | null = null

feed.addEventListener('line', ({ data }) => {
  const { itemId, index, text } = JSON.parse(data)
  shown = { itemId, index }
  line.textContent = text
})
feed.addEventListener('line-end', ({ data }) => {
  const { itemId, index } = JSON.parse(data)
  if (shown && shown.itemId === itemId && shown.index === index) line.textContent = ''
})
for (const type of ['done', 'ended']) feed.addEventListener(type, () => { line.textContent = '' })
